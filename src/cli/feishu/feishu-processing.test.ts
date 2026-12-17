import type * as ProcessHost from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { it, expect, vi } from 'vitest'
import { retryStatusCleanup } from './feishu-processing'
import { RuntimeClient } from '../runtime/client'
import { FeishuInbox } from './feishu-inbox'
import { deliverFeishuJob } from './feishu-delivery'
import { feishuConfig } from './feishu-routing'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: vi.fn()
}))
it.each(['success', 'cancellation', 'failure', 'cleanup denied'])(
  'settles the temporary reaction and a single long-running notice across restart (%s)',
  async (outcome) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-processing-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
      const config = feishuConfig.parse({
        profile: 'fixture',
        botOpenId: 'ou_bot',
        routes: [
          {
            session: 'orca_session_id:fixture',
            chat: 'oc_room',
            operators: ['ou_owner'],
            processingStatus: true
          }
        ]
      })
      let inbox = new FeishuInbox(dir)
      inbox.receive(config, {
        type: 'im.message.receive_v1',
        message_type: 'text',
        chat_type: 'p2p',
        chat_id: 'oc_room',
        message_id: 'om_question',
        sender_id: 'ou_owner',
        sender_type: 'user',
        content: 'Help'
      })
      const effects: string[] = []
      const run = vi.mocked(runProcess).mockReset()
      run.mockImplementation(async (spec) => {
        const args = spec.args ?? []
        let data = {}
        if (args.includes('create')) {
          effects.push(JSON.parse(args[args.indexOf('--data') + 1]!).reaction_type.emoji_type)
          data = { reaction_id: 'ownReaction' }
        }
        if (args.includes('+messages-reply')) {
          effects.push('notice')
          data = { message_id: 'om_notice', chat_id: 'oc_room' }
        }
        if (args.includes('delete')) {
          effects.push(
            args.includes('reactions')
              ? args[args.indexOf('--reaction-id') + 1]!
              : args[args.indexOf('--message-id') + 1]!
          )
          if (outcome === 'cleanup denied' && args.includes('reactions')) {
            throw new Error('denied')
          }
        }
        return {
          code: 0,
          signal: null,
          timedOut: false,
          stdout: JSON.stringify({ ok: true, data }),
          stderr: ''
        }
      })
      let done = false
      const client = new RuntimeClient(dir)
      vi.spyOn(client, 'call').mockImplementation(async (method) => ({
        id: 'fixture',
        ok: true,
        _meta: { runtimeId: 'fixture' },
        result:
          method === 'agent.send'
            ? { status: 'accepted' }
            : done
              ? {
                  status: 'done',
                  turn: 'own',
                  outcome: outcome === 'cleanup denied' ? 'failure' : outcome,
                  reply: 'Complete'
                }
              : { status: 'timed_out' }
      }))
      const deliver = async () =>
        deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client, async () => {
          effects.push('answer')
          return { data: { message_id: 'om_final' } }
        })
      await deliver()
      vi.setSystemTime(new Date('2030-01-01T00:03:01Z'))
      await deliver()
      inbox = new FeishuInbox(dir)
      await deliver()
      done = true
      await deliver()
      expect(effects).toEqual([
        'Typing',
        'notice',
        'om_notice',
        'ownReaction',
        ...(outcome === 'failure' ? ['CrossMark'] : []),
        'answer'
      ])
      expect(inbox.state.jobs).toEqual([])
      if (outcome === 'cleanup denied') {
        inbox = new FeishuInbox(dir)
        expect(inbox.state.statusCleanup?.[0]?.status.reaction).toBe('ownReaction')
        run.mockResolvedValue({
          code: 0,
          signal: null,
          timedOut: false,
          stdout: '{"ok":true,"data":{}}',
          stderr: ''
        })
        await retryStatusCleanup(config, inbox)
        expect(inbox.state.statusCleanup).toEqual([])
      }
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
