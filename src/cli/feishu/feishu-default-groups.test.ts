import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { expect, it, vi } from 'vitest'
import * as transport from './feishu-transport'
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
    content: '跟进《蓝鲸票务》的审核',
    ...props
  })
  const receive = (m: FeishuMessage) => receiveGroupEvent(config, inbox, m, tenant)
  const members: Record<string, string[]> = {
    oc_a: ['ou_owner', 'ou_engineer'],
    oc_b: ['ou_owner', 'ou_designer']
  }
  const sent: { id: string; text: string }[] = []
  const history = vi.spyOn(transport, 'larkRequest').mockResolvedValue({ data: { items: [] } })
  let launches = 0
  let classification = 'HAL NEW'
  const client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    let result
    if (method === 'feishu.classify') {
      result = { reply: classification, inputTokens: 120 }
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
        requestId: z.object({ requestId: z.string() }).parse(params).requestId,
        orcaSessionId: sent.at(-1)?.id.split(':')[1],
        status: 'done',
        turn: 'own',
        outcome: 'success',
        reply:
          classification === 'HAL NEW'
            ? '票面确定采用靛蓝色，另一个事项是《红狐票务》。'
            : '收到报讯'
      }
    } else {
      throw new Error(method)
    }
    return { ok: true, id: 'fixture', _meta: { runtimeId: 'fixture' }, result }
  })
  const delivered: { anchor: string; viewers: string[] }[] = []
  const deliver = async (m: FeishuMessage, expectedAnchor = m.message_id) => {
    const job = await receive(m)
    expect(job).toBeDefined()
    job!.mentionHistory = []
    await deliverFeishuJob(
      groupConfig(config, inbox, m.chat_id),
      inbox,
      job!,
      client,
      async (_profile, anchor) => {
        expect(anchor).toBe(expectedAnchor)
        const chat = m.chat_id
        delivered.push({ anchor, viewers: members[chat]! })
        return {
          data: {
            chat_id: chat,
            message_id: `${anchor}_reply_${delivered.length}`,
            parent_id: anchor
          }
        }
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
    const source = inbox.state.threadBindings![0]!
    source.updated -= 7 * 86400000
    inbox.state.threadBindings!.push({
      ...source,
      id: 'other-game',
      session: 'orca_session_id:other',
      aliases: [],
      title: '跟进《红狐票务》的审核',
      card: { ...source.card!, name: '红狐票务', aliases: ['红狐票务', '蓝鲸票务'] },
      exchanges: []
    })
    delete inbox.state.groupContext
    inbox.save()
    inbox = new FeishuInbox(dir)
    classification = 'USE 1'
    const report = '@HAL 蓝鲸票务过审了'
    await deliver(event('oc_b', 'om_query', { content: report }))
    expect(sent.map((s) => s.id)).toEqual(['orca_session_id:matter1', 'orca_session_id:matter2'])
    expect(sent[1]!.text).toContain('oc_a')
    expect(sent[1]!.text).toContain('om_source')
    expect(sent[1]!.text).toContain('靛蓝色')
    expect(delivered).toEqual([
      { anchor: 'om_source', viewers: ['ou_owner', 'ou_engineer'] },
      { anchor: 'om_query', viewers: ['ou_owner', 'ou_designer'] }
    ])
    expect(sent[1]!.text).toContain(JSON.stringify(report))
    // The same explicit report in its source room resumes the existing business session.
    classification = 'USE 1'
    await deliver(event('oc_a', 'om_local', { content: '@HAL 蓝鲸票务的审核有进展' }))
    expect(sent.at(-1)?.id).toBe('orca_session_id:matter1')

    // Both rooms now have a matter for this name. Preserve the original report across the choice.
    const ambiguous = event('oc_b', 'om_unclear', {
      content: `${report}，请依照发布流程核实后登记`
    })
    const local = inbox.state.threadBindings!.find((t) => t.session === 'orca_session_id:matter2')!
    local.card!.name = '蓝鲸票务'
    local.card!.aliases = ['蓝鲸票务']
    classification = 'ASK 1,2 | 你要继续本群还是共享群的事项？'
    await deliver(ambiguous)
    expect(sent).toHaveLength(3)
    const question = Object.values(inbox.state.questions!)[0]!
    expect(question.options).toHaveLength(2)
    await deliver(
      event('oc_b', 'om_out_of_range', { content: '3', mentions: [] }),
      ambiguous.message_id
    )
    expect(sent).toHaveLength(3)
    expect(Object.values(inbox.state.questions!)[0]?.options).toEqual(question.options)
    const number = question.options.indexOf(source.id) + 1
    expect(number).toBeGreaterThan(0)
    inbox = new FeishuInbox(dir)
    await deliver(
      event('oc_b', 'om_choice', { content: String(number), mentions: [] }),
      ambiguous.message_id
    )
    expect(sent.at(-1)?.id).toBe('orca_session_id:matter3')
    expect(sent.at(-1)?.text).toContain(JSON.stringify(ambiguous.content))
    expect(sent.at(-1)?.text).toContain('"message":"om_unclear"')
    expect(sent.at(-1)?.text).not.toContain(`"content":"${number}"`)
    const selected = inbox.state.threadBindings!.find(
      (t) => t.session === 'orca_session_id:matter3'
    )!
    expect(selected.title).toBe(ambiguous.content)
    expect(selected.exchanges?.at(-1)?.request).toBe(ambiguous.content)
    classification = 'IGNORE'
    const rewrite = event('oc_a', 'om_inline', {
      content: '@小铃 例行通知：请将以下文字改写成简讯：蓝鲸票务周二启用新的检票口。'
    })
    await deliver(rewrite)
    expect(sent.at(-1)).toMatchObject({
      id: 'orca_session_id:matter4',
      text: expect.stringContaining(JSON.stringify(rewrite.content))
    })
    const missingSource = event('oc_a', 'om_missing_source', {
      content: '@小铃 请把这段话整理成摘要：不超过五十字。'
    })
    classification = 'ASK | 请发要整理的原文。'
    await deliver(missingSource)
    expect(Object.values(inbox.state.questions!)[0]?.request).toBe(missingSource.content)
    classification = 'HAL RECALL'
    const shared = inbox.state.threadBindings!.find((t) => t.id === local.id)!
    shared.exchanges!.push({
      message: 'om_past',
      reply: 'om_past_reply',
      request: '何时提审',
      answer: '材料已经提审'
    })
    const fresh = event('oc_a', 'om_fresh_report', { content: '@小铃 星轨乐园已经提审' })
    await deliver(fresh)
    expect(sent.at(-1)).toMatchObject({
      id: 'orca_session_id:matter5',
      text: expect.stringContaining(JSON.stringify(fresh.content))
    })
    expect(sent.at(-1)?.text).not.toContain('Related HAL group history')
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
      (await receive(event('oc_b', 'om_member', { sender_id: 'ou_designer' })))?.memberMention
    ).toBe(true)
    expect(
      await receiveGroupEvent(
        { ...config, botOpenId: 'ou_other' },
        inbox,
        event('oc_c', 'om_wrong'),
        tenant
      )
    ).toBeUndefined()
  } finally {
    history.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps member mentions on a tool-free group-only path across restart and policy changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hal-members-'))
  const config = feishuConfig.parse({
    profile: 'fixture',
    botOpenId: 'ou_bot',
    defaultGroup: { templateChat: 'oc_group', tenantKey: 'tenant', shareContext: true },
    routes: [
      {
        kind: 'group',
        chat: 'oc_group',
        session: 'orca_session_id:owner',
        operators: ['ou_owner'],
        classifier: {
          agent: 'codex',
          model: 'model',
          connection: 'fixture',
          session: 'feishu-provider-00000000-0000-0000-0000-000000000001'
        },
        autoTopics: { workspace: 'workspace', agent: 'codex' }
      }
    ]
  })
  const event: FeishuMessage = {
    type: 'im.message.receive_v1',
    sender_type: 'user',
    sender_id: 'ou_new',
    chat_type: 'group',
    chat_id: 'oc_group',
    mentions: [{ id: 'ou_bot' }],
    message_type: 'text',
    message_id: 'om_member',
    content: '@HAL /alert list'
  }
  try {
    const inbox = new FeishuInbox(dir)
    const job = await receiveGroupEvent(config, inbox, event)
    expect(job?.memberMention).toBe(true)
    const client = new RuntimeClient(dir)
    const call = vi
      .spyOn(client, 'call')
      .mockRejectedValue(new Error('unexpected model or agent call'))
    const sent: string[] = []
    const reply = async (_profile: string, anchor: string, _threaded: boolean, text: string) => {
      sent.push(text)
      return { data: { message_id: `${anchor}_reply` } }
    }
    const resumed = new FeishuInbox(dir)
    await deliverFeishuJob(config, resumed, resumed.state.jobs[0]!, client, reply)
    expect(sent).toEqual(['群内成员可以在这里提问。执行管理命令需要已授权的操作者。'])
    expect(call).not.toHaveBeenCalled()
    expect(await receiveGroupEvent(config, resumed, event)).toBeUndefined()
    expect(resumed.followed({ ...event, reply_to: 'om_member_reply' }, config.routes[0]!)).toBe(
      false
    )
    const next = await receiveGroupEvent(config, resumed, { ...event, message_id: 'om_next' })
    config.routes[0]!.memberMentions = false
    await deliverFeishuJob(config, resumed, next!, client, reply)
    expect(sent).toHaveLength(1)
    expect(resumed.state.jobs).toEqual([])
    expect(
      await receiveGroupEvent(config, resumed, { ...event, message_id: 'om_after' })
    ).toBeUndefined()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
