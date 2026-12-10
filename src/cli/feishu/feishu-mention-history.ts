import { z } from 'zod'
import {
  isGroupMemberMention,
  selectFeishuRoute,
  type FeishuConfig,
  type FeishuMessage
} from './feishu-routing'
import { FeishuApiError, larkRequest } from './feishu-transport'

const messageId = /^om_[\w-]+$/
const rowSchema = z.object({
  message_id: z.string().regex(messageId),
  chat_id: z.string(),
  create_time: z.coerce.number().int().positive(),
  update_time: z.coerce.number().optional(),
  updated: z.boolean().optional(),
  deleted: z.boolean().optional(),
  root_id: z.string().optional(),
  parent_id: z.string().optional(),
  thread_id: z.string().optional(),
  sender: z.object({ id: z.string(), sender_type: z.string(), open_bot_id: z.string().optional() }),
  msg_type: z.string(),
  body: z.object({ content: z.string() })
})
type Row = z.infer<typeof rowSchema>

export type MentionLine = {
  relation: 'root' | 'quote' | 'previous'
  id: string
  speaker: string
  text: string
  images: string[]
  minutesBefore?: number
}

async function messages(
  profile: string,
  retryTransportErrors: boolean,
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
    if (retryTransportErrors && !(error instanceof FeishuApiError && error.apiCode !== undefined)) {
      throw error
    }
    return undefined
  })
  const result = z
    .union([z.object({ data }), z.object({ data: z.object({ data }) })])
    .safeParse(raw)
  if (!result.success) {
    return { rows: [] }
  }
  const envelope = result.data.data
  const page = 'items' in envelope ? envelope : envelope.data
  const rows = page.items.flatMap((item) => {
    const row = rowSchema.safeParse(item)
    return row.success ? [row.data] : []
  })
  return { rows, next: page.has_more ? page.page_token : undefined }
}

async function precedingPage(
  read: (suffix: string, params?: Record<string, unknown>) => ReturnType<typeof messages>,
  container: Record<string, unknown>,
  cutoff: number
) {
  const rows: Row[] = []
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
      rows.filter((row) => row.create_time < cutoff && !row.deleted).length >= 8
    ) {
      break
    }
    cursor = result.next
  }
  return rows
}

const post = z.object({
  title: z.string().optional(),
  content: z.array(
    z.array(
      z.object({
        tag: z.string(),
        text: z.string().optional(),
        image_key: z.string().optional(),
        user_name: z.string().optional()
      })
    )
  )
})

function readBody(row: Row) {
  let content: unknown
  try {
    content = JSON.parse(row.body.content)
  } catch {
    return
  }
  const images: string[] = []
  const image = (key?: string) => {
    if (key && /^img_[\w-]{1,200}$/.test(key) && images.length < 2) {
      images.push(key)
    }
    return '[image]'
  }
  let text = ''
  if (row.msg_type === 'text') {
    text = z.object({ text: z.string() }).safeParse(content).data?.text ?? ''
  } else if (row.msg_type === 'image') {
    text = image(z.object({ image_key: z.string() }).safeParse(content).data?.image_key)
  } else if (row.msg_type === 'post') {
    const localized = z
      .object({ zh_cn: z.unknown().optional(), en_us: z.unknown().optional() })
      .safeParse(content).data
    const body = post.safeParse(localized?.zh_cn ?? localized?.en_us ?? content).data
    if (body) {
      text = [
        body.title,
        ...body.content.map((line) =>
          line
            .map((node) =>
              node.tag === 'img'
                ? image(node.image_key)
                : node.tag === 'at'
                  ? node.user_name
                  : node.text
            )
            .join('')
        )
      ]
        .filter(Boolean)
        .join('\n')
    }
  }
  if (!text) {
    return undefined
  }
  return {
    text: text.length > 500 ? `${text.slice(0, 380)} … ${text.slice(-110)}` : text,
    images
  }
}

export async function readMentionHistory(
  config: FeishuConfig,
  message: FeishuMessage,
  received: number
) {
  return (await readConversationHistory(config, message, received, 'mention')) ?? []
}

export async function readConversationHistory(
  config: FeishuConfig,
  message: FeishuMessage,
  received: number,
  mode: 'mention' | 'thread-recipient'
) {
  const { profile } = config
  const verifyThreadTrigger = mode === 'thread-recipient'
  const route = selectFeishuRoute(config, message)
  if (
    !route ||
    (!route.operators.includes(message.sender_id) && !isGroupMemberMention(config, route, message))
  ) {
    return
  }
  const read = (suffix: string, params?: Record<string, unknown>) =>
    messages(profile, verifyThreadTrigger, suffix, params)
  const one = async (id?: string) => {
    if (!id || !messageId.test(id)) {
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
      trigger.sender.sender_type !== 'user' ||
      trigger.sender.id !== message.sender_id ||
      trigger.updated)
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
          cutoff
        )
  ])
  const speakers = new Map([[message.sender_id, 'trigger']])
  const lines: MentionLine[] = []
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
    const body = readBody(row)
    if (!body) {
      continue
    }
    seen.add(row.message_id)
    const bot = row.sender.sender_type === 'app' || row.sender.sender_type === 'bot'
    const speaker =
      bot && (row.sender.open_bot_id === config.botOpenId || row.sender.id === config.botOpenId)
        ? 'HAL'
        : (speakers.get(row.sender.id) ??
          `${row.sender.sender_type === 'user' ? 'member' : 'bot'}${speakers.size}`)
    speakers.set(row.sender.id, speaker)
    lines.push({
      relation: row.message_id === root ? 'root' : row.message_id === quote ? 'quote' : 'previous',
      id: row.message_id,
      speaker,
      ...(verifyThreadTrigger
        ? { minutesBefore: Math.floor((cutoff - row.create_time) / 60_000) }
        : {}),
      ...body
    })
    if (lines.length >= 8) {
      break
    }
  }
  return lines
}
