import { z } from 'zod'
import { larkRequest } from './feishu-transport'

export async function feishuMembers(profile: string, chat: string) {
  const raw = await larkRequest(profile, [
    'im',
    '+chat-members-list',
    '--chat-id',
    chat,
    '--member-types',
    'user',
    '--member-id-type',
    'open_id',
    '--page-all'
  ])
  const { data } = z
    .object({ data: z.object({ users: z.array(z.object({ member_id: z.string() })) }) })
    .parse(raw)
  return new Set(data.users.map((r) => r.member_id))
}
