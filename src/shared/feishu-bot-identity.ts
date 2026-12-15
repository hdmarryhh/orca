import { lazyZodSchema } from './schema/lazy-zod-schema'
import { z } from 'zod'

const id = lazyZodSchema(() => z.string().regex(/^ou_[\w-]+$/))
const bot = lazyZodSchema(() => z.object({ bot: z.object({ open_id: id }) }))

export function feishuBotOpenId(result: unknown): string | undefined {
  return (
    bot.safeParse(result).data?.bot.open_id ??
    z.object({ data: bot }).safeParse(result).data?.data.bot.open_id ??
    z.object({ data: z.object({ open_id: id }) }).safeParse(result).data?.data.open_id
  )
}
