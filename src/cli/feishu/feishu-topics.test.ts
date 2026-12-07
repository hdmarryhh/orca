import { runProcess } from '@orca/process-host'
import type * as ProcessHost from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { FeishuInbox } from './feishu-inbox'
import { deliverFeishuJob } from './feishu-delivery'
import { feishuConfig } from './feishu-routing'

vi.mock('@orca/process-host', async (original) => ({
  ...(await original<typeof ProcessHost>()),
  runProcess: vi.fn()
}))

it('isolates two roots, recovers a lost launch receipt and continues by quote, native thread or an unambiguous classified topic', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-topic-'))
  try {
    const config = feishuConfig.parse({
      profile: 'fixture',
      botOpenId: 'ou_bot',
      routes: [
        {
          kind: 'group',
          chat: 'oc_room',
          operators: ['ou_owner'],
          session: 'orca_session_id:main',
          autoTopics: { workspace: 'workspace', agent: 'codex' },
          continuationSession: 'orca_session_id:classifier'
        }
      ]
    })
    let inbox = new FeishuInbox(dir)
    const sessions = new Map<string, string>(),
      targets: string[] = [],
      threads: boolean[] = []
    let fail = true,
      classification = 'HAL NEW',
      classifierTurn = false
    const client = new RuntimeClient(dir)
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      const row = JSON.parse(JSON.stringify(params ?? {}))
      let result
      if (method === 'status.get') {
        result = {
          capabilities: [
            'agent.launch.v2',
            'agent.launch.replay-required.v1',
            'agent.launch.local-presentation.v1',
            'agent.launch.surface.v1'
          ]
        }
      } else if (method === 'agent.launchReplay') {
        expect(row).toMatchObject({
          surface: 'chat',
          presentation: 'background',
          agent: 'codex',
          target: { kind: 'existing', worktree: 'workspace' }
        })
        if (!sessions.has(row.operationId)) {
          sessions.set(row.operationId, `topic${sessions.size}`)
        }
        if (fail) {
          fail = false
          throw new Error('lost receipt')
        }
        result = { outcome: { kind: 'structured', sessionId: sessions.get(row.operationId) } }
      } else if (method === 'agent.send') {
        classifierTurn = row.id === 'orca_session_id:classifier'
        if (!classifierTurn) {
          targets.push(row.id)
        }
        result = { status: 'accepted' }
      } else {
        result = {
          status: 'done',
          turn: 'own',
          outcome: 'success',
          reply: classifierTurn ? classification : 'Reply'
        }
      }
      return { id: 'fixture', ok: true, _meta: { runtimeId: 'fixture' }, result }
    })
    function ingest(id: string, mentioned: boolean, props: Record<string, unknown> = {}) {
      inbox.receive(config, {
        type: 'im.message.receive_v1',
        chat_type: 'group',
        chat_id: 'oc_room',
        message_id: `om_${id}`,
        sender_type: 'user',
        sender_id: 'ou_owner',
        message_type: 'text',
        content: id,
        mentions: mentioned ? [{ id: 'ou_bot' }] : [],
        ...props
      })
    }
    vi.mocked(runProcess).mockImplementation(async (spec) => {
      const args = spec.args ?? []
      const raw = args.includes('api')
      const id = raw
        ? args
            .find((a) => a.startsWith('/open-apis/'))!
            .split('/')
            .at(-2)
        : args[args.indexOf('--message-id') + 1]
      if (raw) {
        const body = JSON.parse(String(spec.input))
        expect(body).toMatchObject({
          msg_type: 'text',
          content: '{"text":"Reply"}',
          reply_in_thread: true
        })
        expect(body.uuid).toMatch(/^[a-f0-9]{40}$/)
      }
      threads.push(raw)
      const receipt = {
        chat_id: 'oc_room',
        message_id: `${id}_reply`,
        ...(id === 'om_first' ? { thread_id: 'omt_first' } : {})
      }
      return {
        code: 0,
        signal: null,
        timedOut: false,
        stderr: '',
        stdout: JSON.stringify({ ok: true, data: raw ? { code: 0, data: receipt } : receipt })
      }
    })
    async function deliver() {
      await deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client)
    }
    ingest('first', false)
    await expect(deliver()).rejects.toThrow()
    inbox = new FeishuInbox(dir)
    await deliver()
    ingest('second', true)
    await deliver()
    ingest('quote', false, { reply_to: 'om_first_reply' })
    await deliver()
    ingest('native', false, { thread_id: 'omt_first' })
    await deliver()
    classification = `HAL ${inbox.state.threadBindings![1]!.id}`
    ingest('implicit', false)
    await deliver()
    classification = 'unrecognized'
    ingest('ambiguous', false)
    await deliver()
    ingest('peer', false, { mentions: [{ id: 'ou_peer' }] })
    expect(inbox.state.jobs).toEqual([])
    expect(sessions.size).toBe(2)
    expect(targets).toEqual([
      'orca_session_id:topic0',
      'orca_session_id:topic1',
      'orca_session_id:topic0',
      'orca_session_id:topic0',
      'orca_session_id:topic1'
    ])
    expect(threads).toEqual([false, true, true, true, false])

    classification = 'HAL CLARIFY'
    ingest('which', false)
    await deliver()
    inbox = new FeishuInbox(dir)
    ingest('which', false)
    expect(inbox.state.jobs).toEqual([])
    expect(inbox.state.receipts.om_which?.linked).toBe(false)
    expect(inbox.state.threadBindings).toHaveLength(2)
    ingest('name', false, { reply_to: 'om_which_reply' })
    expect(inbox.state.jobs[0]?.classification?.phase).toBe('new')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
