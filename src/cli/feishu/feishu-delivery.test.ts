import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig, routeFeishuMessage } from './feishu-routing'
import { deliverFeishuJob } from './feishu-delivery'
import { feishuActionPlan } from './feishu-actions'
import { RuntimeClient } from '../runtime/client'

const config = feishuConfig.parse({
  profile: 'fixture',
  botOpenId: 'ou_bot',
  routes: [
    {
      chat: 'oc_room',
      operators: ['ou_operator'],
      session: 'orca_session_id:fixture',
      actions: { append: { operation: 'doc.append', bind: { doc: 'fixture_doc' } } }
    }
  ]
})
const event = {
  type: 'im.message.receive_v1',
  message_id: 'om_question',
  sender_id: 'ou_operator',
  sender_type: 'user',
  chat_id: 'oc_room',
  chat_type: 'group',
  message_type: 'text',
  mentions: [{ id: 'ou_bot' }],
  content: 'What changed?'
}
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-feishu-test-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('recovers a lost Feishu reply receipt without waking Orca twice or changing the anchor or delivery key', async () => {
  let inbox = new FeishuInbox(dir)
  inbox.receive(config, { ...event, sender_id: 'ou_stranger' })
  inbox.receive(config, { ...event, mentions: [{ id: 'ou_other' }] })
  inbox.receive(config, { ...event, sender_id: 'ou_bot', sender_type: 'app' })
  expect(inbox.state.jobs).toHaveLength(0)
  inbox.receive(config, event)
  inbox.receive(config, { ...event, event_id: 'another_delivery' })
  const calls: string[] = []
  const client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockImplementation(async (method) => {
    calls.push(method)
    return {
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result:
        method === 'agent.send'
          ? { status: 'accepted' }
          : { status: 'done', turn: 'own', outcome: 'success', reply: 'Fixed in the workspace.' }
    }
  })
  const attempts: unknown[][] = []
  const transport = async (...args: unknown[]) => {
    attempts.push(args)
    if (attempts.length === 1) {
      throw new Error('lost response')
    }
    return { data: { message_id: 'om_delivered' } }
  }
  await expect(
    deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client, transport)
  ).rejects.toThrow('lost response')
  inbox = new FeishuInbox(dir)
  expect(inbox.state.jobs).toHaveLength(1)
  await deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client, transport)
  inbox.receive(config, event)
  expect(inbox.state.jobs).toEqual([])
  expect(calls).toEqual(['agent.send', 'agent.wait'])
  expect(attempts[0]?.slice(0, 4)).toEqual([
    'fixture',
    'om_question',
    true,
    'Fixed in the workspace.'
  ])
  expect(attempts[1]).toEqual(attempts[0])
  inbox.receive(config, {
    ...event,
    message_id: 'om_follow_up',
    root_id: event.message_id,
    mentions: []
  })
  expect(inbox.state.jobs.map((job) => job.message.message_id)).toEqual(['om_follow_up'])
})

it('fences resource overrides, local file arguments and replay into a different audience', () => {
  const inbox = new FeishuInbox(dir)
  const admitted = routeFeishuMessage(config, event, inbox.followed)!
  const plan = (words: string) => feishuActionPlan(admitted.destination, admitted.message, words)
  expect(plan('/do append {"content":"notes"}')?.args).toEqual([
    'docs',
    '+update',
    '--doc',
    'fixture_doc',
    '--content',
    'notes',
    '--command',
    'append',
    '--doc-format',
    'markdown'
  ])
  expect(() => plan('/do append {"doc":"other","content":"notes"}')).toThrow()
  expect(() => plan('/do append {"content":"@file"}')).toThrow()
  expect(() =>
    plan(`/do append ${JSON.stringify({ content: '![Fixture](example.png)' })}`)
  ).toThrow('embedded resources')
  inbox.bind(config, 'local')
  const next = feishuConfig.parse({
    ...config,
    routes: [{ ...config.routes[0], chat: 'oc_elsewhere' }]
  })
  expect(() => new FeishuInbox(dir).bind(next, 'local')).toThrow('fresh Orca chat')
  expect(() => new FeishuInbox(dir).bind(config, 'other')).toThrow('different Orca host')
})

it('keeps invitations, transcript retries and the final minutes with their authorized owner', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const epoch = 1893456000000
  vi.setSystemTime(epoch)
  const { EventDispatcher, LoggerLevel } = await import('@larksuiteoapi/node-sdk')
  const { ingestMeetingInvite } = await import('./feishu-socket.js')
  const { pollFeishuMeeting } = await import('./feishu-meetings.js')
  const { routeFingerprint } = await import('./feishu-routing.js')
  const cfg = feishuConfig.parse({
    ...config,
    routes: [{ ...config.routes[0], kind: 'p2p', inviter: 'ou_operator', meetingName: 'Orca' }]
  })
  const inbox = new FeishuInbox(dir)
  const dispatcher = new EventDispatcher({ loggerLevel: LoggerLevel.error }).register({
    'vc.bot.meeting_invited_v1': (data) => ingestMeetingInvite(cfg, inbox, data)
  })
  const invite = (actor: string) =>
    dispatcher.invoke(
      {
        schema: '2.0',
        header: { event_id: 'fixture-invite', event_type: 'vc.bot.meeting_invited_v1' },
        event: {
          inviter: { id: actor },
          meeting: { meeting_no: '123456789' },
          call_id: 'fixture-call'
        }
      },
      { needCheck: false }
    )
  await invite('ou_stranger')
  expect(inbox.state.jobs).toEqual([])
  await invite('ou_operator')
  await invite('ou_operator')
  expect(inbox.state.jobs).toHaveLength(1)
  const job = inbox.state.jobs[0]!
  expect(job.callId).toBe('fixture-call')
  expect(job.inviter).toBe('ou_operator')
  const meeting = {
    id: '123456789012',
    session: job.session,
    origin: job.message,
    rows: [],
    policy: routeFingerprint(cfg.routes[0]!)
  }
  inbox.state.meetings.push(meeting)
  inbox.finish(job)
  const response = (ended: boolean) => async () => ({
    data: {
      meeting: { status: ended ? 'ended' : 'active' },
      events: [
        {
          event_time: epoch,
          payload: {
            transcript_received_items: [
              { sentence_id: '1', speaker: { id: 'ou_operator' }, text: 'Orca, what changed?' },
              { sentence_id: '2', speaker: { id: 'ou_stranger' }, text: 'Orca, say hello.' }
            ]
          }
        }
      ]
    }
  })
  await pollFeishuMeeting(cfg, inbox, meeting, response(false))
  await pollFeishuMeeting(cfg, inbox, meeting, response(false))
  await expect(
    pollFeishuMeeting(cfg, inbox, meeting, async () => {
      throw new Error('offline')
    })
  ).rejects.toThrow('offline')
  expect(inbox.state.jobs).toHaveLength(1)
  expect(inbox.state.jobs[0]?.liveUntil).toBeDefined()
  await pollFeishuMeeting(cfg, inbox, meeting, response(true))
  expect(inbox.state.jobs).toHaveLength(2)
  const closeout = inbox.state.jobs[1]!
  expect(closeout.session).toBe('orca_session_id:fixture')
  expect(closeout.prompt).toContain('Orca, what changed?')
  expect(meeting.rows).toHaveLength(2)
})
