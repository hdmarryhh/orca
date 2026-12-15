import { findTopic } from './feishu-topics'
import { workingTime } from './feishu-tracking'
import { createHash } from 'node:crypto'
import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
import type { FeishuInbox } from './feishu-inbox'
import { sendFeishuReply } from './feishu-transport'

export type FollowUp = {
  owner?: string
  evidence?: string
  waitForPublication?: string
  casebook?: string
  tracked?: boolean
  registerTarget?: string
  firstRegistration?: number
  registerId?: string
  previewFields?: Record<string, unknown>
  recordId?: string
  id: string
  session: string
  chat: string
  topic?: string
  thread?: string
  anchor: string
  threaded: boolean
  operator: string
  kind: 'task' | 'remind'
  text: string
  deadline?: number
  due: number
  repeatMs?: number
  sentAt?: number
  attempted?: number
  closed?: boolean
}

function where(message: FeishuMessage): string | undefined {
  return message.thread_id || message.root_id || undefined
}

export function followUpCommand(
  inbox: FeishuInbox,
  route: FeishuRoute,
  message: FeishuMessage,
  words: string
): string | null {
  const command = /^\/(remind|task)\s+(\S+)(?:\s+([\s\S]+))?$/i.exec(words)
  if (!command || message.sender_type !== 'user') {
    return null
  }
  const [, kind, verb, rest = ''] = command
  const rows = inbox.state.followUps
  const topic = route.autoTopics
    ? (findTopic(inbox, route.session, message)?.id ?? where(message) ?? message.message_id)
    : undefined
  const visible = rows.filter(
    (row) =>
      row.chat === message.chat_id &&
      row.session === route.session &&
      (!route.autoTopics || row.topic === topic) &&
      (row.operator === message.sender_id ||
        (row.tracked && route.operators.includes(message.sender_id))) &&
      row.kind === kind
  )
  if (verb === 'list') {
    return (
      visible
        .filter((row) => !row.closed)
        .map((row) => `${row.id} · ${new Date(row.due).toISOString()} · ${row.text}`)
        .join('\n') || 'No open entries.'
    )
  }
  if (['done', 'cancel', 'defer'].includes(verb!)) {
    const [id, until] = rest.split(/\s+/)
    const row = visible.find((entry) => entry.id === id)
    if (!row) {
      return 'No matching entry for this operator and conversation.'
    }
    if (verb === 'defer') {
      const due = Date.parse(until ?? '')
      if (!(due > Date.now())) {
        return 'Specify a future ISO timestamp with a time zone.'
      }
      row.due = due
      delete row.sentAt
      delete row.attempted
    } else {
      row.closed = true
    }
    return `${row.id} ${verb === 'defer' ? 'rescheduled' : 'closed'}.`
  }
  if (verb !== 'at') {
    return `Use /${
      kind
    } at <ISO timestamp> [every=<minutes>] <text>, list, defer <id> <timestamp>, or cancel <id>.`
  }
  const match = /^(\S+)\s+(?:every=(\d+)\s+)?([\s\S]+)$/.exec(rest)
  const due = Date.parse(match?.[1] ?? '')
  if (
    !match ||
    !/(Z|[+-]\d\d:\d\d)$/.test(match[1]!) ||
    !Number.isFinite(due) ||
    match[3]!.length > 2000 ||
    (match[2] && !(Number(match[2]) >= 1 && Number(match[2]) <= 525600))
  ) {
    return 'Use an ISO timestamp with a time zone, an optional interval in minutes, and up to 2000 characters of text.'
  }
  const id = createHash('sha256').update(message.message_id).digest('hex').slice(0, 16)
  if (!rows.some((row) => row.id === id)) {
    rows.push({
      id,
      session: route.session,
      chat: message.chat_id,
      topic,
      thread: where(message),
      anchor: message.message_id,
      threaded: message.chat_type === 'group',
      operator: message.sender_id,
      kind: kind === 'task' ? 'task' : 'remind',
      text: match[3]!,
      due,
      ...(match[2] ? { repeatMs: Number(match[2]) * 60000 } : {})
    })
  }
  return `${kind === 'task' ? 'Task' : 'Reminder'} ${id} scheduled for ${new Date(due).toISOString()}.`
}

export async function sendDueFollowUps(
  config: FeishuConfig,
  inbox: FeishuInbox,
  reply = sendFeishuReply
): Promise<void> {
  for (const row of inbox.state.followUps) {
    if (row.waitForPublication || row.closed || row.sentAt || row.due > Date.now()) {
      continue
    }
    const route = config.routes.find(
      (item) =>
        item.session === row.session &&
        item.chat === row.chat &&
        (item.operators.includes(row.operator) ||
          (row.tracked && item.alertSenders.includes(row.operator)))
    )
    if (!route || (route.thread && route.thread !== row.thread && route.thread !== row.anchor)) {
      continue
    }
    if (row.tracked && (!route.tracking || !workingTime(route.tracking, Date.now()))) {
      continue
    }
    if (row.attempted && Date.now() - row.attempted > 55 * 60000) {
      continue
    }
    row.attempted ??= Date.now()
    const due = row.due
    inbox.save()
    const key = createHash('sha256').update(`${row.id}/${due}`).digest('hex').slice(0, 40)
    try {
      await reply(config.profile, row.anchor, row.threaded, row.text, key)
    } catch {
      console.error(`Feishu reminder ${row.id} could not confirm delivery.`)
      continue
    }
    if (row.due !== due) {
      continue
    }
    delete row.attempted
    if (row.repeatMs) {
      row.due += (1 + Math.floor((Date.now() - due) / row.repeatMs)) * row.repeatMs
    } else if (row.kind === 'task') {
      row.sentAt = Date.now()
    } else {
      row.closed = true
    }
    inbox.save()
  }
}
