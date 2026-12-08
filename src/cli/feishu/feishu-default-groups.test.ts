import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { groupConfig, receiveGroupEvent } from './feishu-default-groups'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig, type FeishuMessage } from './feishu-routing'

it('admits an owner mention once and recalls source history into a separate destination chat after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hal-groups-'))
  const config = feishuConfig.parse({
    profile: 'fixture',
    botOpenId: 'ou_bot',
    defaultGroup: { templateChat: 'oc_template', tenantKey: 'tenant', shareContext: true },
    routes: [
      {
        kind: 'group',
        chat: 'oc_template',
        session: 'orca_session_id:home',
        operators: ['ou_owner'],
        classifier: {
          agent: 'codex',
          model: 'model',
          connection: 'fixture',
          session: 'feishu-provider-00000000-0000-0000-0000-000000000001'
        },
        autoTopics: { workspace: 'workspace', agent: 'codex' }
      },
      {
        chat: 'oc_b',
        kind: 'group',
        thread: 'omt_pinned',
        session: 'orca_session_id:pinned',
        operators: ['ou_pinned']
      }
    ]
  })
  let inbox = new FeishuInbox(dir)
  const tenant = async (_profile: string, chat: string) =>
    chat === 'oc_external' ? 'other' : 'tenant'
  const event = (chat: string, id: string, props: Partial<FeishuMessage> = {}): FeishuMessage => ({
    type: 'im.message.receive_v1',
    chat_type: 'group',
    chat_id: chat,
    message_type: 'text',
    sender_type: 'user',
    sender_id: 'ou_owner',
    message_id: id,
    mentions: [{ id: 'ou_bot' }],
    content: '《蓝鲸票务》',
    ...props
  })
  const receive = (m: FeishuMessage) => receiveGroupEvent(config, inbox, m, tenant)
  const members: Record<string, string[]> = {
    oc_a: ['ou_owner', 'ou_engineer'],
    oc_b: ['ou_owner', 'ou_designer']
  }
  const sent: { id: string; text: string }[] = []
  let launches = 0
  let recall = false
  const client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    let result
    if (method === 'feishu.classify') {
      result = { reply: recall ? 'HAL RECALL' : 'HAL NEW', inputTokens: 120 }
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
      result = { outcome: { kind: 'structured', sessionId: `matter${++launches}` } }
    } else if (method === 'agent.send') {
      sent.push(z.object({ id: z.string(), text: z.string() }).parse(params))
      result = { status: 'accepted' }
    } else if (method === 'agent.wait') {
      result = {
        status: 'done',
        turn: 'own',
        outcome: 'success',
        reply: recall ? '靛蓝色' : '票面确定采用靛蓝色'
      }
    } else {
      throw new Error(method)
    }
    return { ok: true, id: 'fixture', _meta: { runtimeId: 'fixture' }, result }
  })
  const delivered: { anchor: string; viewers: string[] }[] = []
  const deliver = async (m: FeishuMessage) => {
    const job = await receive(m)
    expect(job).toBeDefined()
    await deliverFeishuJob(
      groupConfig(config, inbox, m.chat_id),
      inbox,
      job!,
      client,
      async (_profile, anchor) => {
        const destinations: Record<string, string> = { om_source: 'oc_a', om_query: 'oc_b' }
        const chat = destinations[anchor]
        if (!chat) {
          throw new Error('unexpected destination')
        }
        delivered.push({ anchor, viewers: members[chat]! })
        return { data: { chat_id: chat, message_id: `${anchor}_reply` } }
      }
    )
  }
  try {
    const denied: Partial<FeishuMessage>[] = [
      { mentions: [], content: '@HAL' },
      { sender_id: 'ou_designer' },
      { sender_type: 'bot' },
      { chat_type: 'p2p' },
      { mentions: [{ id: 'ou_someone' }] },
      { tenant_key: 'other' },
      { thread_id: 'omt_pinned' }
    ]
    for (const props of denied) {
      expect(await receive(event('oc_b', 'om_rejected', props))).toBeUndefined()
    }
    expect(await receive(event('oc_external', 'om_rejected'))).toBeUndefined()
    expect(inbox.state.defaultGroups).toBeUndefined()
    await deliver(event('oc_a', 'om_source'))
    inbox.state.threadBindings![0]!.updated -= 7 * 86400000
    delete inbox.state.groupContext
    inbox.save()
    inbox = new FeishuInbox(dir)
    recall = true
    await deliver(event('oc_b', 'om_query', { content: '之前的蓝鲸票务，票面决定是什么？' }))
    expect(sent.map((s) => s.id)).toEqual(['orca_session_id:matter1', 'orca_session_id:matter2'])
    expect(sent[1]!.text).toContain('oc_a')
    expect(sent[1]!.text).toContain('om_source')
    expect(sent[1]!.text).toContain('靛蓝色')
    expect(delivered).toEqual([
      { anchor: 'om_source', viewers: ['ou_owner', 'ou_engineer'] },
      { anchor: 'om_query', viewers: ['ou_owner', 'ou_designer'] }
    ])
    expect(await receive(event('oc_b', 'om_query'))).toBeUndefined()
    expect((await receive(event('oc_b', 'om_source')))?.message.chat_id).toBe('oc_b')
    expect((await receive(event('oc_b', 'om_next', { mentions: [] })))?.session).toMatch(
      /^feishu-group-/
    )
    expect(
      (await receive(event('oc_b', 'om_pin', { thread_id: 'omt_pinned', sender_id: 'ou_pinned' })))
        ?.session
    ).toBe('orca_session_id:pinned')
    expect(
      await receive(event('oc_b', 'om_stranger', { sender_id: 'ou_designer' }))
    ).toBeUndefined()
    expect(
      await receiveGroupEvent(
        { ...config, botOpenId: 'ou_other' },
        inbox,
        event('oc_c', 'om_wrong'),
        tenant
      )
    ).toBeUndefined()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
