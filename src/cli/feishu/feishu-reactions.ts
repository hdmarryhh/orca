import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { FeishuInbox } from './feishu-inbox'
import { routeFingerprint, type FeishuConfig, type FeishuMessage } from './feishu-routing'

const reaction = z.object({
  event_id: z.string().min(1),
  operator_type: z.literal('user'),
  user_id: z.object({ open_id: z.string() }),
  message_id: z.string(),
  reaction_type: z.object({ emoji_type: z.string().min(1).max(80) })
})

export function receiveFeishuReaction(
  config: FeishuConfig,
  inbox: FeishuInbox,
  raw: unknown,
  removed: boolean
) {
  const parsed = reaction.safeParse(raw)
  if (!parsed.success) {
    return
  }
  const { event_id, user_id, message_id, reaction_type } = parsed.data
  const target = inbox.state.receipts[message_id]
  if (!target?.sentTo) {
    return
  }
  const route = config.routes.find(
    (r) =>
      r.session === target.session &&
      r.chat === target.chat &&
      r.reactionEvents &&
      r.operators.includes(user_id.open_id)
  )
  if (!route) {
    return
  }
  const eventKey = createHash('sha256')
    .update(JSON.stringify(['reaction', event_id]))
    .digest('hex')
  if (inbox.state.receipts[eventKey] || inbox.state.jobs.some((j) => j.eventKey === eventKey)) {
    return
  }
  const message: FeishuMessage = {
    type: 'im.message.receive_v1',
    message_type: 'reaction',
    chat_id: route.chat,
    chat_type: target.sentTo,
    message_id,
    thread_id: target.thread,
    sender_type: 'user',
    sender_id: user_id.open_id,
    reply_to: message_id,
    content: `The operator ${removed ? 'removed' : 'added'} the ${reaction_type.emoji_type} reaction to your reply. Use NO_REPLY if this is only an acknowledgment.`
  }
  inbox.state.jobs.push({
    message,
    eventKey,
    requestId: randomUUID(),
    received: Date.now(),
    session: route.session,
    policy: routeFingerprint(route),
    phase: 'received'
  })
  inbox.save()
}
