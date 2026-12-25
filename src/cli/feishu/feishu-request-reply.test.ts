import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentWaitVerdict } from '../../shared/agent-conversations/agent-conversation-contracts'
import { RuntimeClient } from '../runtime/client'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { askMatter } from './feishu-matter-recall'
import { feishuConfig } from './feishu-routing'
import * as transport from './feishu-transport'

const config = feishuConfig.parse({
  profile: 'fiction',
  botOpenId: 'ou_librarian',
  routes: [{ chat: 'oc_library', operators: ['ou_reader'], session: 'orca_session_id:catalogue' }]
})
const event = {
  type: 'im.message.receive_v1',
  message_id: 'om_shelves',
  sender_id: 'ou_reader',
  sender_type: 'user',
  chat_id: 'oc_library',
  chat_type: 'group',
  message_type: 'text',
  thread_id: 'omt_library',
  root_id: 'om_root',
  mentions: [{ id: 'ou_librarian' }],
  content: '请核对书架编号'
}
function reply(id: string, parent: string, text: string) {
  return {
    message_id: id,
    parent_id: parent,
    chat_id: event.chat_id,
    thread_id: event.thread_id,
    deleted: false,
    create_time: Date.now(),
    msg_type: 'text',
    body: { content: JSON.stringify({ text }) },
    sender: { id: 'cli_library', sender_type: 'app', open_bot_id: 'ou_librarian' }
  }
}

let dir: string
let inbox: FeishuInbox
let client: RuntimeClient
let history: ReturnType<typeof reply>[]
let verdict: AgentWaitVerdict
let workerWait: ((id: string) => AgentWaitVerdict) | undefined
let waits: number
let sends: number
let posted: string[]
let accepted: Map<string, string>
let loseReceipt: boolean

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  dir = mkdtempSync(join(tmpdir(), 'orca-reply-owner-'))
  inbox = new FeishuInbox(dir)
  history = []
  posted = []
  accepted = new Map()
  workerWait = undefined
  waits = 0
  sends = 0
  loseReceipt = false
  verdict = { status: 'done', turn: 'shared', outcome: 'success', reply: '另一位读者的书单' }
  client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'agent.wait') {
      waits++
      if (workerWait && params && typeof params === 'object' && 'requestId' in params) {
        verdict = workerWait(String(params.requestId))
      }
    } else if (method === 'agent.send') {
      sends++
    } else {
      throw new Error('unexpected method')
    }
    return {
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result: method === 'agent.wait' ? verdict : { status: 'accepted' }
    }
  })
  vi.spyOn(transport, 'larkRequest').mockImplementation(async (_profile, args) => {
    if (args[1] !== 'GET') {
      throw new Error('unexpected transport')
    }
    return { data: { data: { items: args[2] === '/open-apis/im/v1/messages' ? history : [] } } }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

async function deliver(id = event.message_id) {
  const job = inbox.state.jobs.find((row) => row.message.message_id === id)!
  await deliverFeishuJob(
    config,
    inbox,
    job,
    client,
    async (_profile, anchor, _thread, text, key) => {
      posted.push(text)
      const payload = JSON.stringify([anchor, text])
      expect(accepted.get(key) ?? payload).toBe(payload)
      accepted.set(key, payload)
      if (loseReceipt) {
        loseReceipt = false
        throw new Error('connection lost after sending')
      }
      return { data: { message_id: `om_sent_${key}`, chat_id: event.chat_id, parent_id: anchor } }
    }
  )
}

function workerStatus(shared: string) {
  const status = new Map<string, 'settling' | 'final'>()
  workerWait = (requestId) => {
    const job = inbox.state.jobs.find((j) => j.requestId === requestId)!
    const binding = {
      request: job.workerRequest!.reference,
      item: job.message.message_id,
      dispatches: [requestId]
    }
    const state = status.get(requestId) ?? 'working'
    return {
      requestId,
      orcaSessionId: 'catalogue',
      status: 'done',
      outcome: 'success',
      turn: requestId === shared ? 'shared' : 'own',
      reply: 'FEISHU_PENDING',
      feishuReply:
        state === 'final' ? { ...binding, state, text: 'Shelf 42' } : { ...binding, state }
    }
  }
  return status
}

it('retains independent pending requests past the fallback and resumes only the matching final receipt', async () => {
  const a = inbox.receive(config, event)!
  const second = {
    ...event,
    message_id: 'om_other',
    thread_id: 'omt_other',
    root_id: 'om_other_root'
  }
  const b = inbox.receive(config, second)!
  const status = workerStatus(a.requestId)
  await Promise.all([deliver(), deliver(second.message_id)])
  vi.setSystemTime(Date.now() + 180000)
  status.set(a.requestId, 'settling')
  history.push(reply('om_progress', event.message_id, 'In progress'), {
    ...reply('om_direct', second.message_id, 'Shelf 42'),
    thread_id: second.thread_id
  })
  inbox = new FeishuInbox(dir)
  await deliver()
  expect(inbox.state.jobs).toHaveLength(2)
  expect(inbox.state.jobs.find((j) => j.requestId === a.requestId)?.workerReply?.settling).toBe(
    true
  )
  expect(inbox.state.receipts.om_shelves).toBeUndefined()
  expect(posted).toEqual([])
  status.set(b.requestId, 'final')
  await deliver(second.message_id)
  expect(inbox.state.receipts.om_other?.nativeReply).toBe('om_direct')
  expect(inbox.state.receipts.om_other?.workerFinal).toBe('om_direct')
  inbox.finish(b)
  expect(inbox.state.jobs.map((j) => j.requestId)).toEqual([a.requestId])
  expect(inbox.state.receipts.om_other?.workerFinal).toBe('om_direct')
  status.set(a.requestId, 'final')
  loseReceipt = true
  await expect(deliver()).rejects.toThrow('connection lost')
  inbox = new FeishuInbox(dir)
  await deliver()
  expect(inbox.state.receipts.om_shelves?.workerFinal).toBe(`om_sent_${[...accepted.keys()][0]}`)
  expect(Array.from(accepted.values())).toEqual([JSON.stringify(['om_shelves', 'Shelf 42'])])
  expect(sends).toBe(2)
  expect(new FeishuInbox(dir).receive(config, event)).toBeUndefined()
  expect(inbox.state.jobs).toEqual([])
})

it.each(['expired', 'different worker', 'different parent'])(
  'drops an unsafe restored final (%s)',
  async (reason) => {
    const a = inbox.receive(config, event)!
    const status = workerStatus(a.requestId)
    await deliver()
    status.set(a.requestId, 'final')
    inbox = new FeishuInbox(dir)
    const pending = inbox.state.jobs[0]!
    if (reason === 'expired') {
      vi.setSystemTime(Date.now() + 86_400_001)
    } else if (reason === 'different worker') {
      pending.workerReply!.dispatches = ['another']
    } else {
      inbox.state.askSources![pending.workerRequest!.reference]!.origin.message_id = 'om_changed'
    }
    await deliver()
    expect(inbox.state.jobs).toEqual([])
    expect(posted).toEqual([])
    expect(inbox.state.receipts.om_shelves?.workerFinal).toBeUndefined()
  }
)

it.each([
  'valid',
  'wrong key',
  'wrong request',
  'wrong session',
  'wrong bot',
  'nested control',
  'quiet'
])('checks the public header on an ordinary turn (%s)', async (scenario) => {
  const job = inbox.receive(config, event)!
  workerWait = (requestId) => {
    if (scenario === 'wrong bot') {
      job.workerRequest!.bot = 'ou_other'
    }
    const key = scenario === 'wrong key' ? 'a'.repeat(64) : job.workerRequest!.reference
    const body =
      scenario === 'nested control'
        ? 'FEISHU_PENDING'
        : scenario === 'quiet'
          ? 'NO_REPLY'
          : '公开回答'
    return {
      requestId: scenario === 'wrong request' ? 'different' : requestId,
      orcaSessionId: scenario === 'wrong session' ? 'other' : 'catalogue',
      status: 'done',
      turn: 'own',
      outcome: 'success',
      reply: `FEISHU_FINAL ${key}\r\n\r\n${body}`
    }
  }
  await deliver()
  expect(posted).toEqual(scenario === 'valid' ? ['公开回答'] : [])
})

it.each([
  'ordinary',
  'worker',
  'native',
  'missing',
  'conflict',
  'different bot',
  'different thread',
  'retry conflict'
])('keeps a group choice bound to the original thread across restart (%s)', async (scenario) => {
  const app = feishuConfig.parse({
    ...config,
    routes: [
      {
        ...config.routes[0],
        kind: 'group',
        continuationSession: 'orca_session_id:judge',
        autoTopics: { workspace: 'fixture', agent: 'codex' }
      }
    ]
  })
  const route = app.routes[0]!
  const original = inbox.receive(app, event)!
  const topic = {
    id: 'shelf',
    route: route.session,
    session: 'orca_session_id:catalogue_topic',
    title: 'Shelf',
    operator: event.sender_id,
    answered: true,
    aliases: [],
    updated: Date.now(),
    operationId: 'op'
  }
  inbox.state.threadBindings = [topic]
  askMatter(original, [topic])
  await deliverFeishuJob(app, inbox, original, client, async (_, anchor, threaded) => {
    expect([anchor, threaded]).toEqual(['om_shelves', true])
    return { data: { message_id: 'om_ask', thread_id: event.thread_id, parent_id: anchor } }
  })
  const choice = {
    ...event,
    message_id: 'om_choice',
    mentions: [],
    thread_id: undefined,
    root_id: undefined,
    content: '1'
  }
  const job = inbox.receive(app, choice)!
  const pending = Object.values(inbox.state.questions!)[0]!
  if (scenario === 'missing') {
    delete pending.origin
  }
  if (scenario === 'different bot') {
    pending.origin!.bot = 'ou_other'
  }
  if (scenario === 'different thread') {
    delete pending.origin!.message.thread_id
  }
  if (scenario === 'conflict') {
    inbox.state.threadBindings.push({
      ...topic,
      id: 'other',
      session: 'orca_session_id:other',
      aliases: ['omt_library']
    })
  }
  const text = scenario === 'native' ? 'Shelf 42' : `${'x'.repeat(8000)}end`
  if (scenario === 'native') {
    history.push(reply('om_direct', event.message_id, text))
  }
  history.push(reply('om_wrong', 'om_choice', text))
  workerWait = (requestId) => {
    const request = inbox.state.jobs[0]!.workerRequest!.reference
    return {
      status: 'done',
      turn: 'own',
      outcome: 'success',
      requestId,
      orcaSessionId: 'catalogue_topic',
      reply: scenario === 'worker' ? 'FEISHU_PENDING' : `FEISHU_FINAL ${request}\n${text}`,
      feishuReply:
        scenario === 'worker'
          ? { state: 'final', request, item: 'item', dispatches: ['d1'], text }
          : undefined
    }
  }
  const parts: string[] = []
  const send = () =>
    deliverFeishuJob(
      app,
      inbox,
      inbox.state.jobs[0]!,
      client,
      async (_, anchor, threaded, part, key) => {
        expect([anchor, threaded]).toEqual(['om_shelves', true])
        parts.push(part)
        expect(accepted.get(key) ?? part).toBe(part)
        accepted.set(key, part)
        if (parts.length === 2) {
          throw new Error('lost last receipt')
        }
        return {
          data: {
            message_id: `om_part_${parts.length}`,
            thread_id: event.thread_id,
            parent_id: anchor
          }
        }
      }
    )
  if (['missing', 'conflict', 'different bot', 'different thread'].includes(scenario)) {
    await send()
    expect(job.phase).toBe('held')
    expect(parts).toEqual([])
    expect(sends).toBe(0)
    return
  }
  if (scenario === 'native') {
    await send()
    expect(parts).toEqual([])
    expect(inbox.state.receipts.om_shelves?.nativeReply).toBe('om_direct')
  } else {
    await expect(send()).rejects.toThrow('lost last receipt')
    inbox = new FeishuInbox(dir)
    if (scenario === 'retry conflict') {
      const source = inbox.state.askSources![job.workerRequest!.reference]!
      source.origin.thread_id = 'omt_other'
      await send()
      expect(parts).toHaveLength(2)
      return
    }
    await send()
    expect(parts).toEqual(['x'.repeat(8000), 'end', 'end'])
    expect(accepted.size).toBe(2)
    if (scenario === 'worker') {
      expect(inbox.state.receipts.om_shelves?.workerFinal).toBe('om_part_3')
    }
  }
  expect(inbox.state.receipts.om_choice?.linked).toBe(false)
  expect(inbox.state.receipts.om_shelves?.requestId).toBe(job.requestId)
  expect(inbox.receive(app, choice)).toBeUndefined()
  expect(inbox.receive(app, event)).toBeUndefined()
  expect(inbox.state.jobs).toEqual([])
  expect(sends).toBe(1)
})

it.each(['FEISHU_PENDING', `Internal note\nFEISHU_FINAL ${'b'.repeat(64)}\nPrivate`])(
  'keeps control lines out of an ordinary reply (%s)',
  async (reply) => {
    inbox.receive(config, event)
    verdict = { status: 'done', turn: 'own', outcome: 'success', reply }
    await deliver()
    expect(posted).toEqual([])
  }
)

it('reconciles delayed direct progress with its own request across redelivery, restart and a shared turn', async () => {
  const a = inbox.receive(config, event)!
  const b = inbox.receive(config, { ...event, message_id: 'om_lamps' })!
  await deliver()
  await deliver('om_lamps')
  expect(posted).toEqual([])
  expect(inbox.receive(config, event)).toBeUndefined()
  const late = reply('om_progress', event.message_id, '已核对第一排，第二排待查。')
  history.push(
    late,
    reply('om_ack', 'om_lamps', '收到，我会先核对你提到的内容。'),
    {
      ...reply('om_human', 'om_lamps', '我来处理'),
      sender: { ...late.sender, sender_type: 'user' }
    },
    {
      ...reply('om_other_bot', 'om_lamps', '我来处理'),
      sender: { ...late.sender, open_bot_id: 'ou_other' }
    },
    { ...reply('om_deleted', 'om_lamps', '旧答复'), deleted: true },
    { ...reply('om_other_chat', 'om_lamps', '旧答复'), chat_id: 'oc_other' },
    { ...reply('om_other_thread', 'om_lamps', '旧答复'), thread_id: 'omt_other' }
  )
  vi.setSystemTime(Date.now() + 30_000)
  inbox = new FeishuInbox(dir)
  await deliver()
  expect(posted).toEqual([])
  vi.setSystemTime(Date.now() + 60_000)
  await deliver()
  loseReceipt = true
  await expect(deliver('om_lamps')).rejects.toThrow('connection lost')
  inbox = new FeishuInbox(dir)
  await deliver('om_lamps')
  expect(inbox.receipt(event.message_id, event.chat_id, a.session)).toMatchObject({
    requestId: a.requestId,
    nativeReply: 'om_progress'
  })
  expect(inbox.receipt('om_lamps', event.chat_id, b.session)?.nativeReply).toBeUndefined()
  expect(posted).toEqual(
    Array(2).fill('这条消息与其他消息一起处理，我没有可单独转发给这条消息的答复。')
  )
  expect(accepted.size).toBe(1)
  expect(sends).toBe(2)
  expect(waits).toBe(2)
  expect(inbox.receive(config, event)).toBeUndefined()
})

it('forwards a distinct final answer after progress and suppresses an identical directly delivered final', async () => {
  verdict = { status: 'done', turn: 'own', outcome: 'success', reply: '书架编号为 A12。' }
  inbox.receive(config, event)
  history.push(reply('om_progress', event.message_id, '正在核对编号。'))
  await deliver()
  inbox.receive(config, { ...event, message_id: 'om_second' })
  history.push(reply('om_direct', 'om_second', '书架编号为 A12。'))
  await deliver('om_second')
  expect(posted).toEqual(['书架编号为 A12。'])
  expect(inbox.state.receipts.om_second?.nativeReply).toBe('om_direct')
})

it.each([
  [
    { status: 'done', turn: 'own', outcome: 'failure' },
    '处理这条请求的回合失败了。请在 Orca 会话中查看详情。'
  ],
  [{ status: 'done', turn: 'shared', outcome: 'cancellation' }, '处理这条请求的回合已取消。'],
  [{ status: 'refused', reason: 'rejected_before_turn' }, 'Orca 未受理这条请求。']
] as const)('reports a terminal problem even after progress (%j)', async (end, text) => {
  verdict = end
  inbox.receive(config, event)
  history.push(reply('om_update', event.message_id, '正在核对编号。'))
  await deliver()
  expect(posted).toEqual([text])
})

it('waits through a temporary unread verdict and reports an empty successful turn only once', async () => {
  inbox.receive(config, event)
  verdict = { status: 'unproven', reason: 'unread' }
  await deliver()
  vi.setSystemTime(Date.now() + 90_000)
  verdict = { status: 'timed_out', stage: 'turn_running' }
  await deliver()
  verdict = { status: 'done', turn: 'own', outcome: 'success', reply: '  ' }
  await deliver()
  expect(posted).toEqual([])
  vi.setSystemTime(Date.now() + 90_000)
  await deliver()
  expect(posted).toEqual(['本次处理已结束，我没有收到可转发的答复。'])
})
