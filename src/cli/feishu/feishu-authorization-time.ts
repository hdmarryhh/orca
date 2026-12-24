import type { Inbox } from './feishu-inbox-state'
import { readHistoryPage } from './feishu-mention-history'
import { selectFeishuRoute, type FeishuConfig, type FeishuMessage } from './feishu-routing'

export function routeStarts(state: Inbox, config: FeishuConfig, published: number) {
  const entries: Record<string, number> = {}
  for (const { session } of config.routes) {
    // A v1 inbox without cutoffs already owned its recorded destinations.
    const existing =
      state.routeStarts?.[session] ??
      (!state.routeStarts && state.destinations?.[session] ? 0 : undefined)
    entries[session] = existing ?? published
    if (existing === undefined && state.scans[session]) {
      delete state.scans[session]
    }
  }
  return entries
}

function startFor(config: FeishuConfig, state: Inbox, message: FeishuMessage) {
  const route = selectFeishuRoute(config, message)
  const template =
    config.defaultGroup && message.chat_type === 'group'
      ? config.routes.find((r) => !r.thread && r.chat === config.defaultGroup?.templateChat)
      : undefined
  const session =
    route && !route.session.startsWith('feishu-group-') ? route.session : template?.session
  return session ? state.routeStarts?.[session] : undefined
}

function timestamp(value?: string) {
  if (!value) {
    return
  }
  const n = Number(value)
  if (Number.isSafeInteger(n) && n > 0) {
    return n < 10_000_000_000 ? n * 1000 : n
  }
  return /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : undefined
}

export function withinAuthorization(
  config: FeishuConfig,
  state: Inbox,
  message: FeishuMessage,
  source: 'live' | 'history'
) {
  const start = startFor(config, state, message)
  if (!start) {
    return true
  }
  const created = timestamp(message.create_time)
  // Recovery pages are bounded by the authorized route's durable scan cursor.
  return created === undefined ? source === 'history' && !message.create_time : created >= start
}

export async function withCreationTime(config: FeishuConfig, state: Inbox, message: FeishuMessage) {
  const start = startFor(config, state, message)
  if (!start || timestamp(message.create_time) !== undefined) {
    return message
  }
  const { rows } = await readHistoryPage(config.profile, 'empty', `/${message.message_id}`)
  const origin = rows.find(
    (row) =>
      row.message_id === message.message_id && row.chat_id === message.chat_id && !row.deleted
  )
  return origin && { ...message, create_time: String(origin.create_time) }
}
