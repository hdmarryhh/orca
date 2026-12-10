import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FeishuInbox } from './feishu-inbox'
import { deliverFeishuJob } from './feishu-delivery'
import actionResponses from './__fixtures__/action-responses.json'
import { contracts, fields } from './__fixtures__/action-arguments'
import type * as ProcessHost from '@orca/process-host'
import { runProcess } from '@orca/process-host'
import { expect, it, vi, onTestFinished } from 'vitest'
import { executeFeishuAction, feishuActionPlan, feishuOperations } from './feishu-actions'
import { feishuConfig, routeFeishuMessage } from './feishu-routing'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: vi.fn()
}))

const event = {
  type: 'im.message.receive_v1',
  chat_id: 'oc_room',
  chat_type: 'p2p',
  message_id: 'om_source',
  sender_id: 'ou_operator',
  sender_type: 'user',
  message_type: 'text',
  content: ''
}
const output = (data: unknown) => ({
  code: 0,
  signal: null,
  timedOut: false,
  stdout: JSON.stringify(data),
  stderr: ''
})
function grant(operation: string, bind: Record<string, string>, user: boolean) {
  const cfg = feishuConfig.parse({
    profile: 'fixture',
    botOpenId: 'ou_bot',
    routes: [
      {
        session: 'orca_session_id:fixture',
        chat: 'oc_room',
        operators: ['ou_operator'],
        actions: { work: { operation, bind, ...(user ? { userProfile: 'operator' } : {}) } }
      }
    ]
  })
  const admitted = routeFeishuMessage(cfg, event, () => false)!
  return { cfg, ...admitted }
}
it('covers every enabled action', () =>
  expect(contracts.map(([n]) => n).sort()).toEqual(Object.keys(feishuOperations).sort()))
it.each(contracts)(
  '%s dispatches its pinned arguments and preserves the returned data',
  async (name, command, bound, input, modifiers, identity) => {
    const bind = fields(bound!, name!),
      args = fields(input!, name!)
    const { cfg } = grant(name!, bind, identity === 'user')
    const dir = mkdtempSync(join(tmpdir(), 'orca-action-'))
    onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
    const inbox = new FeishuInbox(dir)
    inbox.receive(cfg, { ...event, content: `/do work ${JSON.stringify(args)}` })
    const profile = identity === 'user' ? 'operator' : 'fixture'
    const run = vi.mocked(runProcess)
    run.mockReset()
    if (identity === 'user') {
      run.mockResolvedValueOnce(output({ ok: true, data: { bot: { open_id: 'ou_bot' } } }))
      run.mockResolvedValueOnce(output({ ok: true, data: { open_id: 'ou_operator' } }))
    }
    const responses: Record<string, unknown> = actionResponses
    const data = responses[name!]
    expect(data).toBeDefined()
    run.mockResolvedValueOnce(output({ ok: true, data }))
    const replies: unknown[] = []
    await deliverFeishuJob(
      cfg,
      inbox,
      inbox.state.jobs[0]!,
      {
        call: async () => {
          throw new Error('Unexpected model turn')
        }
      },
      async (_profile, anchor, threaded, text) => {
        replies.push([anchor, threaded, JSON.parse(text)])
        return { data: { message_id: 'om_result', chat_id: 'oc_room' } }
      }
    )
    expect(replies).toEqual([['om_source', false, data]])
    expect(inbox.state.jobs).toEqual([])
    const argv = command!.split(' ')
    if (bind.path) {
      argv.push(bind.path)
    }
    for (const [k, v] of Object.entries({ ...bind, ...args })) {
      if (k !== 'path') {
        argv.push(`--${k}`, v)
      }
    }
    argv.push(...modifiers!.split(' ').filter(Boolean))
    expect(run.mock.calls.map(([spec]) => [spec.program, ...(spec.args ?? [])])).toEqual([
      ...(identity === 'user'
        ? [
            [
              'lark-cli',
              '--profile',
              profile,
              'api',
              'GET',
              '/open-apis/bot/v3/info/',
              '--as',
              'bot'
            ],
            [
              'lark-cli',
              '--profile',
              profile,
              'api',
              'GET',
              '/open-apis/authen/v1/user_info',
              '--as',
              'user'
            ]
          ]
        : []),
      ['lark-cli', '--profile', profile, ...argv, '--as', identity]
    ])
  }
)
it('blocks mismatched user identities and propagates a nested API error instead of returning business data', async () => {
  const { cfg, destination, message } = grant('mail.send', { to: 'reader@example.invalid' }, true)
  const run = vi.mocked(runProcess)
  run
    .mockReset()
    .mockResolvedValueOnce(output({ ok: true, data: { bot: { open_id: 'ou_bot' } } }))
    .mockResolvedValueOnce(output({ ok: true, data: { open_id: 'ou_stranger' } }))
  await expect(
    executeFeishuAction(
      cfg,
      message,
      feishuActionPlan(destination, message, '/do work {"subject":"hi","body":"fixture"}')!
    )
  ).rejects.toThrow('does not match')
  expect(run).toHaveBeenCalledTimes(2)
  const bot = grant(
    'attendance.read',
    { path: '/open-apis/attendance/v1/groups', params: '{}' },
    false
  )
  run.mockResolvedValueOnce(output({ ok: true, data: { code: 99991672, msg: 'fixture denied' } }))
  await expect(
    executeFeishuAction(
      bot.cfg,
      bot.message,
      feishuActionPlan(bot.destination, bot.message, '/do work')!
    )
  ).rejects.toThrow('99991672')
})
it.each(['approvals', 'stats_datas', 'stats_fields', 'stats_views'])(
  'restricts attendance report POST to a pinned public read operation (%s)',
  (name) => {
    const path = `/open-apis/attendance/v1/user_${name}/query`
    const bot = grant(
      'attendance.read',
      {
        path,
        params: '{"employee_type":"employee_id"}',
        data: '{"user_ids":["fixture_employee"]}'
      },
      false
    )
    expect(feishuActionPlan(bot.destination, bot.message, '/do work')?.args).toEqual([
      'api',
      'POST',
      path,
      '--params',
      '{"employee_type":"employee_id"}',
      '--data',
      '{"user_ids":["fixture_employee"]}'
    ])
    expect(() =>
      grant(
        'attendance.read',
        { path: '/open-apis/attendance/v1/user_flows', params: '{}', data: '{}' },
        false
      )
    ).toThrow()
  }
)
