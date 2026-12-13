import { AgentSendParams } from '../../shared/rpc-contract/agent-conversation-params'
import { FeishuClassifyParams } from '../../shared/rpc-contract/feishu-classify-params'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { RuntimeClient } from '../runtime/client'
import { receiveGroupEvent } from './feishu-default-groups'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig, type FeishuMessage } from './feishu-routing'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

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
  content: '牛肉'
}

it('delivers a member report only for a verified HAL request in its original bound session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-feedback-'))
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
    body: { content: JSON.stringify({ text: '大家想给书签起什么名字？' }) }
  }
  const root = {
    ...row,
    message_id: 'om_opening',
    create_time: at - 120000,
    sender: { sender_type: 'user', id: 'ou_host' },
    body: { content: JSON.stringify({ text: '请帮我征集书签名。' }) }
  }
  const client = new RuntimeClient(dir)
  const sent: { id: string; text: string }[] = []
  let prior = [request]
  let verdict = 'R1'
  let duringClassification = () => {}
  const existing = {
    ...request,
    message_id: 'om_existing',
    parent_id: 'om_report',
    create_time: at + 1,
    deleted: false,
    body: { content: JSON.stringify({ text: '谢谢你的点子！' }) }
  }
  const published = new Set<string>()
  let loseReceipt = true
  let historyUnavailable = true
  vi.mocked(runProcess).mockImplementation(async ({ args = [], input }) => {
    expect(args.slice(-2)).toEqual(['--as', 'bot'])
    let data
    if (args.includes('POST')) {
      expect(args).toContain('/open-apis/im/v1/messages/om_first_member/reply')
      const { uuid, content, msg_type, reply_in_thread } = JSON.parse(String(input))
      expect(reply_in_thread).toBe(true)
      expect(msg_type).toBe('text')
      expect(JSON.parse(content).text.trim()).toBeTruthy()
      expect(JSON.parse(content).text).not.toBe('NO_REPLY')
      expect(uuid).toMatch(/^[a-f0-9]{40}$/)
      published.add(uuid)
      if (loseReceipt) {
        loseReceipt = false
        throw new Error('Lost reply receipt')
      }
      data = { message_id: 'om_ack', chat_id: event.chat_id, thread_id: event.thread_id }
    } else {
      expect(args).toContain('GET')
      if (args.includes('/open-apis/im/v1/messages')) {
        const params = JSON.parse(args[args.indexOf('--params') + 1]!)
        expect(params.container_id).toBe('omt_book')
        if (params.page_size === 50 && row.message_id === 'om_first_member' && historyUnavailable) {
          historyUnavailable = false
          throw new Error('History unavailable')
        }
        data = { items: [existing, ...prior] }
      } else {
        data = {
          items: [row, root].filter((item) =>
            args.includes(`/open-apis/im/v1/messages/${item.message_id}`)
          )
        }
      }
    }
    return {
      code: 0,
      signal: null,
      timedOut: false,
      stderr: '',
      stdout: JSON.stringify({ ok: true, data })
    }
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
      title: '书签',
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
      report: '牛肉'
    })
    expect(inbox.state.askSources).toBeUndefined()
    expect(inbox.state.threadBindings).toEqual([topic])
    inbox = new FeishuInbox(dir)
    expect(await receiveGroupEvent(config, inbox, event)).toBeUndefined()
    expect(inbox.receipt(event.message_id, event.chat_id, admitted!.session)).toMatchObject({
      linked: true,
      nativeReply: 'om_existing'
    })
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
    await expect(deliverFeishuJob(config, inbox, firstMember!, client)).rejects.toThrow(
      'History unavailable'
    )
    expect(published.size).toBe(0)
    await expect(deliverFeishuJob(config, inbox, firstMember!, client)).rejects.toThrow(
      'Lost reply receipt'
    )
    inbox = new FeishuInbox(dir)
    expect(await receiveGroupEvent(config, inbox, rootReply)).toBeUndefined()
    await deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client)
    expect(
      inbox.receipt(rootReply.message_id, event.chat_id, firstMember!.session)?.nativeReply
    ).toBe('om_ack')
    expect(inbox.receipt('om_ack', event.chat_id, firstMember!.session)?.linked).toBe(false)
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
    const deliver = async (id: string, content = event.content) => {
      row.message_id = id
      row.body.content = JSON.stringify({ text: content })
      const job = await receiveGroupEvent(config, inbox, { ...event, message_id: id, content })
      await deliverFeishuJob(config, inbox, job!, client)
    }
    prior = [
      request,
      {
        ...request,
        message_id: 'om_peer_question',
        create_time: at - 1000,
        sender: { sender_type: 'user', id: 'ou_other' },
        body: { content: JSON.stringify({ text: '中午你想吃什么？' }) }
      }
    ]
    verdict = 'R2'
    await deliver('om_human_question', '我想吃牛肉')
    prior = [request]
    verdict = 'IGNORE'
    await deliver('om_chatter', '今天真热')
    await deliver('om_decision', '我批准，可以发布')
    verdict = 'R1'
    row.sender.id = 'ou_other'
    await deliver('om_identity_mismatch')
    row.sender.id = event.sender_id
    duringClassification = () => {
      inbox.state.threadBindings![0]!.session = 'orca_session_id:replacement'
    }
    await deliver('om_rebound')
    expect(sent).toHaveLength(2)
    expect(published.size).toBe(1)
    expect(inbox.state.jobs).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('records only the confirmed public clarification in its bound session across lost receipts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-clarification-'))
  const at = Date.UTC(2025, 0, 2)
  const member = {
    ...event,
    message_id: 'om_clarify',
    root_id: 'om_book',
    reply_to: 'om_book',
    content: '啊？你说的啥？'
  }
  const row = {
    message_id: member.message_id,
    chat_id: member.chat_id,
    thread_id: member.thread_id,
    root_id: member.root_id,
    parent_id: member.reply_to,
    create_time: at,
    msg_type: 'text',
    sender: { sender_type: 'user', id: member.sender_id },
    body: { content: JSON.stringify({ text: member.content }) }
  }
  const invitation = {
    ...row,
    message_id: 'om_invitation',
    msg_type: 'post',
    create_time: at - 21 * 60_000,
    sender: { sender_type: 'app', id_type: 'app_id', id: 'cli_club', open_bot_id: 'ou_hal' },
    mentions: [{ id_type: 'open_id', id: 'ou_reader', key: '@_user_1' }],
    body: {
      content: JSON.stringify({
        title: '周末读书会',
        content: [
          [
            { tag: 'at', user_id: '@_user_1', user_name: '小林' },
            { tag: 'text', text: '，麻烦确认图书馆周六最晚几点可以入馆。' }
          ],
          [{ tag: 'text', text: '我们要把截止时间印在读书会通知上。' }]
        ]
      })
    }
  }
  const peer = {
    ...row,
    message_id: 'om_peer',
    create_time: at - 1000,
    sender: { sender_type: 'user', id: 'ou_peer' },
    body: { content: JSON.stringify({ text: '小林，你能帮我看看外套的尺码吗？' }) }
  }
  const answer = '我想确认图书馆周六最晚几点可以入馆，好把时间印在读书会通知上。'
  const earlierAnswer = '想把周六最后入馆时间写进通知，你只需要告诉我几点截止。'
  const confirmedAnswer = '我刚才是谢谢你确认周六最晚四点半入馆，我们会把这个时间写进读书会通知。'
  const invitedAt = at - (36 * 60 + 12) * 60_000
  const root = {
    ...row,
    message_id: member.root_id,
    parent_id: '',
    root_id: '',
    create_time: invitedAt - 60_000,
    sender: { sender_type: 'user', id: 'ou_host' },
    body: { content: JSON.stringify({ text: '帮忙问一下本周六的入馆截止时间。' }) }
  }
  const exchangeRow = (
    id: string,
    parent: string,
    offset: number,
    sender: typeof row.sender,
    text: string
  ) => ({
    ...row,
    message_id: id,
    parent_id: parent,
    create_time: invitedAt + offset,
    sender,
    body: { content: JSON.stringify({ text }) }
  })
  const conversation = [
    {
      ...exchangeRow('om_time', member.root_id, 62000, row.sender, '下午四点半 @_user_1'),
      mentions: [{ id_type: 'open_id', id: 'ou_hal', key: '@_user_1' }]
    },
    exchangeRow('om_notice', 'om_time', 65000, invitation.sender, '收到，我会先看看。'),
    exchangeRow(
      'om_confirmation',
      'om_time',
      77000,
      invitation.sender,
      '所以最晚四点半入馆，对吗？确认后印到通知上。'
    ),
    exchangeRow('om_yes', member.root_id, 127000, row.sender, '是的'),
    exchangeRow('om_thanks', 'om_yes', 149000, invitation.sender, '收到，谢谢你告诉我！')
  ]
  let delayed = true
  const nativeReplies = new Map([['om_already_answered', earlierAnswer]])
  const posted = new Map<string, string>()
  const records = new Map<string, { id: string; text: string }>()
  let afterPost = () => {}
  let peers: (typeof peer)[] = []
  let verdict = 'CLARIFY R7'
  const client = new RuntimeClient(dir)
  vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
    if (method === 'agent.send') {
      const id = options?.orchestrationRequestId
      if (!id) {
        throw new Error('Missing feedback request ID')
      }
      const record = AgentSendParams.parse(params)
      if (options?.orchestrationReplayOnly) {
        expect(records.get(id)).toEqual(record)
      } else {
        expect(records.has(id)).toBe(false)
        records.set(id, record)
        if (row.message_id === 'om_clarify') {
          throw new Error('Lost context receipt')
        }
      }
      return {
        id: 'fixture',
        ok: true,
        _meta: { runtimeId: 'fixture' },
        result: { status: 'accepted' }
      }
    }
    if (method !== 'feishu.classify') {
      throw new Error('Unexpected business RPC')
    }
    const prompt = FeishuClassifyParams.parse(params).prompt!
    const context = JSON.parse(prompt.split('\n').at(-1)!)
    if (context.question) {
      expect(context.question).toBe(member.content)
      expect(context.message.text).toContain('印在读书会通知上')
      if (delayed) {
        expect(context.recent).toContainEqual({ speaker: 'trigger', text: '是的' })
        expect(context.recent).toContainEqual({
          speaker: 'HAL',
          text: '所以最晚四点半入馆，对吗？确认后印到通知上。'
        })
      }
      expect(prompt).not.toContain('外套')
      expect(prompt).not.toContain('PRIVATE')
    } else {
      expect(context.recent[delayed ? 1 : 0]).toMatchObject({
        speaker: 'HAL',
        mentions: invitation.mentions[0]!.id === member.sender_id ? 'trigger' : 'others',
        minutesBefore: delayed ? 2172 : 21
      })
      if (delayed) {
        expect(context.recent[2]).toMatchObject({ turn: 'R3', mentions: 'HAL' })
        if (row.message_id === 'om_clarify') {
          expect(context.recent[6]).toMatchObject({ turn: 'R7', replyTo: 'R6', speaker: 'HAL' })
        }
      }
      expect(prompt).not.toContain(member.sender_id)
    }
    return {
      id: 'fixture',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result: {
        reply: context.question ? (delayed ? confirmedAnswer : answer) : verdict,
        inputTokens: 180
      }
    }
  })
  vi.mocked(runProcess).mockImplementation(async ({ args = [], input }) => {
    expect(args.slice(-2)).toEqual(['--as', 'bot'])
    let data
    if (args.includes('POST')) {
      expect(['om_clarify', 'om_fresh_question', 'om_rebound_question']).toContain(row.message_id)
      expect(args).toContain(`/open-apis/im/v1/messages/${row.message_id}/reply`)
      const post = JSON.parse(String(input))
      expect(post.reply_in_thread).toBe(true)
      expect(posted.has(post.uuid)).toBe(false)
      const text = JSON.parse(post.content).text
      posted.set(post.uuid, text)
      nativeReplies.set(row.message_id, text)
      if (row.message_id === 'om_clarify') {
        throw new Error('Lost send receipt')
      }
      afterPost()
      data = {
        message_id: `${row.message_id}_answer`,
        chat_id: row.chat_id,
        thread_id: row.thread_id
      }
    } else if (args.includes('/open-apis/im/v1/messages')) {
      expect(args).toContain('GET')
      const existing = Array.from(nativeReplies, ([parent, text]) => ({
        ...invitation,
        msg_type: 'text',
        message_id: parent === 'om_clarify' ? 'om_answer' : 'om_existing',
        parent_id: parent,
        create_time: at + 1,
        deleted: false,
        body: { content: JSON.stringify({ text }) }
      }))
      data = {
        items: [
          ...existing,
          ...peers,
          ...(delayed ? [...conversation, { ...invitation, create_time: invitedAt }] : [invitation])
        ]
      }
    } else {
      expect(args).toContain('GET')
      data = {
        items: (delayed ? [row, root] : [row]).filter((item) =>
          args.includes(`/open-apis/im/v1/messages/${item.message_id}`)
        )
      }
    }
    return {
      code: 0,
      signal: null,
      timedOut: false,
      stderr: '',
      stdout: JSON.stringify({ ok: true, data })
    }
  })
  try {
    let inbox = new FeishuInbox(dir)
    const topic = {
      id: 'book',
      route: 'orca_session_id:club',
      chat: member.chat_id,
      operator: 'ou_host',
      session: 'orca_session_id:book',
      aliases: ['om_book'],
      title: 'PRIVATE',
      updated: at,
      operationId: 'fixture'
    }
    inbox.state.threadBindings = [topic]
    const receive = async (id: string) => {
      row.message_id = id
      return (await receiveGroupEvent(config, inbox, {
        ...member,
        message_id: id,
        reply_to: row.parent_id
      }))!
    }
    const job = await receive(member.message_id)
    await expect(deliverFeishuJob(config, inbox, job, client)).rejects.toThrow('Lost send receipt')
    expect([...posted.values()]).toEqual([confirmedAnswer])
    expect(records.size).toBe(0)
    inbox = new FeishuInbox(dir)
    await expect(deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client)).rejects.toThrow(
      'Lost context receipt'
    )
    inbox = new FeishuInbox(dir)
    await deliverFeishuJob(config, inbox, inbox.state.jobs[0]!, client)
    expect(inbox.receipt(member.message_id, member.chat_id, job.session)).toMatchObject({
      linked: true,
      nativeReply: 'om_answer'
    })
    expect(await receive(member.message_id)).toBeUndefined()
    peers = [peer]
    await deliverFeishuJob(config, inbox, await receive('om_intervening_peer'), client)
    peers = []
    conversation[4]!.parent_id = 'om_colleague'
    await deliverFeishuJob(config, inbox, await receive('om_thanks_to_colleague'), client)
    delayed = false
    verdict = 'CLARIFY R1'
    const cases = [
      ['om_clarify', 'om_answer', confirmedAnswer],
      ['om_fresh_question', 'om_fresh_question_answer', answer],
      ['om_already_answered', 'om_existing', earlierAnswer]
    ] as const
    for (const [id, replyId, text] of cases) {
      const entry = id === 'om_clarify' ? job : await receive(id)
      if (entry !== job) {
        await deliverFeishuJob(config, inbox, entry, client)
      }
      const record = records.get(entry.requestId)
      expect(record?.id).toBe('orca_session_id:book')
      expect(JSON.parse(record!.text.split('\n').at(-1)!)).toEqual({
        kind: 'unverified_member_clarification',
        authority: 'none',
        sender: 'ou_reader',
        chat: 'oc_club',
        thread: 'omt_book',
        message: entry.message.message_id,
        inResponseTo: 'om_invitation',
        question: '啊？你说的啥？',
        publicReply: { sender: 'ou_hal', message: replyId, type: 'text', text }
      })
    }
    invitation.mentions[0]!.id = 'ou_namesake'
    await deliverFeishuJob(config, inbox, await receive('om_namesake'), client)
    invitation.mentions[0]!.id = member.sender_id
    peers = [peer]
    verdict = 'CLARIFY R2'
    await deliverFeishuJob(config, inbox, await receive('om_peer_question'), client)
    verdict = 'CLARIFY R1'
    row.parent_id = peer.message_id
    await deliverFeishuJob(config, inbox, await receive('om_quoted_peer'), client)
    expect([...posted.values()]).toEqual([confirmedAnswer, answer])
    expect(records.size).toBe(3)
    expect(inbox.state.threadBindings).toEqual([topic])
    row.parent_id = member.root_id
    peers = []
    afterPost = () => {
      inbox.state.threadBindings![0]!.session = 'orca_session_id:replacement'
    }
    await deliverFeishuJob(config, inbox, await receive('om_rebound_question'), client)
    expect(records.size).toBe(3)
    expect(inbox.state.askSources).toBeUndefined()
    expect(inbox.state.jobs).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  }
})
