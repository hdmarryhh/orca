import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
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

function isGroupMember(config: FeishuConfig, route: FeishuRoute, message: FeishuMessage) {
  return (
    route.kind === 'group' &&
    !!route.autoTopics &&
    !!route.classifier &&
    !route.tracking &&
    route.memberMentions !== false &&
    message.chat_type === 'group' &&
    message.sender_type === 'user' &&
    message.sender_id !== config.botOpenId &&
    !route.operators.includes(message.sender_id) &&
    (!config.defaultGroup ||
      !message.tenant_key ||
      message.tenant_key === config.defaultGroup.tenantKey)
  )
}

export function isGroupMemberMention(
  config: FeishuConfig,
  route: FeishuRoute,
  message: FeishuMessage
) {
  return (
    isGroupMember(config, route, message) &&
    !!message.mentions?.some((m) => m.id === config.botOpenId)
  )
}

export function isMemberFeedbackCandidate(
  config: FeishuConfig,
  route: FeishuRoute,
  message: FeishuMessage
) {
  return (
    isGroupMember(config, route, message) &&
    !!message.thread_id &&
    !message.mentions?.length &&
    message.message_type === 'text' &&
    !!message.content.trim() &&
    !message.content.trimStart().startsWith('/')
  )
}
