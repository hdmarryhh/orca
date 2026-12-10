import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { deliverQueuedMention } from './feishu-queued-mention'
import { feishuConfig } from './feishu-routing'

it('recovers a queued mention after a lost reply receipt using the original key and topic', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-queued-mention-'))
  try {
    const config = feishuConfig.parse({
      profile: 'fixture',
      queuedMentionText: 'You are in the queue.',
      botOpenId: 'ou_bot',
      routes: [
        {
          kind: 'group',
          chat: 'oc_room',
          operators: ['ou_operator'],
          session: 'orca_session_id:route',
          autoTopics: { workspace: 'workspace', agent: 'codex' }
        }
      ]
    })
    const event = {
      type: 'im.message.receive_v1',
      message_type: 'text',
      content: 'Question',
      chat_id: 'oc_room',
      chat_type: 'group',
      sender_type: 'user',
      sender_id: 'ou_operator',
      message_id: 'om_first',
      thread_id: 'thread',
      mentions: [{ id: 'ou_bot' }]
    }
    let inbox = new FeishuInbox(directory)
    const first = inbox.receive(config, event)!
    first.topic = 'topic'
    first.phase = 'waiting'
    inbox.state.threadBindings = [
      {
        id: 'topic',
        route: first.session,
        session: 'orca_session_id:topic',
        operationId: 'launch',
        aliases: ['thread'],
        title: 'Question',
        updated: first.received
      }
    ]
    expect(
      inbox.receive(config, { ...event, message_id: 'om_other', thread_id: 'other' })?.queuedBehind
    ).toBeUndefined()
    const mention = { ...event, message_id: 'om_second' }
    const queued = inbox.receive(config, mention)!
    expect(queued.queuedBehind).toBe(first.requestId)
    const sent: string[][] = []
    const controller = new AbortController()
    await deliverQueuedMention(
      config,
      inbox,
      queued,
      controller.signal,
      async (_, id, threaded, body, key) => {
        sent.push([id, String(threaded), body, key])
        controller.abort()
        throw new Error('Receipt lost on shutdown')
      }
    )
    config.queuedMentionText = 'Updated after restart.'
    inbox = new FeishuInbox(directory)
    expect(inbox.receive(config, mention)).toBeUndefined()
    const pending = inbox.state.jobs.find((job) => job.message.message_id === 'om_second')!
    await deliverQueuedMention(
      config,
      inbox,
      pending,
      new AbortController().signal,
      async (_, id, threaded, body, key) => {
        sent.push([id, String(threaded), body, key])
        return { data: { message_id: 'om_notice' } }
      }
    )
    expect(sent[0]).toEqual([
      'om_second',
      'true',
      'You are in the queue.',
      expect.stringMatching(/^[a-f0-9]{40}$/)
    ])
    expect(sent[1]).toEqual(sent[0])
    const restored = new FeishuInbox(directory).state.jobs.find(
      (job) => job.requestId === pending.requestId
    )
    expect(restored?.phase).toBe('received')
    expect(restored?.queuedBehind).toBeUndefined()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
