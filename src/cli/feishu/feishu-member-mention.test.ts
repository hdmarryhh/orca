import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { feishuBotIdentity } from '../../shared/feishu-bot-identity'
import { RuntimeClient } from '../runtime/client'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { memberAnswer } from './feishu-member-answer'
import { memberContext } from './feishu-member-context'
import { feishuConfig, type FeishuConfig, type FeishuMessage } from './feishu-routing'
import * as transport from './feishu-transport'

const config: FeishuConfig = {
  ...feishuConfig.parse({
    profile: 'fixture',
    botOpenId: 'ou_bot',
    routes: [
      {
        kind: 'group',
        chat: 'oc_demo',
        session: 'orca_session_id:owner',
        operators: ['ou_owner'],
        classifier: {
          agent: 'codex',
          model: 'model',
          connection: 'fixture',
          session: 'feishu-provider-00000000-0000-0000-0000-000000000001'
        },
        autoTopics: { workspace: 'fixture', agent: 'codex' }
      }
    ]
  }),
  verifiedBotName: feishuBotIdentity({ data: { bot: { open_id: 'ou_bot', app_name: '小舟' } } })
    ?.app_name
}
const event: FeishuMessage = {
  type: 'im.message.receive_v1',
  chat_type: 'group',
  chat_id: 'oc_demo',
  message_type: 'text',
  sender_type: 'user',
  sender_id: 'ou_guest',
  message_id: 'om_question',
  create_time: '5000',
  mentions: [{ id: 'ou_bot' }],
  content: '@小舟 试玩链接在哪里？'
}
const directories: string[] = []
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'member-mention-'))
  directories.push(directory)
  const inbox = new FeishuInbox(directory)
  inbox.bind(config, 'local')
  return { inbox, client: new RuntimeClient(directory) }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps public member answers tool-free and stops self-referrals even without history', async () => {
  const { inbox, client } = fixture()
  vi.spyOn(transport, 'larkRequest').mockRejectedValue(new Error('unavailable'))
  const answers = ['@小舟 请给我试玩链接。', '请找小舟确认 GitLab 仓库，再把账号发给小舟。']
  vi.spyOn(client, 'call').mockImplementation(async (method) => {
    if (method !== 'feishu.classify') {
      throw new Error(method)
    }
    return {
      ok: true,
      id: 'fixture',
      _meta: { runtimeId: 'fixture' },
      result: { reply: answers.shift(), inputTokens: 100 }
    }
  })
  const delivered: string[] = []
  for (const [index, content] of [event.content, 'GitLab 权限怎么申请？ @小舟'].entries()) {
    const message = { ...event, message_id: `om_q${index}`, content }
    const job = inbox.receive(config, message)!
    await deliverFeishuJob(config, inbox, job, client, async (_, anchor, _threaded, text) => {
      delivered.push(text)
      return { data: { message_id: `${anchor}_reply` } }
    })
    expect(inbox.receipt(`${message.message_id}_reply`, event.chat_id, job.session)?.linked).toBe(
      false
    )
    expect(
      inbox.receive(config, { ...message, sender_id: 'ou_bot', message_id: `om_echo${index}` })
    ).toBeUndefined()
  }
  expect(delivered).toHaveLength(2)
  expect(delivered[0]).toMatch(/我.*试玩.*入口/)
  expect(delivered[1]).toMatch(/我.*权限.*管理员/)
  expect(delivered.join('')).not.toContain('小舟')
  expect(inbox.state.threadBindings ?? []).toEqual([])
})

it('binds app_id via same-group outbound receipts only and distinguishes mentions by open_id', async () => {
  const { inbox } = fixture()
  const job = inbox.receive(config, event)!
  // Previously queued member turns can contain mixed mentions.
  job.message = { ...event, reply_to: 'om_reply', mentions: [{ id: 'ou_peer' }, { id: 'ou_bot' }] }
  const receipt = {
    chat: 'oc_demo',
    session: job.session,
    sentTo: 'group' as const,
    at: 4000,
    linked: false
  }
  inbox.recordReply('om_reply', receipt)
  inbox.recordReply('om_elsewhere', { ...receipt, chat: 'oc_else' })
  inbox.recordReply('om_incoming', { ...receipt, sentTo: undefined })
  inbox.recordReply('om_another', { ...receipt, session: 'other' })
  const row = (id: string, app: string) => ({
    message_id: id,
    chat_id: 'oc_demo',
    create_time: '4000',
    msg_type: 'text',
    body: { content: JSON.stringify({ text: id.slice(3) }) },
    sender: { sender_type: 'app', id_type: 'app_id', id: app }
  })
  const mentions = [
    { id_type: 'open_id', id: 'ou_peer', key: '@_user_1', name: '小舟' },
    { id_type: 'open_id', id: 'ou_bot', key: '@_user_2', name: '小舟' }
  ]
  const trigger = {
    ...row('om_question', ''),
    create_time: '5000',
    parent_id: 'om_reply',
    body: { content: JSON.stringify({ text: '@_user_1 和 @_user_2 请区分' }) },
    mentions,
    sender: { sender_type: 'user', id: 'ou_guest' }
  }
  const reply = { ...row('om_reply', 'cli_self'), parent_id: 'om_peer' }
  const items = [
    trigger,
    reply,
    row('om_same', 'cli_self'),
    {
      ...row('om_peer', ''),
      sender: { sender_type: 'user', id: 'ou_peer' },
      mentions,
      body: { content: JSON.stringify({ text: '@_user_2 你好' }) }
    },
    row('om_elsewhere', 'cli_other'),
    row('om_another', 'cli_foreign'),
    row('om_incoming', 'cli_in'),
    { ...row('om_conflict', 'cli_self'), sender: { ...reply.sender, open_bot_id: 'ou_other' } }
  ]
  vi.spyOn(transport, 'larkRequest').mockResolvedValue({ data: { items } })
  const context = await memberContext(config, config.routes[0]!, inbox, job)
  const snapshot = JSON.parse(context.prompt.split('\n')[1]!)
  expect(context.prompt).not.toMatch(/\b(?:ou|om|oc|cli)_/)
  expect(snapshot.botName).toBe('小舟')
  expect(snapshot.message).toEqual({
    speaker: 'trigger',
    replyTo: 'R1',
    text: '@member2 和 @self 请区分',
    mentions: ['member2', 'self']
  })
  expect(
    snapshot.recent
      .filter((r: { speaker: string }) => r.speaker === 'self')
      .map((r: { text: string }) => r.text)
  ).toEqual(['same', 'reply'])
  expect(snapshot.recent).toContainEqual(
    expect.objectContaining({ turn: 'R1', relation: 'quote', replyTo: 'R3' })
  )
  expect(snapshot.recent).toContainEqual(
    expect.objectContaining({ turn: 'R3', speaker: 'member2', mentions: ['member2', 'self'] })
  )
  expect(memberAnswer(config, context, event.content, '@小舟 请这位同事确认。')).toBe(
    '@小舟 请这位同事确认。'
  )
  expect(
    memberAnswer(config, context, event.content, '<at user_id="ou_bot">小舟</at> 请确认')
  ).not.toContain('ou_bot')
})

it('preserves quotes and distinct addressees while catching direct or indirect self-address', () => {
  const identity = { names: new Set(['舟+']), others: new Set(['舟+助手']) }
  for (const answer of [
    '@舟+助手 请确认。',
    '@舟+-助手 请确认。',
    '@舟+_review 请确认。',
    '@舟+.review 请确认。',
    '原文是“@舟+ 请给链接”。',
    '我叫舟+，可以解释这段话。',
    '@其他机器人 请提供说明。'
  ]) {
    expect(memberAnswer(config, identity, event.content, answer)).toBe(answer)
  }
  for (const answer of [
    '＠舟+，给我发一下。',
    '请让舟+帮忙确认。',
    '可向舟+索取试玩地址。',
    '舟+，请提供一下。',
    '@self 请确认。'
  ]) {
    expect(memberAnswer(config, identity, event.content, answer)).not.toBe(answer)
  }
})

it('does not infer a bot name from untrusted text or grant membership based on a typed @', async () => {
  const { inbox } = fixture()
  const unnamed = { ...config, verifiedBotName: undefined }
  expect(inbox.receive(unnamed, { ...event, mentions: [] })).toBeUndefined()
  expect(inbox.receive(unnamed, { ...event, mentions: [{ id: 'ou_else' }] })).toBeUndefined()
  expect(inbox.receive(unnamed, { ...event, sender_type: 'app' })).toBeUndefined()
  const job = inbox.receive(unnamed, event)!
  vi.spyOn(transport, 'larkRequest').mockResolvedValue({ data: { items: [] } })
  const context = await memberContext(unnamed, unnamed.routes[0]!, inbox, job)
  expect([...context.names]).toEqual([])
  expect(JSON.parse(context.prompt.split('\n')[1]!).message).toEqual({
    speaker: 'trigger',
    mentions: ['self'],
    text: event.content
  })
})
