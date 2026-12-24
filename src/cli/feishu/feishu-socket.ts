import { receiveFeishuReaction } from './feishu-reactions'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { FeishuConfig } from './feishu-routing'
import { routeFingerprint } from './feishu-routing'
import type { FeishuInbox } from './feishu-inbox'

const rawMessage = z.object({
  tenant_key: z.string().optional(),
  sender: z.object({ sender_id: z.object({ open_id: z.string() }), sender_type: z.string() }),
  message: z.object({
    chat_id: z.string(),
    create_time: z.coerce.string().optional(),
    chat_type: z.string(),
    message_id: z.string(),
    message_type: z.string(),
    content: z.string(),
    thread_id: z.string().optional(),
    root_id: z.string().optional(),
    parent_id: z.string().optional(),
    mentions: z
      .array(
        z.object({ id: z.object({ open_id: z.string().optional() }), key: z.string().optional() })
      )
      .optional()
  })
})
const invitation = z.object({
  event_id: z.string().min(1),
  call_id: z.string().min(1),
  meeting: z.object({ meeting_no: z.string().regex(/^\d{9}$/) }),
  inviter: z.object({
    id: z.union([
      z.string().regex(/^ou_[\w-]+$/),
      z.object({ open_id: z.string() }).transform((user) => user.open_id)
    ])
  })
})

export function socketMessage(config: FeishuConfig, raw: unknown) {
  const { sender, message, tenant_key } = rawMessage.parse(raw)
  let content = message.content
  if (message.message_type === 'text') {
    content = z.object({ text: z.string() }).parse(JSON.parse(content)).text
  } else if (message.message_type === 'image') {
    const image = z
      .object({ image_key: z.string().regex(/^img_[\w-]+$/) })
      .parse(JSON.parse(content))
    content = `![Image](${image.image_key})`
  } else if (message.message_type === 'audio') {
    const audio = z
      .object({ file_key: z.string().regex(/^file_[\w-]+$/) })
      .parse(JSON.parse(content))
    content = `<audio key="${audio.file_key}"/>`
  } else if (message.message_type === 'file') {
    const file = z
      .object({ file_key: z.string().regex(/^file_[\w-]+$/), file_name: z.string() })
      .parse(JSON.parse(content))
    content = `<file key="${file.file_key}" name="${file.file_name.replace(/["<>]/g, '_')}"/>`
  }
  for (const mention of message.mentions ?? []) {
    if (mention.id.open_id === config.botOpenId && mention.key) {
      content = content.replace(mention.key, '@Orca')
    }
  }
  return {
    ...message,
    tenant_key,
    content,
    type: 'im.message.receive_v1',
    sender_id: sender.sender_id.open_id,
    sender_type: sender.sender_type,
    reply_to: message.parent_id,
    mentions: message.mentions?.map((m) => ({ id: m.id.open_id ?? '' }))
  }
}

export function ingestMeetingInvite(config: FeishuConfig, inbox: FeishuInbox, raw: unknown) {
  const invite = invitation.parse(raw)
  const actor = invite.inviter.id
  const routes = config.routes.filter(
    (r) => r.inviter === actor && r.operators.includes(actor) && r.meetingName && !r.thread
  )
  if (routes.length !== 1) {
    return
  }
  const route = routes[0]!
  const id = `om_invite_${createHash('sha256').update(invite.event_id).digest('hex')}`
  if (inbox.state.receipts[id] || inbox.state.jobs.some((job) => job.message.message_id === id)) {
    return
  }
  const message = {
    type: 'im.message.receive_v1' as const,
    message_type: 'meeting_invitation',
    chat_type: 'p2p' as const,
    chat_id: route.chat,
    sender_id: actor,
    sender_type: 'user' as const,
    message_id: id,
    content: `/meeting join ${invite.meeting.meeting_no}`
  }
  inbox.state.jobs.push({
    message,
    session: route.session,
    policy: routeFingerprint(route),
    requestId: randomUUID(),
    phase: 'received',
    received: Date.now(),
    inviter: actor,
    callId: invite.call_id
  })
  inbox.save()
}

export async function verifySocket(config: FeishuConfig) {
  const lark = await import('@larksuiteoapi/node-sdk')
  const appId = process.env.ORCA_FEISHU_APP_ID,
    appSecret = process.env.ORCA_FEISHU_APP_SECRET
  if (!appId || !appSecret) {
    throw new Error('The SDK transport requires ORCA_FEISHU_APP_ID and ORCA_FEISHU_APP_SECRET.')
  }
  const options = {
    appId,
    appSecret,
    domain: config.brand === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu,
    logger: {
      error: () => console.error('Feishu SDK request failed.'),
      warn: () => {},
      info: () => {},
      debug: () => {},
      trace: () => {}
    },
    loggerLevel: lark.LoggerLevel.error
  }
  const api = new lark.Client(options)
  const bot = await api.request({ url: '/open-apis/bot/v3/info/', method: 'GET' }).catch(() => {
    throw new Error('Could not verify the Feishu SDK bot identity.')
  })
  z.object({ bot: z.object({ open_id: z.literal(config.botOpenId) }) }).parse(bot)
  return { lark, options }
}

export async function listenFeishuSocket(
  connection: Awaited<ReturnType<typeof verifySocket>>,
  config: FeishuConfig,
  inbox: FeishuInbox,
  signal: AbortSignal,
  receive: (event: unknown) => void,
  report: (state: 'ready' | 'reconnecting' | 'error') => void
) {
  const { lark, options } = connection
  const socket = new lark.WSClient({
    ...options,
    onReady: () => report('ready'),
    onReconnected: () => report('ready'),
    onReconnecting: () => report('reconnecting'),
    onError: () => report('error')
  })
  const dispatch = new lark.EventDispatcher({ loggerLevel: lark.LoggerLevel.error }).register({
    'im.message.receive_v1': async (data) => receive(socketMessage(config, data)),
    'im.message.reaction.created_v1': (event) => receiveFeishuReaction(config, inbox, event, false),
    'im.message.reaction.deleted_v1': (event) => receiveFeishuReaction(config, inbox, event, true),
    'vc.bot.meeting_invited_v1': async (data) => ingestMeetingInvite(config, inbox, data)
  })
  try {
    if (signal.aborted) {
      return
    }
    await socket.start({ eventDispatcher: dispatch })
    if (!signal.aborted) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true })
      )
    }
  } finally {
    socket.close({ force: true })
  }
}
