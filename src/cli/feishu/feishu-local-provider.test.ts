import { runProcess } from '@orca/process-host'
import type * as ProcessHost from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { parseApplications } from './feishu-applications'
import { acceptsContinuation } from './feishu-continuation'
import { receiveGroupEvent } from './feishu-default-groups'
import { FeishuInbox } from './feishu-inbox'
import { classifyFeishu } from './feishu-local-provider'

vi.mock('@orca/process-host', async (original) => ({
  ...(await original<typeof ProcessHost>()),
  runProcess: vi.fn()
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const selection = { agent: 'codex', connection: 'local-responses', model: 'fixture' }
const message = {
  type: 'im.message.receive_v1',
  chat_type: 'group',
  chat_id: 'oc_library',
  thread_id: 'omt_new',
  sender_type: 'user',
  sender_id: 'ou_reader',
  message_type: 'text',
  message_id: 'om_first',
  content: '小蓝，查一下书架'
}

function fixture(names: (string | undefined)[]) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-named-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  vi.stubEnv('ORCA_FEISHU_LOCAL_PROVIDER', join(dir, 'fixture-only'))
  vi.stubEnv('ORCA_FEISHU_LOCAL_NAME', undefined)
  const [first, ...additionalBots] = names.map((localName, i) => ({
    profile: `bot${i}`,
    botOpenId: `ou_bot${i}`,
    localName,
    routes: [
      {
        kind: 'group',
        chat: message.chat_id,
        operators: [message.sender_id],
        session: `orca_session_id:group${i}`,
        autoTopics: { workspace: 'fixture', agent: 'codex' },
        classifier: {
          ...selection,
          session: `feishu-provider-00000000-0000-0000-0000-00000000000${i}`
        }
      }
    ]
  }))
  const subscriptions = parseApplications({ ...first, additionalBots }).map((config) => ({
    config,
    inbox: new FeishuInbox(join(dir, config.botOpenId))
  }))
  for (const { inbox, config } of subscriptions) {
    inbox.bind(config, 'local')
    if (names.length > 1) {
      inbox.subscriptions = subscriptions
    }
  }
  const client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))
  const receive = async (changes: Record<string, unknown> = {}) => {
    const jobs = await Promise.all(
      subscriptions.map(({ config, inbox }) =>
        receiveGroupEvent(config, inbox, { ...message, ...changes })
      )
    )
    return jobs.filter((job) => job !== undefined)
  }
  return { subscriptions, client, receive }
}

function response(reply: string) {
  return {
    code: 0,
    signal: null,
    stderr: '',
    timedOut: false,
    stdout: JSON.stringify({ reply, inputTokens: 90 })
  }
}

it('admits only one named operator request and lets the classifier reject it', async () => {
  const { subscriptions, client, receive } = fixture(['小绿', '小蓝'])
  const { inbox, config } = subscriptions[1]!
  const route = config.routes[0]!
  const prompts: string[] = []
  vi.mocked(runProcess).mockImplementation(async (spec) => {
    const { prompt } = JSON.parse(String(spec.input))
    prompts.push(prompt)
    return response(prompts.length === 1 ? 'IGNORE' : 'HAL NEW')
  })
  for (const [id, accepted] of [
    ['om_first', false],
    ['om_second', true]
  ] as const) {
    const jobs = await receive({ message_id: id })
    expect(jobs.map((job) => job.session)).toEqual(['orca_session_id:group1'])
    expect(
      await acceptsContinuation(
        inbox,
        jobs[0]!,
        route.classifier!.session,
        client,
        route.classifier,
        route,
        config
      )
    ).toBe(accepted)
    expect(await receive({ message_id: id })).toEqual([])
  }
  expect(JSON.parse(prompts[0]!.split('\n').at(-1)!)).toMatchObject({
    botName: '小蓝',
    namedBot: '小蓝',
    mentionsBot: false
  })
  expect(prompts[0]).not.toContain('ou_bot')
})

it('does not override parent ownership, a mixed address, permissions or a disabled name', async () => {
  const { subscriptions, receive } = fixture(['小绿', '小蓝'])
  const { inbox, config } = subscriptions[0]!
  inbox.recordReply('om_green', {
    sentTo: 'group',
    chat: message.chat_id,
    session: config.routes[0]!.session,
    thread: 'omt_green',
    at: 1_790_000_000_000
  })
  for (const props of [
    { reply_to: 'om_green' },
    { reply_to: 'om_unverified' },
    { thread_id: 'omt_green' },
    { sender_id: 'ou_guest' },
    { sender_id: 'ou_bot0' },
    { content: '小蓝、小绿，查一下书架' },
    { mentions: [{ id: 'ou_bot0' }] },
    { mentions: [{ id: 'ou_bot1' }, { id: 'ou_guest' }] },
    { content: '小蓝鲸，查一下书架' },
    { content: '查一下书架' }
  ]) {
    expect(await receive(props)).toEqual([])
  }
  subscriptions[0]!.config.localName = '小蓝'
  expect(await receive()).toEqual([])
  expect(
    (await receive({ content: '@小蓝 请查一下', mentions: [{ id: 'ou_bot1' }] })).map(
      (j) => j.session
    )
  ).toEqual(['orca_session_id:group1'])
  const single = fixture([undefined])
  expect(await single.receive()).toEqual([])
  vi.stubEnv('ORCA_FEISHU_LOCAL_NAME', '小蓝')
  expect((await single.receive({ message_id: 'om_new' })).map((j) => j.session)).toEqual([
    'orca_session_id:group0'
  ])
})

it('rejects timed out or truncated decisions even when complete JSON precedes a clean exit', async () => {
  const { client } = fixture(['小蓝'])
  for (const failure of [
    { timedOut: true },
    { outputTruncated: true },
    { stdoutTruncated: true },
    { stderrTruncated: true }
  ]) {
    vi.mocked(runProcess).mockResolvedValueOnce({ ...response('READY'), ...failure })
    await expect(classifyFeishu(client, { selection })).rejects.toThrow('provider failed')
  }
  vi.mocked(runProcess).mockResolvedValueOnce(response('READY'))
  expect((await classifyFeishu(client, { selection })).result.reply).toBe('READY')
})
