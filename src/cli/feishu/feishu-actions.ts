import { z } from 'zod'
import type { FeishuConfig, FeishuRoute, FeishuMessage } from './feishu-routing'
import { checkFeishuBot, larkRequest } from './feishu-transport'

import { feishuOperations } from './feishu-operations'
export { feishuOperations } from './feishu-operations'

const safeValue = z
  .string()
  .min(1)
  .max(32_000)
  .refine((s) => !/^\s*[@-]/u.test(s) && !s.includes('\0'))
const fields = z.record(z.string(), safeValue)
function attendanceReport(path: string | undefined) {
  return /^\/open-apis\/attendance\/v1\/user_(approvals|stats_datas|stats_fields|stats_views)\/query$/.test(
    path ?? ''
  )
}

export const actionGrant = z
  .object({
    operation: z.string().refine((name) => Object.hasOwn(feishuOperations, name)),
    bind: fields.default({}),
    userProfile: z
      .string()
      .regex(/^[\w.-]+$/)
      .optional()
  })
  .strict()
  .refine((grant) => {
    const action = feishuOperations[grant.operation]
    if (grant.bind.path) {
      const domain = grant.operation.split('.')[0]
      const prefix =
        domain === 'recruitment'
          ? /^\/open-apis\/hire\/v[12]\//
          : domain === 'attendance'
            ? /^\/open-apis\/attendance\/v1\//
            : /^\/open-apis\/approval\/v4\//
      if (
        !prefix.test(grant.bind.path) ||
        !/^\/open-apis(?:\/[a-zA-Z0-9_-]+)+$/.test(grant.bind.path)
      ) {
        return false
      }
    }
    const required =
      grant.operation === 'attendance.read' && attendanceReport(grant.bind.path)
        ? ['path', 'params', 'data']
        : (action?.fixed?.split(' ') ?? [])
    return (
      action &&
      required.every((key) => Object.hasOwn(grant.bind, key)) &&
      Object.keys(grant.bind).every((key) => required.includes(key)) &&
      Boolean(action.user) === Boolean(grant.userProfile)
    )
  }, 'Bind the exact resource flags required by the operation. Personal user-token operations require a separate userProfile.')

export function feishuActionPlan(route: FeishuRoute, message: FeishuMessage, words: string) {
  const match = /^\/do\s+([\w.-]+)(?:\s+([\s\S]+))?$/.exec(words)
  if (!match || message.sender_type !== 'user') {
    return null
  }
  const grant = Object.hasOwn(route.actions, match[1]!) ? route.actions[match[1]!] : undefined
  if (!grant) {
    throw new Error('This action is unavailable in this conversation.')
  }
  const action = feishuOperations[grant.operation]!
  if (
    (action.user || /^(attendance|approval|recruitment)\./.test(grant.operation)) &&
    (message.chat_type !== 'p2p' || route.operators.length !== 1)
  ) {
    throw new Error('Personal data requires a single-operator direct conversation.')
  }
  const input = fields.parse(JSON.parse(match[2] || '{}'))
  const allowed = action.input?.split(' ') ?? []
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new Error('This action received an unsupported input flag.')
  }
  if (
    grant.operation.startsWith('doc.') &&
    input.content &&
    /!\[|<\s*(?:img|source|whiteboard|html5-block)\b/i.test(input.content)
  ) {
    throw new Error('Document actions accept text and Markdown without embedded resources.')
  }
  if (grant.operation === 'doc.replace' && (!input.pattern || !input.content)) {
    throw new Error('Specify the replacement and the matching text.')
  }
  const args = action.command.split(' ')
  if (grant.operation === 'attendance.read' && attendanceReport(grant.bind.path)) {
    args[1] = 'POST'
  }
  if (grant.bind.path) {
    args.push(grant.bind.path)
  }
  for (const [key, value] of Object.entries({ ...grant.bind, ...input })) {
    if (key === 'path') {
      continue
    }
    args.push(`--${key}`, value)
  }
  if (grant.operation === 'doc.append' || grant.operation === 'doc.replace') {
    args.push(
      '--command',
      grant.operation === 'doc.append' ? 'append' : 'str_replace',
      '--doc-format',
      'markdown'
    )
  }
  if (grant.operation === 'doc.read' && input.keyword) {
    args.push('--scope', 'keyword')
  }
  if (grant.operation === 'doc.create') {
    args.push('--doc-format', 'markdown')
  }
  if (grant.operation === 'minutes.summary') {
    args.push('--summary', '--todo')
  }
  if (grant.operation === 'mail.send') {
    args.push('--confirm-send')
  }
  if (['chat.recall', 'drive.grant', 'drive.revoke'].includes(grant.operation)) {
    args.push('--yes')
  }
  if (grant.operation === 'chat.history' || grant.operation === 'chat.message') {
    args.push('--no-reactions')
  }
  if (grant.operation.startsWith('base.')) {
    args.push('--format', 'json')
  }
  return { args, write: action.write === true, userProfile: grant.userProfile }
}

export async function executeFeishuAction(
  config: FeishuConfig,
  message: FeishuMessage,
  plan: NonNullable<ReturnType<typeof feishuActionPlan>>
) {
  const profile = plan.userProfile ?? config.profile
  if (plan.userProfile) {
    await checkFeishuBot({ ...config, profile })
    const who = await larkRequest(
      profile,
      ['api', 'GET', '/open-apis/authen/v1/user_info'],
      undefined,
      'user'
    )
    const identity = z.object({ open_id: z.literal(message.sender_id) })
    if (
      !z.object({ data: identity }).safeParse(who).success &&
      !z.object({ data: z.object({ data: identity }) }).safeParse(who).success
    ) {
      throw new Error('The authorized user does not match the Feishu sender.')
    }
  }
  const value = await larkRequest(profile, plan.args, undefined, plan.userProfile ? 'user' : 'bot')
  const response = z.object({ data: z.unknown() }).safeParse(value)
  const output = JSON.stringify(response.success ? (response.data.data ?? {}) : {})
  return output.length > 16000
    ? `${output.slice(0, 16000)}\nResult truncated. Narrow the query or request another page.`
    : output
}
