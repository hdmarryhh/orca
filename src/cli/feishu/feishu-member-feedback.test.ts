import { AgentSendParams } from '../../shared/rpc-contract/agent-conversation-params'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { receiveGroupEvent } from './feishu-default-groups'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig, type FeishuMessage } from './feishu-routing'
import * as transport from './feishu-transport'

it('delivers a member report only for a verified HAL request in its original bound session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-feedback-'))
  const config = feishuConfig.parse({
    botOpenId: 'ou_hal',
    profile: 'fixture',
    defaultGroup: { templateChat: 'oc_club', tenantKey: 'club' },
    routes: [
      {
        kind: 'group',
        chat: 'oc_club',
        operators: ['ou_host'],
        session: 'orca_session_id:club',
        autoTopics: { workspace: 'fixture', agent: 'codex' },
        classifier: {
          agent: 'codex',
          model: 'fixture',
          connection: 'fixture',
          session: 'feishu-provider-00000000-0000-0000-0000-000000000001'
        }
      }
    ]
  })
  const event: FeishuMessage = {
    type: 'im.message.receive_v1',
    chat_id: 'oc_club',
    chat_type: 'group',
    message_type: 'text',
    sender_type: 'user',
    sender_id: 'ou_reader',
    message_id: 'om_report',
    thread_id: 'omt_book',
    content: '看过了。'
  }
  const at = Date.UTC(2025, 0, 2)
  const row = {
    chat_id: event.chat_id,
    thread_id: event.thread_id,
    root_id: '',
    parent_id: '',
    message_id: event.message_id,
    msg_type: 'text',
    create_time: at,
    sender: { sender_type: 'user', id: event.sender_id },
    body: { content: JSON.stringify({ text: event.content }) }
  }
  const request = {
    ...row,
    message_id: 'om_question',
    root_id: 'om_opening',
    parent_id: 'om_opening',
    create_time: at - 60000,
    sender: { sender_type: 'app', id: config.botOpenId },
    body: { content: JSON.stringify({ text: '请负责印样的同事看完样稿后告诉我。' }) }
  }
  const root = {
    ...row,
    message_id: 'om_opening',
    create_time: at - 120000,
    sender: { sender_type: 'user', id: 'ou_host' },
    body: { content: JSON.stringify({ text: '请帮我问问纸样。' }) }
  }
  const client = new RuntimeClient(dir)
  const sent: { id: string; text: string }[] = []
  let source = request
  let verdict = 'R1'
  let duringClassification = () => {}
  vi.spyOn(transport, 'larkRequest').mockImplementation(async (_, args) => {
    if (args[1] !== 'GET') {
      throw new Error('Unexpected write')
    }
    const items = args[2]?.endsWith('/messages')
      ? [source]
      : [row, root].filter((item) => args[2]?.endsWith(`/${item.message_id}`))
    return { data: { items } }
  })
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (method === 'agent.send') {
      sent.push(AgentSendParams.parse(params))
    } else if (method === 'feishu.classify') {
      duringClassification()
    } else {
      throw new Error('Unexpected RPC')
    }
    return {
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result:
        method === 'agent.send' ? { status: 'accepted' } : { reply: verdict, inputTokens: 160 }
    }
  })
  try {
    let inbox = new FeishuInbox(dir)
    const topic = {
      id: 'book',
      route: 'orca_session_id:club',
      chat: 'oc_club',
      operator: 'ou_host',
      session: 'orca_session_id:book',
      answered: true,
      aliases: ['omt_book'],
      title: '样稿',
      updated: at,
      operationId: 'fixture'
    }
    inbox.state.threadBindings = [topic]
    for (const extra of [
      { chat_id: 'oc_other' },
      { tenant_key: 'another' },
      { thread_id: 'omt_other' },
      { mentions: [{ id: 'ou_host' }] },
      { content: '/choose e1.1 1' },
      { content: '/do change' }
    ]) {
      expect(await receiveGroupEvent(config, inbox, { ...event, ...extra })).toBeUndefined()
    }
    expect(inbox.receive(config, event, 'history')).toBeUndefined()
    const admitted = await receiveGroupEvent(config, inbox, event)
    expect(admitted).toBeDefined()
    inbox = new FeishuInbox(dir)
    await deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client)
    expect(sent.map((s) => s.id)).toEqual(['orca_session_id:book'])
    expect(JSON.parse(sent[0]!.text.split('\n').at(-1)!)).toEqual({
      sender: 'ou_reader',
      kind: 'unverified_member_report',
      chat: 'oc_club',
      thread: 'omt_book',
      message: 'om_report',
      inResponseTo: 'om_question',
      report: '看过了。'
    })
    expect(inbox.state.askSources).toBeUndefined()
    expect(inbox.state.threadBindings).toEqual([topic])
    inbox = new FeishuInbox(dir)
    expect(await receiveGroupEvent(config, inbox, event)).toBeUndefined()
    expect(inbox.receipt(event.message_id, event.chat_id, admitted!.session)?.linked).toBe(true)
    expect(inbox.receipt(event.message_id, event.chat_id, topic.route)).toBeUndefined()
    // A directly posted HAL invitation can leave only the original group message in the binding.
    inbox.state.threadBindings = [{ ...topic, aliases: ['om_opening'], answered: undefined }]
    const rootReply = {
      ...event,
      message_id: 'om_first_member',
      root_id: 'om_opening',
      reply_to: 'om_opening'
    }
    row.message_id = rootReply.message_id
    row.root_id = root.message_id
    row.parent_id = root.message_id
    verdict = 'R2'
    const firstMember = await receiveGroupEvent(config, inbox, rootReply)
    expect(firstMember).toBeDefined()
    await deliverFeishuJob(config, inbox, firstMember!, client)
    expect(sent.map((s) => s.id)).toEqual(['orca_session_id:book', 'orca_session_id:book'])
    expect(await receiveGroupEvent(config, new FeishuInbox(dir), rootReply)).toBeUndefined()
    // The same parent in a different native root cannot establish the audience.
    row.message_id = 'om_other_root'
    row.root_id = 'om_unbound'
    const parentOnly = await receiveGroupEvent(config, inbox, {
      ...rootReply,
      root_id: undefined,
      message_id: row.message_id
    })
    await deliverFeishuJob(config, inbox, parentOnly!, client)
    expect(inbox.receipt(row.message_id, event.chat_id, parentOnly!.session)?.linked).toBe(false)
    row.root_id = ''
    row.parent_id = ''
    inbox.state.threadBindings![0]!.aliases = ['omt_book']
    const deliver = async (id: string) => {
      row.message_id = id
      const job = await receiveGroupEvent(config, inbox, { ...event, message_id: id })
      await deliverFeishuJob(config, inbox, job!, client)
    }
    source = { ...request, sender: { sender_type: 'user', id: 'ou_other' } }
    await deliver('om_human_question')
    source = request
    verdict = 'IGNORE'
    await deliver('om_chatter')
    verdict = 'R1'
    row.sender.id = 'ou_other'
    await deliver('om_identity_mismatch')
    row.sender.id = event.sender_id
    duringClassification = () => {
      inbox.state.threadBindings![0]!.session = 'orca_session_id:replacement'
    }
    await deliver('om_rebound')
    expect(sent).toHaveLength(2)
    expect(inbox.state.jobs).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  }
})
