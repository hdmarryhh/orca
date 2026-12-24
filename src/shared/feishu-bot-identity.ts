import type { BotChatRow } from './bots/bot-chat-row'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { z } from 'zod'

const id = lazyZodSchema(() => z.string().regex(/^ou_[\w-]+$/))
const identity = lazyZodSchema(() =>
  z.object({
    open_id: id,
    app_name: z.string().trim().min(1).max(100).optional().catch(undefined)
  })
)
const bot = lazyZodSchema(() => z.object({ bot: identity }))

export function feishuBotIdentity(result: unknown) {
  return (
    bot.safeParse(result).data?.bot ??
    z.object({ data: bot }).safeParse(result).data?.data.bot ??
    z.object({ data: identity }).safeParse(result).data?.data
  )
}

export function feishuBotOpenId(result: unknown): string | undefined {
  return feishuBotIdentity(result)?.open_id
}

export function acceptsBotChat(
  chat: Pick<BotChatRow, 'id' | 'closed' | 'homeOf'>,
  session: string
) {
  return (
    chat.closed === false &&
    (chat.homeOf === undefined || chat.homeOf === 'owner') &&
    `orca_session_id:${chat.id}` === session
  )
}
