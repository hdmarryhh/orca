import { isGroupMemberMention, isMemberFeedbackCandidate } from './feishu-members'
import { z } from 'zod'
import { selectFeishuRoute, type FeishuConfig, type FeishuMessage } from './feishu-routing'
import { FeishuApiError, larkRequest } from './feishu-transport'

import {
  historyMessageId,
  historyMessageSchema,
  readHistoryBody,
  type HistoryMessage
} from './feishu-history-message'

export type MentionLine = {
  relation: 'root' | 'quote' | 'previous'
  id: string
  speaker: string
  text: string
  images: string[]
  minutesBefore?: number
  mentions?: 'trigger' | 'others'
}

const openIdMention = z.object({ id_type: z.literal('open_id'), id: z.string() })

export async function readHistoryPage(
  profile: string,
  onError: 'empty' | 'retry-transport' | 'throw',
  suffix: string,
  params?: Record<string, unknown>
) {
  const data = z.object({
    items: z.array(z.unknown()),
    has_more: z.boolean().optional(),
    page_token: z.string().optional()
  })
  const raw = await larkRequest(profile, [
    'api',
    'GET',
    `/open-apis/im/v1/messages${suffix}`,
    ...(params ? ['--params', JSON.stringify(params)] : [])
  ]).catch((error) => {
    if (
      onError === 'throw' ||
      (onError === 'retry-transport' &&
        !(error instanceof FeishuApiError && error.apiCode !== undefined))
    ) {
      throw error
    }
    return undefined
  })
  const result = z
    .union([z.object({ data }), z.object({ data: z.object({ data }) })])
    .safeParse(raw)
  if (!result.success) {
    if (onError === 'throw') {
      throw new Error('Feishu returned an unreadable message history page.')
    }
    return { rows: [] }
  }
  const envelope = result.data.data
  const page = 'items' in envelope ? envelope : envelope.data
  if (onError === 'throw' && page.has_more && !page.page_token) {
    throw new Error('Feishu returned an incomplete message history page.')
  }
  const rows = page.items.flatMap((item) => {
    const row = historyMessageSchema.safeParse(item)
    if (!row.success && onError === 'throw') {
      throw new Error('Feishu returned an unreadable message while checking for replies.')
    }
    return row.success ? [row.data] : []
  })
  return { rows, next: page.has_more ? page.page_token : undefined }
}

async function precedingPage(
  read: (suffix: string, params?: Record<string, unknown>) => ReturnType<typeof readHistoryPage>,
  container: Record<string, unknown>,
  cutoff: number,
  limit: number
) {
  const rows: HistoryMessage[] = []
  let cursor: string | undefined
  // Thread lists have no time range. Skip bounded pages of newer replies after a queued mention.
  for (let page = 0; page < 3; page++) {
    const result = await read('', {
      ...container,
      sort_type: 'ByCreateTimeDesc',
      page_size: 30,
      ...(cursor ? { page_token: cursor } : {})
    })
    rows.push(...result.rows)
    if (
      !result.next ||
      result.next === cursor ||
      rows.filter((row) => row.create_time < cutoff && !row.deleted).length >= limit
    ) {
      break
    }
    cursor = result.next
  }
  return rows
}

export function boundedMentionHistory(lines: MentionLine[]) {
  return lines.slice(0, 8).map((line) => ({
    ...line,
    text:
      line.text.length > 500 ? `${line.text.slice(0, 380)} … ${line.text.slice(-110)}` : line.text
  }))
}

export async function readMentionHistory(
  config: FeishuConfig,
  message: FeishuMessage,
  received: number
) {
  return boundedMentionHistory(
    (await readConversationHistory(config, message, received, 'mention'))?.lines ?? []
  )
}

function matchesReceivedText(trigger: HistoryMessage, message: FeishuMessage) {
  return (
    trigger.msg_type === 'text' &&
    message.message_type === 'text' &&
    !trigger.mentions?.length &&
    !message.mentions?.length &&
    (!message.root_id || trigger.root_id === message.root_id) &&
    (!message.reply_to || trigger.parent_id === message.reply_to) &&
    readHistoryBody(trigger)?.text === message.content
  )
}

export async function readConversationHistory(
  config: FeishuConfig,
  message: FeishuMessage,
  received: number,
  mode: 'mention' | { botReplies: string[]; memberFeedback?: true }
) {
  const { profile } = config
  const verifyThreadTrigger = mode !== 'mention'
  const feedback = verifyThreadTrigger && mode.memberFeedback
  const limit = verifyThreadTrigger ? 30 : 8
  const route = selectFeishuRoute(config, message)
  if (
    !route ||
    (!route.operators.includes(message.sender_id) &&
      !isGroupMemberMention(config, route, message) &&
      !(feedback && isMemberFeedbackCandidate(config, route, message)))
  ) {
    return
  }
  const read = (suffix: string, params?: Record<string, unknown>) =>
    readHistoryPage(profile, verifyThreadTrigger ? 'retry-transport' : 'empty', suffix, params)
  const one = async (id?: string) => {
    if (!id || !historyMessageId.test(id)) {
      return
    }
    return (await read(`/${id}`)).rows.find(
      (row) => row.message_id === id && row.chat_id === message.chat_id && !row.deleted
    )
  }
  // CLI events can omit the native root and creation time, especially on delayed delivery.
  const trigger =
    verifyThreadTrigger || !message.create_time || (message.thread_id && !message.root_id)
      ? await one(message.message_id)
      : undefined
  if (
    verifyThreadTrigger &&
    (!message.thread_id ||
      !trigger ||
      trigger.thread_id !== message.thread_id ||
      (feedback && selectFeishuRoute(config, { ...message, root_id: trigger.root_id }) !== route) ||
      trigger.sender.sender_type !== 'user' ||
      trigger.sender.id !== message.sender_id ||
      ((feedback || trigger.updated) && !matchesReceivedText(trigger, message)) ||
      (trigger.updated &&
        (trigger.deleted !== false ||
          trigger.update_time === undefined ||
          trigger.update_time < trigger.create_time ||
          trigger.update_time > received)))
  ) {
    return
  }
  const cutoff = Math.min(trigger?.create_time ?? Number(message.create_time), received)
  if (!Number.isFinite(cutoff) || cutoff <= 0) {
    return
  }
  const root = trigger?.root_id || message.root_id
  const quote = trigger?.parent_id || message.reply_to
  const thread = trigger?.thread_id || message.thread_id
  const anchors = [...new Set([root, quote].filter((id): id is string => !!id))]
  const [direct, list] = await Promise.all([
    Promise.all(anchors.map(one)),
    route.thread && !thread
      ? []
      : precedingPage(
          read,
          {
            container_id_type: thread ? 'thread' : 'chat',
            container_id: thread || message.chat_id,
            ...(verifyThreadTrigger ? { with_sender_name: true } : {}),
            ...(thread
              ? {}
              : {
                  start_time: String(Math.floor((cutoff - 30 * 60_000) / 1000)),
                  end_time: String(Math.ceil(cutoff / 1000))
                })
          },
          cutoff,
          limit
        )
  ])
  const eligible: HistoryMessage[] = []
  const seen = new Set([message.message_id, ...anchors.filter((_, index) => !direct[index])])
  for (const row of [...direct, ...list.sort((a, b) => b.create_time - a.create_time)]) {
    if (
      !row ||
      row.chat_id !== message.chat_id ||
      row.deleted ||
      seen.has(row.message_id) ||
      row.create_time > cutoff ||
      (row.updated && (!row.update_time || row.update_time > cutoff))
    ) {
      continue
    }
    const anchor = anchors.includes(row.message_id)
    if (!anchor && row.create_time === cutoff) {
      continue
    }
    const destination = selectFeishuRoute(config, {
      ...message,
      message_id: row.message_id,
      thread_id: row.thread_id,
      root_id: row.root_id
    })
    if (destination?.thread && destination !== route) {
      continue
    }
    if (thread && row.thread_id !== thread && (!anchor || (verifyThreadTrigger && row.thread_id))) {
      continue
    }
    if (
      !thread &&
      !anchor &&
      (row.thread_id || (row.root_id || undefined) !== (root || undefined))
    ) {
      continue
    }
    if (!thread && !anchor && row.create_time < cutoff - 30 * 60_000) {
      continue
    }
    seen.add(row.message_id)
    eligible.push(row)
  }
  // Raw history can identify an app by app_id while the configuration stores its open_id.
  const knownReplies = new Set(verifyThreadTrigger ? mode.botReplies : [])
  const verifiedApps = new Set<string>()
  for (const { message_id, sender } of eligible) {
    if (
      verifyThreadTrigger &&
      sender.sender_type === 'app' &&
      sender.id_type === 'app_id' &&
      (sender.open_bot_id ? sender.open_bot_id === config.botOpenId : knownReplies.has(message_id))
    ) {
      verifiedApps.add(sender.id)
    }
  }
  const speakers = new Map([[`user:${message.sender_id}`, 'trigger']])
  const lines: MentionLine[] = []
  for (const row of eligible) {
    const body = readHistoryBody(row)
    if (!body) {
      continue
    }
    const sender = row.sender
    const bot = sender.sender_type === 'app' || sender.sender_type === 'bot'
    const key = `${sender.sender_type}:${sender.id}`
    const identifiedApp =
      sender.sender_type === 'app' && sender.id_type === 'app_id' && verifiedApps.has(sender.id)
    const own =
      bot &&
      (sender.open_bot_id
        ? sender.open_bot_id === config.botOpenId
        : sender.id === config.botOpenId || knownReplies.has(row.message_id) || identifiedApp)
    const label =
      speakers.get(key) ?? `${sender.sender_type === 'user' ? 'member' : 'bot'}${speakers.size}`
    speakers.set(key, label)
    const mentionsTrigger = row.mentions?.some(
      (mention) => openIdMention.safeParse(mention).data?.id === message.sender_id
    )
    lines.push({
      relation: row.message_id === root ? 'root' : row.message_id === quote ? 'quote' : 'previous',
      id: row.message_id,
      speaker: own ? 'HAL' : label,
      ...(feedback && row.mentions?.length
        ? { mentions: mentionsTrigger ? 'trigger' : 'others' }
        : {}),
      ...(verifyThreadTrigger
        ? { minutesBefore: Math.floor((cutoff - row.create_time) / 60_000) }
        : {}),
      ...body
    })
    if (lines.length >= limit) {
      break
    }
  }
  return { lines, anchors: { root_id: trigger?.root_id, reply_to: trigger?.parent_id } }
}
