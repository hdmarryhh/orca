import { z } from 'zod'
import type { FeishuInbox } from './feishu-inbox'
import type { FeishuConfig, FeishuRoute } from './feishu-routing'
import { larkRequest } from './feishu-transport'

export type HistoryScan = { since: number; end?: number; cursor?: string }
const page = z.object({
  data: z.object({
    messages: z.array(
      z.object({
        message_id: z.string(),
        create_time: z.coerce.string().optional(),
        msg_type: z.string(),
        content: z.unknown(),
        deleted: z.boolean().optional(),
        sender: z.object({
          id: z.string().optional(),
          open_id: z.string().optional(),
          open_bot_id: z.string().optional(),
          type: z.string().optional(),
          sender_type: z.string().optional()
        }),
        root_id: z.string().optional(),
        thread_id: z.string().optional(),
        reply_to: z.string().optional(),
        mentions: z.array(z.object({ id: z.string() })).optional()
      })
    ),
    has_more: z.boolean(),
    page_token: z.string().optional()
  })
})

// A fixed end and durable cursor ensure a partial sweep never skips the remainder of its window.
export async function recoverFeishuHistory(
  config: FeishuConfig,
  route: FeishuRoute,
  inbox: FeishuInbox
) {
  if (!route.recoverHistory || route.thread) {
    return
  }
  if (!inbox.state.scans[route.session]) {
    inbox.state.scans[route.session] = { since: Date.now() }
    inbox.save()
    return
  }
  const scan = inbox.state.scans[route.session]
  scan.end ??= Date.now()
  if (scan.end <= scan.since) {
    delete scan.end
    return
  }
  const raw = await larkRequest(config.profile, [
    'im',
    '+chat-messages-list',
    '--chat-id',
    route.chat,
    '--order',
    'asc',
    '--start',
    new Date(scan.since).toISOString(),
    '--end',
    new Date(scan.end).toISOString(),
    '--page-size',
    '50',
    '--no-reactions',
    ...(scan.cursor ? ['--page-token', scan.cursor] : [])
  ])
  const result = page.parse(raw).data
  for (const row of result.messages) {
    if (row.deleted) {
      continue
    }
    const senderType = row.sender.sender_type ?? row.sender.type
    const bot = senderType === 'app' || senderType === 'bot' || !!row.sender.open_bot_id
    const event = {
      type: 'im.message.receive_v1',
      chat_type: 'group',
      chat_id: route.chat,
      message_id: row.message_id,
      create_time: row.create_time,
      sender_id: bot
        ? (row.sender.open_bot_id ?? row.sender.id)
        : (row.sender.open_id ?? row.sender.id),
      sender_type: bot ? 'bot' : senderType,
      message_type: row.msg_type,
      content: typeof row.content === 'string' ? row.content : JSON.stringify(row.content),
      root_id: row.root_id,
      thread_id: row.thread_id,
      reply_to: row.reply_to,
      mentions: row.mentions
    }
    inbox.receive(config, event, 'history')
  }
  if (result.has_more) {
    if (!result.page_token || result.page_token === scan.cursor) {
      throw new Error('Feishu history cursor did not advance.')
    }
    scan.cursor = result.page_token
  } else {
    scan.since = scan.end
    delete scan.end
    delete scan.cursor
  }
  inbox.save()
}
