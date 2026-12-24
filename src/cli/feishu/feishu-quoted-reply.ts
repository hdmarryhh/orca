import { z } from 'zod'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { logMatterDecision } from './feishu-matter-recall'
import type { FeishuConfig, FeishuRoute } from './feishu-routing'
import { larkRequest } from './feishu-transport'

// Older bindings mix human and bot anchors and their separate reply receipts expire.
export async function recoverQuotedBot(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  route: FeishuRoute
) {
  const quote = job.message.reply_to
  if (
    !quote ||
    !job.topic ||
    job.message.mentions?.some((m) => m.id !== config.botOpenId) ||
    job.groupDecision !== 'topics' ||
    job.classification?.phase !== 'new' ||
    inbox.receipt(quote, route.chat, route.session)
  ) {
    return
  }
  const topic = inbox.state.threadBindings?.find(
    (t) =>
      t.route === job.session &&
      t.id === job.topic &&
      (!t.chat || t.chat === job.message.chat_id) &&
      t.aliases.includes(quote)
  )
  if (
    !topic ||
    topic.meeting ||
    route.chat !== job.message.chat_id ||
    !route.operators.includes(job.message.sender_id) ||
    (topic.operator && !route.operators.includes(topic.operator))
  ) {
    return
  }
  const room = inbox.state.groupContext?.[job.session]
  if (
    room?.policy === job.policy &&
    room?.lines.some((l) => l.id === quote && l.sender !== config.botOpenId)
  ) {
    return
  }
  if (!(await ownQuote(config, route.chat, quote))) {
    return
  }
  topic.botReplies = [...new Set([...(topic.botReplies ?? []), quote])]
  delete job.classification
  logMatterDecision(job, 'native', 0, 0)
  inbox.save()
}

export async function ownQuote(config: FeishuConfig, chat: string, quote: string) {
  if (!/^om_[\w-]+$/.test(quote)) {
    return false
  }
  const raw = await larkRequest(config.profile, [
    'im',
    '+messages-mget',
    '--message-ids',
    quote,
    '--no-reactions'
  ]).catch(() => null)
  const message = z.object({
    message_id: z.literal(quote),
    chat_id: z.literal(chat),
    deleted: z.literal(false).optional(),
    sender: z.object({ open_bot_id: z.literal(config.botOpenId) })
  })
  return z.object({ data: z.object({ messages: z.tuple([message]) }) }).safeParse(raw).success
}
