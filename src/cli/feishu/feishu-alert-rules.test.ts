import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig } from './feishu-routing'
import { queueAlertReminders, currentAlertStage } from './feishu-alert-rules'
import { feishuAlertCommand } from './feishu-alerts'

it('groups admitted cards, preserves escalation across restart, and cancels pending reminders on acknowledgement, mute or recovery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-alert-'))
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    let inbox = new FeishuInbox(dir)
    const config = feishuConfig.parse({
      botOpenId: 'ou_bot',
      profile: 'fixture',
      routes: [
        {
          session: 'orca_session_id:main',
          kind: 'group',
          chat: 'oc_room',
          operators: ['ou_owner'],
          alertSenders: ['ou_monitor'],
          alertRules: [
            {
              name: 'Queue',
              match: 'queue',
              recovery: ['cleared'],
              burst: { count: 2, minutes: 10 },
              countField: { name: 'count', threshold: 8 },
              acknowledge: ['handling'],
              mute: { phrases: ['maintenance'], minutes: 30 },
              staleMinutes: 90,
              stages: [
                { afterMinutes: 5, text: 'Check queue', mentions: ['ou_owner'] },
                { afterMinutes: 10, text: 'Escalate queue', mentions: [] }
              ]
            }
          ]
        }
      ]
    })
    const route = config.routes[0]!
    const start = Date.parse('2030-01-01T00:00:00Z')
    vi.setSystemTime(start)
    function card(id: string, content: string, sender = 'ou_monitor') {
      inbox.receive(config, {
        type: 'im.message.receive_v1',
        message_type: 'interactive',
        chat_type: 'group',
        chat_id: route.chat,
        sender_type: 'bot',
        sender_id: sender,
        message_id: `om_${id}`,
        content
      })
    }
    card('foreign', 'queue', 'ou_foreign')
    card('a', 'queue')
    card('a', 'queue')
    expect(inbox.state.incidents?.[0]?.urgent).toBe(false)
    card('b', 'queue')
    expect(inbox.state.incidents?.[0]?.urgent).toBe(true)
    vi.setSystemTime(start + 5 * 60000)
    queueAlertReminders(config, inbox, Date.now())
    inbox = new FeishuInbox(dir)
    queueAlertReminders(config, inbox, Date.now())
    const reminders = inbox.state.jobs.filter((j) => j.alertStage)
    expect(reminders.map((j) => [j.replies, j.mentions, j.message.message_id])).toEqual([
      [['High priority · Check queue'], ['ou_owner'], 'om_a']
    ])
    expect(currentAlertStage(inbox, reminders[0]!, route, Date.now())?.stage).toBe(0)
    feishuAlertCommand(inbox, route.session, '/alert ack om_b')
    expect(currentAlertStage(inbox, reminders[0]!, route, Date.now())).toBeUndefined()
    card('c', 'queue count=10')
    expect(inbox.state.incidents?.at(-1)?.urgent).toBe(true)
    card('d', 'queue cleared')
    expect(inbox.state.incidents?.at(-1)?.closed).toBe(true)
    card('e', 'queue')
    inbox.receive(config, {
      type: 'im.message.receive_v1',
      message_type: 'text',
      chat_type: 'group',
      chat_id: route.chat,
      sender_type: 'user',
      sender_id: 'ou_owner',
      message_id: 'om_mute',
      reply_to: 'om_e',
      content: 'maintenance'
    })
    card('f', 'queue')
    expect(inbox.state.incidents).toHaveLength(3)
    expect(inbox.state.alertMutes).toMatchObject([{ phrase: 'queue', session: route.session }])
  } finally {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  }
})
