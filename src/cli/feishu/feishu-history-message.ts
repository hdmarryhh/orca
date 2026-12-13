import { z } from 'zod'

export const historyMessageId = /^om_[\w-]+$/
export const historyMessageSchema = z.object({
  message_id: z.string().regex(historyMessageId),
  chat_id: z.string(),
  create_time: z.coerce.number().int().positive(),
  update_time: z.coerce.number().optional(),
  updated: z.boolean().optional(),
  deleted: z.boolean().optional(),
  mentions: z.array(z.unknown()).nullish(),
  root_id: z.string().optional(),
  parent_id: z.string().optional(),
  thread_id: z.string().optional(),
  sender: z.object({
    id: z.string().min(1),
    id_type: z.string().optional(),
    sender_type: z.string(),
    open_bot_id: z.string().optional()
  }),
  msg_type: z.string(),
  body: z.object({ content: z.string() })
})
export type HistoryMessage = z.infer<typeof historyMessageSchema>

const openIdMention = z.object({ id_type: z.literal('open_id'), id: z.string() })

export function historyAddressee(row: HistoryMessage, member: string, bot: string) {
  if (!row.mentions?.length) {
    return
  }
  const ids = row.mentions.map((mention) => openIdMention.safeParse(mention).data?.id)
  if (ids.includes(member)) {
    return 'trigger'
  }
  return ids.every((id) => id === bot) ? 'HAL' : 'others'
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

export function readHistoryBody(row: HistoryMessage) {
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
  return { text, images }
}
