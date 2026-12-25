import { receiveGroupEvent } from './feishu-default-groups'
import { runProcess } from '@orca/process-host'
import type * as ProcessHost from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { RuntimeClient } from '../runtime/client'
import { FeishuInbox } from './feishu-inbox'
import { deliverFeishuJob } from './feishu-delivery'
import { feishuConfig } from './feishu-routing'
import { busyMatters, coldMatter } from './feishu-matter-recall'

it('only revives the original cold topic after delivery, including a quiet reply', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-topic-'))
  try {
    const now = Date.UTC(2026, 0, 15)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    const config = feishuConfig.parse({
      profile: 'fixture',
      botOpenId: 'ou_bot',
      routes: [
        {
          kind: 'group',
          chat: 'oc_room',
          operators: ['ou_owner'],
          session: 'orca_session_id:route',
          autoTopics: { workspace: 'folder', agent: 'codex' }
        }
      ]
    })
    const route = config.routes[0]!
    const inbox = new FeishuInbox(directory)
    inbox.state.threadBindings = [
      {
        id: 'old',
        route: route.session,
        session: 'orca_session_id:original',
        aliases: ['om_first'],
        operator: 'ou_owner',
        operationId: 'op',
        title: 'Original',
        chatName: null,
        updated: 1,
        answered: true
      }
    ]
    const client = new RuntimeClient(directory)
    const ingest = (id: string) =>
      inbox.receive(config, {
        type: 'im.message.receive_v1',
        chat_type: 'group',
        chat_id: route.chat,
        message_id: id,
        sender_type: 'user',
        sender_id: 'ou_owner',
        message_type: 'text',
        content: 'Follow up',
        reply_to: 'om_first',
        mentions: [{ id: config.botOpenId }]
      })!
    const cold = () => {
      const saved = new FeishuInbox(directory)
      return coldMatter(saved.state.threadBindings![0]!, now, busyMatters(saved, route))
    }
    let refused = true
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      if (method === 'agent.send') {
        expect(params).toMatchObject({ id: 'orca_session_id:original' })
      }
      return {
        id: 'fixture',
        ok: true,
        _meta: { runtimeId: 'fixture' },
        result:
          method === 'agent.send'
            ? { status: refused ? 'refused' : 'accepted' }
            : { status: 'done', outcome: 'success', turn: 'own', reply: 'NO_REPLY' }
      }
    })
    const reply = async () => ({ data: { message_id: 'om_notice' } })
    await deliverFeishuJob(config, inbox, ingest('om_refused'), client, reply)
    expect(cold()).toBe(true)
    refused = false
    await deliverFeishuJob(config, inbox, ingest('om_continue'), client, reply)
    expect(cold()).toBe(false)
    expect(new FeishuInbox(directory).state.threadBindings).toMatchObject([
      {
        session: 'orca_session_id:original',
        chatName: null,
        title: 'Original',
        aliases: expect.arrayContaining(['om_first', 'om_continue'])
      }
    ])
  } finally {
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  }
})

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
    let deletedSession: string | undefined
    let paused = false
    let fail = true,
      classification = 'HAL NEW',
      classifierTurn = false
    const client = new RuntimeClient(dir)
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      const row = JSON.parse(JSON.stringify(params ?? {}))
      let result
      if (method === 'feishu.classify') {
        result =
          paused && row.legacySession
            ? { rebindRequired: true }
            : { reply: classification, inputTokens: 250 }
      } else if (method === 'status.get') {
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
        if (row.id === deletedSession) {
          throw new RuntimeClientError('agent_unknown', 'Deleted fixture session')
        }
        classifierTurn = row.id === 'orca_session_id:classifier'
        if (!classifierTurn) {
          targets.push(row.id)
        }
        result = { status: 'accepted' }
      } else {
        result = {
          requestId: row.requestId,
          orcaSessionId: targets.at(-1)?.split(':')[1],
          status: 'done',
          turn: 'own',
          outcome: 'success',
          reply: classifierTurn ? classification : 'Reply'
        }
      }
      return { id: 'fixture', ok: true, _meta: { runtimeId: 'fixture' }, result }
    })
    function ingest(id: string, mentioned: boolean, props: Record<string, unknown> = {}) {
      return inbox.receive(config, {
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
      if (args.includes('GET')) {
        const items = args.includes('/open-apis/im/v1/messages/om_native')
          ? [
              {
                message_id: 'om_native',
                chat_id: 'oc_room',
                thread_id: 'omt_first',
                create_time: Date.UTC(2026, 0, 1),
                sender: { id: 'ou_owner', sender_type: 'user' },
                msg_type: 'text',
                body: { content: '{"text":"native"}' }
              }
            ]
          : []
        return {
          code: 0,
          signal: null,
          timedOut: false,
          stderr: '',
          stdout: JSON.stringify({ ok: true, data: { items } })
        }
      }
      if (args.includes('+messages-mget')) {
        return {
          code: 0,
          signal: null,
          timedOut: false,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              messages: [
                {
                  message_id: 'om_first_reply',
                  chat_id: 'oc_room',
                  sender: { open_bot_id: 'ou_bot' }
                }
              ]
            }
          })
        }
      }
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
        parent_id: id,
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
    classification = 'CONTINUE'
    await deliver()
    const [poster, menu] = inbox.state.threadBindings!
    poster!.id = '11111111-2222-4333-8444-555555555555'
    menu!.id = '11111111-2222-4333-8444-666666666666'
    menu!.updated = poster!.updated - 1
    const implicit = ingest('implicit', false)!
    const snapshot = JSON.parse(implicit.classification!.prompt.split('\n').at(-1)!)
    expect(snapshot.topics).toEqual([
      { option: 'T1', text: 'first · quote · native' },
      { option: 'T2', text: 'second' }
    ])
    menu!.updated = poster!.updated + 1
    inbox.save()
    inbox = new FeishuInbox(dir)
    expect(ingest('implicit', false)).toBeUndefined()
    classification = 'HAL USE 2'
    await deliver()
    expect(inbox.state.jobs).toEqual([])
    for (const answer of ['IGNORE', 'HAL T9', 'HAL T02', 'HAL 11111111', `HAL ${menu!.id}`]) {
      classification = answer
      const id = `unknown_${answer.replace(' ', '_')}`
      ingest(id, false)
      await deliver()
      expect(inbox.state.receipts[`om_${id}`]?.linked).toBe(false)
    }
    // A queued pre-upgrade prompt still expects the complete candidate ID.
    const legacy = ingest('legacy', false)!
    delete legacy.boundedDecision
    delete legacy.topicOptions
    legacy.candidates = [poster!.id, menu!.id]
    legacy.classification!.phase = 'waiting'
    inbox.save()
    inbox = new FeishuInbox(dir)
    classifierTurn = true
    classification = `HAL ${poster!.id}`
    await deliver()
    ingest('peer', false, { mentions: [{ id: 'ou_peer' }] })
    expect(inbox.state.jobs).toEqual([])
    expect(sessions.size).toBe(2)
    expect(targets).toEqual([
      'orca_session_id:topic0',
      'orca_session_id:topic1',
      'orca_session_id:topic0',
      'orca_session_id:topic0',
      'orca_session_id:topic1',
      'orca_session_id:topic0'
    ])
    expect(threads).toEqual([false, true, true, true, false, false])

    classification = 'HAL CLARIFY'
    ingest('which', false)
    await deliver()
    inbox = new FeishuInbox(dir)
    ingest('which', false)
    expect(inbox.state.jobs).toEqual([])
    expect(inbox.state.receipts.om_which?.linked).toBe(false)
    expect(inbox.state.threadBindings).toHaveLength(2)
    classification = 'HAL T9'
    ingest('unknown-mention', true)
    await deliver()
    expect(inbox.state.receipts['om_unknown-mention']?.linked).toBe(false)
    expect(inbox.state.threadBindings).toHaveLength(2)
    ingest('name', false, { reply_to: 'om_which_reply' })
    expect(inbox.state.jobs[0]?.classification?.phase).toBe('new')
    paused = true
    await deliver()
    expect(inbox.state.receipts.om_name?.linked).toBe(false)
    const count = targets.length
    const old = inbox.state.threadBindings!.find((t) => t.session === 'orca_session_id:topic0')!
    delete old.botReplies
    delete inbox.state.receipts.om_first_reply
    inbox.save()
    await receiveGroupEvent(config, inbox, {
      type: 'im.message.receive_v1',
      chat_type: 'group',
      chat_id: 'oc_room',
      message_id: 'om_still-quoted',
      sender_type: 'user',
      sender_id: 'ou_owner',
      message_type: 'text',
      content: 'still-quoted',
      reply_to: 'om_first_reply'
    })
    await deliver()
    expect(targets.slice(count)).toEqual(['orca_session_id:topic0'])
    expect(old.botReplies).toContain('om_first_reply')
    config.routes[0]!.classifier = {
      agent: 'codex',
      model: 'fixture',
      connection: 'fixture-account',
      session: 'feishu-provider-00000000-0000-4000-8000-000000000001'
    }
    classification = 'HAL USE 1'
    ingest('after-rebinding', false)
    await deliver()
    expect(targets.at(-1)).toBe('orca_session_id:topic0')
    expect(inbox.state.threadBindings).toHaveLength(2)
    deletedSession = 'orca_session_id:topic0'
    ingest('deleted', false, { reply_to: 'om_first_reply' })
    await deliver()
    expect(Object.values(inbox.state.questions ?? {})[0]?.missingSession).toBe(deletedSession)
    expect(sessions.size).toBe(2)
    inbox = new FeishuInbox(dir)
    ingest('consent', false, {
      content: '确认新开',
      reply_to: 'om_deleted_reply',
      thread_id: 'omt_first'
    })
    await deliver()
    expect(sessions.size).toBe(3)
    expect(targets.at(-1)).toBe('orca_session_id:topic2')
    expect(
      inbox.state.threadBindings?.find((t) => t.aliases.includes('om_first_reply'))?.session
    ).toBe('orca_session_id:topic2')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
