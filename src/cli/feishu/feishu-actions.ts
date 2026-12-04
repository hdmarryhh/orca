import { z } from 'zod'
import type { FeishuConfig, FeishuRoute, FeishuMessage } from './feishu-routing'
import { checkFeishuBot, larkRequest } from './feishu-transport'

type Action = { command: string; fixed?: string; input?: string; write?: true; user?: true }
export const feishuOperations: Record<string, Action> = {
  'chat.list': { command: 'im +chat-list', input: 'page-token' },
  'chat.history': {
    command: 'im +chat-messages-list',
    fixed: 'chat-id',
    input: 'start end page-token'
  },
  'chat.search': {
    command: 'im +messages-search',
    fixed: 'chat-id',
    input: 'query start end page-token'
  },
  'chat.members': { command: 'im +chat-members-list', fixed: 'chat-id', input: 'page-token' },
  'chat.send': { command: 'im +messages-send', fixed: 'chat-id', input: 'text', write: true },
  'chat.dm': { command: 'im +messages-send', fixed: 'user-id', input: 'text', write: true },
  'chat.message': { command: 'im +messages-mget', fixed: 'message-ids' },
  'chat.reply': { command: 'im +messages-reply', fixed: 'message-id', input: 'text', write: true },
  'chat.recall': { command: 'im messages delete', fixed: 'message-id', write: true },
  'attendance.read': { command: 'api GET', fixed: 'path params' },
  'approval.read': { command: 'api GET', fixed: 'path params' },
  'recruitment.read': { command: 'api GET', fixed: 'path params' },
  'attendance.timesheets': {
    command: 'api POST /open-apis/attendance/v1/user_tasks/query',
    fixed: 'params data'
  },
  'attendance.adjustments': {
    command: 'api POST /open-apis/attendance/v1/user_task_remedys/query',
    fixed: 'params data'
  },
  'attendance.shifts': {
    command: 'api POST /open-apis/attendance/v1/user_daily_shifts/query',
    fixed: 'params data'
  },
  'approval.search': {
    command: 'api POST /open-apis/approval/v4/approvals/search',
    fixed: 'params data'
  },
  'recruitment.tests': {
    command: 'api POST /open-apis/hire/v1/tests/search',
    fixed: 'params data'
  },
  'attendance.flows': {
    command: 'api POST /open-apis/attendance/v1/user_flows/query',
    fixed: 'params data'
  },
  'attendance.groups': { command: 'api GET /open-apis/attendance/v1/groups', fixed: 'params' },
  'approval.instances': {
    command: 'api POST /open-apis/approval/v4/instances/query',
    fixed: 'params data'
  },
  'approval.tasks': {
    command: 'api POST /open-apis/approval/v4/tasks/query',
    fixed: 'params data'
  },
  'recruitment.jobs': { command: 'api GET /open-apis/hire/v1/jobs', fixed: 'params' },
  'recruitment.requirements': {
    command: 'api POST /open-apis/hire/v1/job_requirements/list_v2',
    fixed: 'params data'
  },
  'chat.thread': { command: 'im +threads-messages-list', fixed: 'thread', input: 'page-token' },
  'chat.resolve': { command: 'im +chat-search', input: 'query' },
  'chat.react': { command: 'im reactions create', fixed: 'message-id data', write: true },
  'chat.unreact': { command: 'im reactions delete', fixed: 'message-id reaction-id', write: true },
  'doc.create': {
    command: 'docs +create',
    fixed: 'parent-token',
    input: 'title content',
    write: true
  },
  'drive.members': { command: 'drive +member-list', fixed: 'token type' },
  'drive.grant': {
    command: 'drive +member-add',
    fixed: 'token type member-id member-type perm',
    write: true
  },
  'drive.revoke': {
    command: 'drive +member-remove',
    fixed: 'token type member-id member-type',
    write: true
  },
  'wiki.node': { command: 'wiki +node-get', fixed: 'node-token' },
  'doc.read': { command: 'docs +fetch', fixed: 'doc', input: 'keyword' },
  'doc.append': { command: 'docs +update', fixed: 'doc', input: 'content', write: true },
  'doc.replace': { command: 'docs +update', fixed: 'doc', input: 'pattern content', write: true },
  'sheet.tabs': { command: 'sheets +workbook-info', fixed: 'spreadsheet-token' },
  'sheet.read': {
    command: 'sheets +cells-get',
    fixed: 'spreadsheet-token sheet-id',
    input: 'range'
  },
  'sheet.write': {
    command: 'sheets +cells-set',
    fixed: 'spreadsheet-token sheet-id range',
    input: 'cells',
    write: true
  },
  'base.tables': { command: 'base +table-list', fixed: 'base-token' },
  'base.fields': { command: 'base +field-list', fixed: 'base-token table-id' },
  'base.records': {
    command: 'base +record-list',
    fixed: 'base-token table-id',
    input: 'offset limit'
  },
  'base.record': { command: 'base +record-get', fixed: 'base-token table-id', input: 'record-id' },
  'base.create': {
    command: 'base +record-upsert',
    fixed: 'base-token table-id',
    input: 'json',
    write: true
  },
  'base.update': {
    command: 'base +record-upsert',
    fixed: 'base-token table-id record-id',
    input: 'json',
    write: true
  },
  'contact.find': { command: 'contact +search-user', input: 'query', user: true },
  'meeting.detail': { command: 'vc +detail', fixed: 'meeting-ids' },
  'minutes.summary': { command: 'minutes +detail', fixed: 'minute-tokens' },
  'task.create': {
    command: 'task +create',
    fixed: 'tasklist-id',
    input: 'summary description due',
    write: true
  },
  'task.create-assigned': {
    command: 'task +create',
    fixed: 'tasklist-id assignee',
    input: 'summary description due',
    write: true
  },
  'task.update': {
    command: 'task +update',
    fixed: 'task-id',
    input: 'summary description due',
    write: true
  },
  'task.remind': { command: 'task +reminder', fixed: 'task-id', input: 'set', write: true },
  'mail.search': { command: 'mail +triage', input: 'query page-token', user: true },
  'mail.message': { command: 'mail +message', input: 'message-id', user: true },
  'mail.thread': { command: 'mail +thread', input: 'thread-id', user: true },
  'mail.draft': {
    command: 'mail +draft-create',
    fixed: 'to',
    input: 'subject body',
    write: true,
    user: true
  },
  'mail.send': {
    command: 'mail +send',
    fixed: 'to',
    input: 'subject body',
    write: true,
    user: true
  }
}

const safeValue = z
  .string()
  .min(1)
  .max(32_000)
  .refine((s) => !/^\s*[@-]/u.test(s) && !s.includes('\0'))
const fields = z.record(z.string(), safeValue)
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
    const required = action?.fixed?.split(' ') ?? []
    return (
      action &&
      required.every((key) => Object.hasOwn(grant.bind, key)) &&
      Object.keys(grant.bind).every((key) => required.includes(key)) &&
      Boolean(action.user) === Boolean(grant.userProfile)
    )
  }, 'Bind the exact resource flags required by the operation. Mail requires a separate userProfile.')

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
  const args = action.command.split(' ')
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
  const output = JSON.stringify(
    response.success && response.data.data !== undefined ? response.data.data : value
  )
  return output.length > 16000
    ? `${output.slice(0, 16000)}\nResult truncated. Narrow the query or request another page.`
    : output
}
