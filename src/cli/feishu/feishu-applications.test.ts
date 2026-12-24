import { prepareAgentReply, reconcileQueuedReply } from './feishu-request-reply'
import * as transport from './feishu-transport'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { parseApplications } from './feishu-applications'
import { checkFeishuRoutes } from './feishu-check-routes'
import { FeishuInbox } from './feishu-inbox'
import { checkSessionOwners } from './feishu-supervisor'
import { feishuAskInstructions, activeFeishuSource } from './feishu-item-questions'

const first = {
  profile: 'alpha',
  botOpenId: 'ou_alpha',
  routes: [
    { kind: 'group', chat: 'oc_shared', operators: ['ou_owner'], session: 'orca_session_id:first' }
  ]
}
const second = {
  profile: 'beta',
  botOpenId: 'ou_beta',
  routes: [
    {
      kind: 'group',
      chat: 'oc_shared',
      operators: ['ou_reader', 'ou_owner'],
      session: 'orca_session_id:second',
      orcaBotId: 'catalogue'
    }
  ]
}
const message = {
  type: 'im.message.receive_v1',
  chat_type: 'group',
  chat_id: 'oc_shared',
  sender_type: 'user',
  sender_id: 'ou_owner',
  message_id: 'om_request',
  message_type: 'text',
  mentions: [{ id: 'ou_alpha' }],
  content: 'Please check'
}

const now = 1_790_000_000_000

function fixture() {
  vi.useFakeTimers({ toFake: ['Date'], now })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const root = mkdtempSync(join(tmpdir(), 'feishu-apps-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const configs = parseApplications({ ...first, additionalBots: [second] })
  const open = () => {
    const subscriptions = configs.map((config) => ({
      config,
      inbox: new FeishuInbox(join(root, config.botOpenId))
    }))
    for (const { config, inbox } of subscriptions) {
      inbox.subscriptions = subscriptions
      inbox.bind(config, 'local')
    }
    const admit = (event: unknown) =>
      subscriptions.flatMap(({ config, inbox }) =>
        inbox.receive(config, event) ? [config.profile] : []
      )
    return { a: subscriptions[0]!, b: subscriptions[1]!, admit }
  }
  return { root, open }
}

it('rejects duplicate identities, sessions, and reassignment of a previous bot’s chats', () => {
  expect(parseApplications(first)).toHaveLength(1)
  for (const conflict of [
    { profile: 'alpha' },
    { botOpenId: 'ou_alpha' },
    { routes: first.routes }
  ]) {
    expect(() =>
      parseApplications({ ...first, additionalBots: [{ ...second, ...conflict }] })
    ).toThrow('Duplicate Feishu')
  }
  const { root, open } = fixture()
  const { a, b } = open()
  expect(() => a.inbox.receive(b.config, message)).toThrow('different CLI profile')
  expect(() =>
    checkSessionOwners(root, parseApplications({ ...second, routes: first.routes }), 'local')
  ).toThrow('different Feishu bot')
})

it('admits only one addressed bot before receipts and requires a unique durable owner for unmentioned replies', () => {
  const { open } = fixture()
  const { a, b, admit } = open()
  expect(admit({ ...message, mentions: [] })).toEqual([])
  expect(admit({ ...message, mentions: [{ id: 'ou_alpha' }, { id: 'ou_beta' }] })).toEqual([])
  expect(admit({ ...message, sender_id: 'ou_reader' })).toEqual([])
  expect(admit({ ...message, sender_type: 'app', sender_id: 'ou_beta' })).toEqual([])
  expect(admit(message)).toEqual(['alpha'])
  const job = a.inbox.state.jobs[0]!
  feishuAskInstructions(a.inbox, job, job.session, a.config.routes[0]!, a.config)
  const source = Object.values(a.inbox.state.askSources!)[0]!
  expect(activeFeishuSource({ ...a.config, botOpenId: 'ou_beta' }, a.inbox, source)).toBe(false)
  a.inbox.finish(job)
  const receipt = {
    chat: 'oc_shared',
    sentTo: 'group' as const,
    thread: 'omt_shared',
    at: now
  }
  a.inbox.recordReply('om_sent_a', { ...receipt, session: job.session })
  a.inbox.save()
  const follow = { ...message, message_id: 'om_next', thread_id: 'omt_shared', mentions: [] }
  expect(open().admit(message)).toEqual([])
  expect(open().admit(follow)).toEqual(['alpha'])
  b.inbox.recordReply('om_sent_b', { ...receipt, session: 'orca_session_id:second' })
  b.inbox.save()
  const restarted = open()
  expect(restarted.admit({ ...follow, message_id: 'om_ambiguous' })).toEqual([])
  expect(
    restarted.admit({ ...follow, message_id: 'om_explicit', mentions: [{ id: 'ou_beta' }] })
  ).toEqual(['beta'])
  expect(
    restarted.a.inbox.receive(
      a.config,
      {
        ...message,
        message_id: 'om_history',
        thread_id: 'omt_shared',
        mentions: [{ id: 'ou_beta' }]
      },
      'history'
    )
  ).toBeUndefined()
})

it('rejects a different target Bot and prevents cross-profile attachment calls before dispatch', async () => {
  const { root, open } = fixture()
  const { a, b } = open()
  const client = new RuntimeClient(root)
  vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'fixture',
    ok: true,
    _meta: { runtimeId: 'fixture' },
    result: { chats: [{ id: 'first', closed: false }] }
  }))
  await expect(checkFeishuRoutes(b.config, client, true)).rejects.toThrow('does not belong')
  await expect(
    transport.withApplication(a.config, () =>
      transport.larkRequest('beta', ['im', '+messages-resources-download'])
    )
  ).rejects.toThrow('Unexpected Feishu profile')
})

it('holds a mismatched async answer and credits a native file only to its verified sender', async () => {
  const { root, open } = fixture()
  const { a, b } = open()
  const one = a.inbox.receive(a.config, message)!
  const two = b.inbox.receive(b.config, { ...message, mentions: [{ id: 'ou_beta' }] })!
  one.phase = 'waiting'
  const client = new RuntimeClient(root)
  vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'fixture',
    ok: true,
    _meta: { runtimeId: 'fixture' },
    result: {
      status: 'done',
      outcome: 'success',
      turn: 'own',
      reply: 'private',
      requestId: one.requestId,
      orcaSessionId: 'second'
    }
  }))
  await prepareAgentReply(a.config, a.config.routes[0]!, a.inbox, one, client)
  expect(one.phase).toBe('held')
  expect(one.replies).toBeUndefined()
  const native = {
    message_id: 'om_file',
    chat_id: 'oc_shared',
    parent_id: 'om_request',
    create_time: now,
    sender: { id: 'cli_beta', sender_type: 'app', open_bot_id: 'ou_beta' },
    deleted: false,
    msg_type: 'file',
    body: { content: '{}' }
  }
  const history = vi
    .spyOn(transport, 'larkRequest')
    .mockResolvedValue({ data: { items: [native] } })
  onTestFinished(() => {
    history.mockRestore()
  })
  for (const pending of [one, two]) {
    pending.checkExistingReply = true
    pending.deliveryNotice = true
  }
  await Promise.all([
    reconcileQueuedReply(a.config, a.inbox, one),
    reconcileQueuedReply(b.config, b.inbox, two)
  ])
  expect(one.nativeReply).toBeUndefined()
  expect(two.nativeReply).toBe('om_file')
})

it('never falls back to the root for a reply to a different or unconfirmed addressee', () => {
  const { open } = fixture()
  const { a, b, admit } = open()
  a.inbox.recordReply('om_a_reply', {
    chat: 'oc_shared',
    session: 'orca_session_id:first',
    sentTo: 'group',
    thread: 'omt_room',
    at: now
  })
  const parent = {
    ...message,
    message_id: 'om_for_b',
    thread_id: 'omt_room',
    mentions: [{ id: 'ou_beta' }]
  }
  const follow = { ...parent, message_id: 'om_follow', reply_to: 'om_for_b', mentions: [] }
  expect(a.inbox.receive(a.config, parent)).toBeUndefined()
  expect(admit(follow)).toEqual([])
  expect(admit(parent)).toEqual(['beta'])
  expect(admit(follow)).toEqual(['beta'])
  expect(admit({ ...follow, message_id: 'om_answer_a', reply_to: 'om_a_reply' })).toEqual(['alpha'])
  expect(b.inbox.state.jobs.map((job) => job.message.message_id)).toEqual(['om_for_b', 'om_follow'])
  const single = new FeishuInbox(join(a.inbox.file, '..'))
  expect(single.receive(a.config, parent)).toBeUndefined()
  expect(single.receive(a.config, follow)).toBeUndefined()
  expect(single.receive(a.config, parent, 'history')).toBeUndefined()
  expect(single.state.jobs.map((job) => job.message.message_id)).toEqual(['om_answer_a'])
  expect(Object.keys(single.state.receipts)).toEqual(['om_a_reply'])
})
