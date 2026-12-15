import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { pollFeishuMeeting, type FeishuMeeting } from './feishu-meetings'
import { feishuConfig, routeFingerprint } from './feishu-routing'
import { deliverFeishuJob } from './feishu-delivery'
import { RuntimeClient } from '../runtime/client'
import type { larkRequest } from './feishu-transport'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-meeting-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const config = feishuConfig.parse({
  profile: 'fixture',
  botOpenId: 'ou_bot',
  routes: [
    {
      kind: 'p2p',
      chat: 'oc_fixture',
      session: 'orca_session_id:fixture',
      meetingName: 'Orca',
      operators: ['ou_owner'],
      recordedTranscript: true
    }
  ]
})
function origin(inbox: FeishuInbox): FeishuMeeting {
  const route = config.routes[0]!
  const meeting: FeishuMeeting = {
    id: '12345678901',
    session: route.session,
    rows: [],
    policy: routeFingerprint(route),
    origin: {
      type: 'im.message.receive_v1',
      message_type: 'text',
      message_id: 'om_meeting',
      chat_id: route.chat,
      chat_type: 'p2p',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '/meeting join 123456789'
    }
  }
  inbox.state.meetings.push(meeting)
  return meeting
}
it('retains early and corrected statements across pages, restarts a timed-out chunk and publishes only the final minutes', async () => {
  let inbox = new FeishuInbox(dir)
  let meeting = origin(inbox)
  const page = (n: number) => ({
    data: {
      meeting: { status: 'ended' },
      has_more: n === 0,
      page_token: n === 0 ? 'next' : undefined,
      events: [
        {
          event_time: 100,
          payload: {
            transcript_received_items: [
              ...Array.from({ length: 320 }, (_, i) => ({
                sentence_id: n * 320 + i,
                speaker: { id: 'ou_owner' },
                text: `Decision #${n * 320 + i} ${'detail '.repeat(9)}`
              })),
              ...(n === 1
                ? [{ sentence_id: 1, speaker: { id: 'ou_owner' }, text: 'Corrected decision #1' }]
                : [])
            ]
          }
        }
      ]
    }
  })
  await pollFeishuMeeting(config, inbox, meeting, async () => page(0))
  expect(inbox.state.jobs).toHaveLength(0)
  inbox = new FeishuInbox(dir)
  meeting = inbox.state.meetings[0]!
  await pollFeishuMeeting(config, inbox, meeting, async (_p, argv) => {
    expect(argv.slice(-2)).toEqual(['--page-token', 'next'])
    return page(1)
  })
  expect(meeting.rows).toHaveLength(640)
  const client = new RuntimeClient(dir)
  const turns = new Map<string, string>()
  let timeout = true
  const waits: string[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params, opts) => {
    const row = JSON.parse(JSON.stringify(params))
    let result
    if (method === 'agent.send') {
      const id = opts?.orchestrationRequestId
      if (!id) {
        throw new Error('Missing request ID')
      }
      expect(turns.has(id)).toBe(false)
      turns.set(id, row.text)
      result = { status: 'accepted' }
    } else {
      waits.push(row.requestId)
      const isPage = turns.get(row.requestId)?.startsWith('Extract or consolidate')
      result = timeout
        ? { status: 'timed_out' }
        : {
            status: 'done',
            turn: 'own',
            outcome: 'success',
            reply: isPage ? `Page notes ${waits.length}` : 'Final minutes.'
          }
      timeout = false
    }
    return { id: 'fixture', ok: true, _meta: { runtimeId: 'fixture' }, result }
  })
  const sent: string[] = []
  for (let attempt = 0; attempt < 20 && inbox.state.jobs.length; attempt++) {
    inbox = new FeishuInbox(dir)
    await deliverFeishuJob(
      config,
      inbox,
      inbox.state.jobs[0]!,
      client,
      async (_p, _a, _t, text) => {
        sent.push(text)
        return { data: { message_id: 'om_sent' } }
      }
    )
  }
  expect(inbox.state.jobs).toHaveLength(0)
  expect(waits[0]).toBe(waits[1])
  const evidence = [...turns.values()].join('')
  for (const i of [0, 250, 501, 639]) {
    expect(evidence).toContain(`Decision #${i} `)
  }
  expect(evidence).toContain('Corrected decision #1')
  expect(evidence).not.toContain('Decision #1 ')
  const finalPrompt = [...turns.values()].at(-1)!
  for (let n = 2; n < waits.length; n++) {
    expect(finalPrompt).toContain(`Page notes ${n}`)
  }
  expect(sent).toEqual(['Final minutes.'])
})
it.each(['available', 'wrong meeting', 'unavailable'])(
  'recovers only the originating recording or reports the evidence gap (%s)',
  async (mode) => {
    const inbox = new FeishuInbox(dir),
      meeting = origin(inbox)
    const request: typeof larkRequest = async (_profile, argv, _input, identity, cwd) => {
      if (argv[1] === '+meeting-events') {
        return { data: { events: [], meeting: { status: 'ended' } } }
      }
      if (argv[1] === '+detail' && argv[0] === 'vc') {
        return {
          data: {
            meetings: [
              {
                meeting_id: mode === 'wrong meeting' ? '999' : meeting.id,
                minute_token: 'testminute'
              }
            ]
          }
        }
      }
      expect(identity).toBe('bot')
      expect(argv).toEqual(['minutes', '+detail', '--minute-tokens', 'testminute', '--transcript'])
      if (mode === 'unavailable') {
        throw new Error('access denied')
      }
      const target = join(cwd!, 'minutes', 'testminute')
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'transcript.txt'), 'Recovered dialogue')
      return {
        data: {
          minutes: [
            {
              minute_token: 'testminute',
              artifacts: { transcript_file: 'minutes/testminute/transcript.txt' }
            }
          ]
        }
      }
    }
    await pollFeishuMeeting(config, inbox, meeting, request)
    const job = inbox.state.jobs[0]!
    if (mode === 'available') {
      expect(job.prompt).toContain('Recovered dialogue')
    } else {
      expect(job.replies).toEqual([
        'No transcript or meeting chat was captured. There is no source for meeting minutes.'
      ])
    }
  }
)

it('waits for a pending recording across restart, then settles once using captured chat when it expires', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const now = Date.parse('2030-01-01T00:00:00Z')
    vi.setSystemTime(now)
    let inbox = new FeishuInbox(dir),
      meeting = origin(inbox)
    const calls: string[] = []
    const request: typeof larkRequest = async (_profile, args) => {
      calls.push(args[1]!)
      if (args[0] === 'vc' && args[1] === '+detail') {
        return { data: { meetings: [{ meeting_id: meeting.id }] } }
      }
      return {
        data: {
          meeting: { status: 'ended' },
          events: [
            {
              event_id: 'evt',
              event_time: now,
              payload: {
                chat_received_items: [
                  {
                    message_id: 'om_note',
                    operator: { id: 'ou_owner' },
                    content: 'Chat-only evidence'
                  }
                ]
              }
            }
          ]
        }
      }
    }
    await pollFeishuMeeting(config, inbox, meeting, request)
    expect(inbox.state.jobs).toEqual([])
    inbox = new FeishuInbox(dir)
    meeting = inbox.state.meetings[0]!
    vi.setSystemTime(now + 30000)
    await pollFeishuMeeting(config, inbox, meeting, request)
    vi.setSystemTime(now + 16 * 60000)
    await pollFeishuMeeting(config, inbox, meeting, request)
    await pollFeishuMeeting(config, inbox, meeting, request)
    expect(calls).toEqual(['+meeting-events', '+detail', '+detail'])
    expect(inbox.state.jobs).toHaveLength(1)
    expect(inbox.state.jobs[0]?.prompt).toContain('Chat-only evidence')
    expect(inbox.state.jobs[0]?.prompt).toContain('spoken transcript was unavailable')
  } finally {
    vi.useRealTimers()
  }
})
