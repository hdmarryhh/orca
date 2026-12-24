import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { groupConfig, receiveGroupEvent } from './feishu-default-groups'
import { deliverFeishuJob } from './feishu-delivery'
import type { HistoryMessage } from './feishu-history-message'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig } from './feishu-routing'
import * as transport from './feishu-transport'

it('routes a verified thread decision to the existing chat once and keeps rejected turns unlinked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-thread-recipient-'))
  const template = feishuConfig.parse({
    botOpenId: 'ou_bot',
    profile: 'fixture',
    defaultGroup: { templateChat: 'oc_template', tenantKey: 'tenant', shareContext: true },
    routes: [
      {
        kind: 'group',
        chat: 'oc_template',
        operators: ['ou_owner'],
        session: 'orca_session_id:group',
        classifier: {
          agent: 'codex',
          model: 'fixture',
          connection: 'fixture',
          session: 'feishu-provider-00000000-0000-0000-0000-000000000001'
        },
        autoTopics: { workspace: 'fixture', agent: 'codex' }
      }
    ]
  })
  const chat = 'oc_club'
  const at = Date.UTC(2026, 1, 2, 19, 11)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at + 1000)
  const message = {
    type: 'im.message.receive_v1',
    chat_type: 'group',
    chat_id: chat,
    sender_type: 'user',
    sender_id: 'ou_owner',
    message_type: 'text',
    message_id: 'om_follow',
    create_time: String(at),
    root_id: 'om_root',
    reply_to: 'om_root',
    thread_id: 'omt_booklet',
    content: '你帮我把刚才列的那两份材料整理好，直接私聊给我吧。'
  }
  const root = {
    chat_id: chat,
    message_id: 'om_root',
    thread_id: message.thread_id,
    create_time: at - 23 * 60_000,
    sender: { sender_type: 'user', id: 'ou_owner' },
    msg_type: 'text',
    body: { content: JSON.stringify({ text: '读书会的折页样稿准备好了吗？' }) }
  }
  const offer = {
    ...root,
    message_id: 'om_async',
    create_time: at - 120_000,
    sender: { sender_type: 'app', id: 'cli_fixture', open_bot_id: template.botOpenId },
    body: {
      content: JSON.stringify({
        text: '我可以帮你整理两份读书会材料：折页样稿和桌签清单。需要我整理好给你吗？'
      })
    }
  }
  const later = at + 57 * 60_000
  const asRow = (id: string, minutes: number, sender: typeof root.sender, text: string) => ({
    ...root,
    message_id: id,
    msg_type: 'text',
    create_time: later - minutes * 60_000,
    sender,
    body: { content: JSON.stringify({ text }) }
  })
  const app = { id: 'cli_fixture', id_type: 'app_id', sender_type: 'app' }
  const name = 'Cinderleaf'
  const request = `${name} 你做一份私聊我。`
  const longOffer = [
    `刚整理了读书会的准备情况。${'先核对报名和场地安排。'.repeat(20)}`,
    `还有一项我可以直接帮你做：${name} 是手工装订的小册子，如果你要，我来制作。`,
    `最后是已经处理的其他项目。${'这部分只供大家参考。'.repeat(30)}`
  ].join('\n')
  const delayed = [
    asRow('om_earlier_request', 57, root.sender, request),
    asRow('om_offer_later', 59, app, longOffer),
    asRow('om_confirmed', 61, app, '已经列好场地和材料的情况。'),
    asRow('om_question', 62, root.sender, '也请列一下准备情况。')
  ]
  let additional: typeof delayed = []
  let nativeFields: Partial<HistoryMessage> = {}
  let trigger = {
    ...root,
    message_id: message.message_id,
    parent_id: root.message_id,
    root_id: root.message_id,
    create_time: at,
    deleted: false
  }
  const transportCall = vi.spyOn(transport, 'larkRequest').mockImplementation(async (_, args) => {
    const id = args[2]?.split('/').at(-1)
    if (id === 'messages') {
      return {
        data: {
          items: [
            { ...offer, message_id: 'om_deleted', deleted: true },
            { ...offer, message_id: 'om_else', thread_id: 'omt_other' },
            { ...offer, message_id: 'om_newer', create_time: trigger.create_time + 1 },
            ...(additional.length ? additional : [offer])
          ]
        }
      }
    }
    return {
      data: {
        items:
          id === root.message_id
            ? [root]
            : id === trigger.message_id
              ? [{ ...trigger, ...nativeFields }]
              : []
      }
    }
  })
  try {
    let inbox = new FeishuInbox(dir)
    const opening = (await receiveGroupEvent(
      template,
      inbox,
      {
        ...message,
        message_id: root.message_id,
        content: '读书会的折页样稿准备好了吗？',
        mentions: [{ id: template.botOpenId }],
        create_time: String(root.create_time),
        root_id: undefined,
        reply_to: undefined,
        thread_id: undefined
      },
      async () => 'tenant'
    ))!
    const config = groupConfig(template, inbox, chat)
    const route = config.routes.find((r) => r.chat === chat)!
    inbox.finish(opening)
    inbox.state.threadBindings = [
      {
        id: 'booklet',
        route: route.session,
        chat: route.chat,
        operator: message.sender_id,
        session: 'orca_session_id:booklet',
        aliases: [root.message_id, message.thread_id],
        botReplies: ['om_confirmed'],
        updated: at,
        answered: true,
        operationId: 'fixture',
        title: '读书会折页'
      }
    ]
    const client = new RuntimeClient(dir)
    const targets: string[] = []
    const prompts: string[] = []
    let verdict = 'CONTINUE'
    let businessReply = 'NO_REPLY'
    vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      const row = JSON.parse(JSON.stringify(params))
      if (method === 'feishu.classify') {
        prompts.push(row.prompt)
      } else if (method === 'agent.send') {
        targets.push(row.id)
      } else if (method !== 'agent.wait') {
        throw new Error(`Unexpected call: ${method}`)
      }
      return {
        id: 'fixture',
        ok: true,
        _meta: { runtimeId: 'fixture' },
        result:
          method === 'feishu.classify'
            ? { reply: verdict, inputTokens: 400 }
            : method === 'agent.send'
              ? { status: 'accepted' }
              : { status: 'done', turn: 'own', outcome: 'success', reply: businessReply }
      }
    })
    const run = async (
      id: string,
      text: string,
      parent = root.message_id,
      mentions?: { id: string }[]
    ) => {
      trigger = {
        ...trigger,
        message_id: id,
        parent_id: parent,
        body: { content: JSON.stringify({ text }) }
      }
      const event = {
        ...message,
        message_id: id,
        create_time: String(trigger.create_time),
        content: text,
        reply_to: parent,
        mentions
      }
      const job = (await receiveGroupEvent(template, inbox, event))!
      if (id === message.message_id) {
        transportCall.mockRejectedValueOnce(new Error('fixture offline'))
        await expect(deliverFeishuJob(config, inbox, job, client)).rejects.toThrow(
          'fixture offline'
        )
        expect(inbox.receipt(id, route.chat, route.session)).toBeUndefined()
      }
      await deliverFeishuJob(config, inbox, job, client, async (_profile, anchor) => ({
        data: { message_id: `om_reply_${anchor}`, chat_id: chat, thread_id: message.thread_id }
      }))
      inbox = new FeishuInbox(dir)
      expect(inbox.receive(config, event)).toBeUndefined()
      const receipt = inbox.receipt(id, route.chat, route.session)
      expect(receipt?.requestId).toBe(job.requestId)
      return receipt?.linked
    }
    expect(await run(message.message_id, message.content)).toBe(true)
    const snapshot = JSON.parse(prompts[0]!.split('\n').at(-1)!)
    expect(snapshot.parent).toEqual({
      relation: 'root',
      sender: 'trigger',
      minutesBefore: 23,
      text: '读书会的折页样稿准备好了吗？'
    })
    expect(snapshot.recent).toEqual([
      {
        sender: 'HAL',
        minutesBefore: 2,
        text: '我可以帮你整理两份读书会材料：折页样稿和桌签清单。需要我整理好给你吗？'
      }
    ])
    verdict = 'IGNORE'
    expect(await run('om_chat', '小林，你把文件私聊发我。')).toBe(false)
    expect(
      await receiveGroupEvent(template, inbox, {
        ...message,
        message_id: 'om_mixed',
        reply_to: 'om_confirmed',
        content: '@小林 请你整理样稿，@HAL 只供参考。',
        mentions: [{ id: 'ou_peer' }, { id: config.botOpenId }]
      })
    ).toBeUndefined()
    expect(await run('om_unclear', '这样也行。')).toBe(false)
    offer.sender.open_bot_id = 'ou_other_bot'
    expect(await run('om_other_bot', message.content)).toBe(false)
    expect(JSON.parse(prompts.at(-1)!.split('\n').at(-1)!).recent[0].sender).toBe('bot1')
    verdict = 'HAL NEW'
    expect(await run('om_invalid', '你觉得呢？')).toBe(false)
    trigger.deleted = true
    expect(await run('om_recalled', message.content)).toBe(false)
    trigger.deleted = false
    expect(
      inbox.receive(config, { ...message, message_id: 'om_peer', mentions: [{ id: 'ou_peer' }] })
    ).toBeUndefined()
    const visitor = inbox.receive(config, {
      ...message,
      message_id: 'om_visitor',
      sender_id: 'ou_visitor'
    })!
    await deliverFeishuJob(config, inbox, visitor, client)
    expect(inbox.receipt('om_visitor', route.chat, visitor.session)?.linked).toBe(false)
    expect(await run('om_direct', '请整理样稿。', 'om_confirmed')).toBe(true)
    const revoked = inbox.receive(config, { ...message, message_id: 'om_revoked' })!
    await deliverFeishuJob(
      { ...config, routes: [{ ...route, operators: ['ou_successor'] }] },
      inbox,
      revoked,
      client
    )
    expect(inbox.receipt('om_revoked', route.chat, route.session)?.linked).toBe(false)
    const prior = inbox.receive(config, {
      ...message,
      message_id: 'om_earlier_request',
      content: request
    })!
    inbox.finish(prior, false)
    vi.setSystemTime(later)
    trigger.create_time = later
    additional = delayed
    verdict = 'R3'
    expect(await run('om_delayed', request)).toBe(true)
    const transcript = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!).recent
    expect(transcript).toContainEqual(
      expect.objectContaining({
        sender: 'HAL',
        minutesBefore: 59,
        text: expect.stringContaining(name)
      })
    )
    expect(inbox.receipt('om_earlier_request', route.chat, route.session)?.linked).toBe(false)
    verdict = 'IGNORE'
    expect(await run('om_colleague', `小林，${name} 你做一份私聊我，HAL 可以旁听。`)).toBe(false)
    additional = delayed.map((row) =>
      row.message_id === 'om_offer_later' ? { ...row, sender: { ...app, id: 'cli_else' } } : row
    )
    verdict = 'R3'
    expect(await run('om_peer_offer', request)).toBe(false)
    const peerTranscript = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!).recent
    expect(
      peerTranscript.find((row: { minutesBefore: number }) => row.minutesBefore === 59).sender
    ).toMatch(/^bot/)
    verdict = 'R4'
    expect(await run('om_echo', request)).toBe(false)
    expect(prompts).toHaveLength(9)
    expect(targets).toEqual(Array(3).fill('orca_session_id:booklet'))

    root.sender = { sender_type: 'user', id: 'ou_colleague' }
    root.create_time = later - 11 * 3600_000
    root.msg_type = 'image'
    root.body.content = JSON.stringify({ image_key: 'img_fixture' })
    const status = 'MR 已经合并，继续'
    const authors = { ...app, open_bot_id: config.botOpenId }
    additional = [
      asRow('om_progress', 70, authors, '已安排核对重复寄送。最终签收数量还有待实测。'),
      asRow('om_confirmed', 192, authors, '我在实现按清单补寄，会在这个话题报告验证结果。'),
      asRow('om_task', 193, trigger.sender, '按这个方案做，避免重复寄送。')
    ]
    vi.setSystemTime(later + 631)
    nativeFields = { updated: true, update_time: later + 169 }
    businessReply = '我继续核对签收结果。'
    verdict = 'R3'
    expect(await run('om_merge_update', status)).toBe(true)
    expect(targets.slice(3)).toEqual(['orca_session_id:booklet'])
    const recipients = JSON.parse(prompts.at(-1)!.split('\n').at(-1)!)
    expect(recipients.recent.at(-1)).toMatchObject({ turn: 'R3', sender: 'HAL' })
    expect(
      inbox.state.threadBindings?.find((topic) => topic.session === 'orca_session_id:booklet')
        ?.exchanges
    ).toEqual([
      {
        request: status,
        answer: businessReply,
        message: 'om_merge_update',
        reply: 'om_reply_om_merge_update'
      }
    ])

    const decisions = prompts.length
    const rejected: Partial<HistoryMessage>[] = [
      { body: { content: JSON.stringify({ text: '小林，请继续' }) } },
      { update_time: later + 632 },
      { update_time: undefined },
      { mentions: [{ id: 'ou_colleague' }] },
      { parent_id: 'om_changed_parent' },
      { thread_id: 'omt_else' },
      { sender: { sender_type: 'user', id: 'ou_else' } },
      { deleted: true }
    ]
    for (const [i, fields] of rejected.entries()) {
      nativeFields = { updated: true, update_time: later + 169, ...fields }
      expect(await run(`om_mismatch_${i}`, status)).toBe(false)
    }
    expect(prompts).toHaveLength(decisions)
    expect(targets).toHaveLength(4)
  } finally {
    vi.useRealTimers()
    transportCall.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})
