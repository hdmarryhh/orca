import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { deliverFeishuJob } from './feishu-delivery'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig } from './feishu-routing'
import * as transport from './feishu-transport'

it('routes a verified thread decision to the existing chat once and keeps rejected turns unlinked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-thread-recipient-'))
  const config = feishuConfig.parse({
    botOpenId: 'ou_bot',
    profile: 'fixture',
    routes: [
      {
        kind: 'group',
        chat: 'oc_club',
        operators: ['ou_owner'],
        session: 'orca_session_id:group',
        continuationSession: 'orca_session_id:judge',
        autoTopics: { workspace: 'fixture', agent: 'codex' }
      }
    ]
  })
  const route = config.routes[0]!
  const at = Date.UTC(2026, 1, 2, 19, 11)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at + 1000)
  const message = {
    type: 'im.message.receive_v1',
    chat_type: 'group',
    chat_id: route.chat,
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
    chat_id: route.chat,
    message_id: 'om_root',
    thread_id: message.thread_id,
    create_time: at - 180_000,
    sender: { sender_type: 'user', id: 'ou_owner' },
    msg_type: 'text',
    body: { content: JSON.stringify({ text: '读书会的折页样稿准备好了吗？' }) }
  }
  const offer = {
    ...root,
    message_id: 'om_async',
    create_time: at - 120_000,
    sender: { sender_type: 'app', id: 'cli_fixture', open_bot_id: config.botOpenId },
    body: {
      content: JSON.stringify({
        text: '我可以帮你整理两份读书会材料：折页样稿和桌签清单。需要我整理好给你吗？'
      })
    }
  }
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
            { ...offer, message_id: 'om_newer', create_time: at + 1 },
            offer
          ]
        }
      }
    }
    return {
      data: { items: id === root.message_id ? [root] : id === trigger.message_id ? [trigger] : [] }
    }
  })
  try {
    let inbox = new FeishuInbox(dir)
    const opening = inbox.receive(config, {
      ...message,
      message_id: root.message_id,
      content: '读书会的折页样稿准备好了吗？',
      mentions: [{ id: config.botOpenId }],
      root_id: undefined,
      reply_to: undefined,
      thread_id: undefined
    })!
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
              : { status: 'done', turn: 'own', outcome: 'success', reply: 'NO_REPLY' }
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
      const event = { ...message, message_id: id, content: text, reply_to: parent, mentions }
      const job = inbox.receive(config, event)!
      if (id === message.message_id) {
        transportCall.mockRejectedValueOnce(new Error('fixture offline'))
        await expect(deliverFeishuJob(config, inbox, job, client)).rejects.toThrow(
          'fixture offline'
        )
        expect(inbox.receipt(id, route.chat, route.session)).toBeUndefined()
      }
      await deliverFeishuJob(config, inbox, job, client)
      inbox = new FeishuInbox(dir)
      expect(inbox.receive(config, event)).toBeUndefined()
      return inbox.receipt(id, route.chat, route.session)?.linked
    }
    expect(await run(message.message_id, message.content)).toBe(true)
    const snapshot = JSON.parse(prompts[0]!.split('\n').at(-1)!)
    expect(snapshot.parent).toEqual({
      relation: 'root',
      sender: 'trigger',
      minutesBefore: 3,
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
      await run('om_mixed', '@小林 请你整理样稿，@HAL 只供参考。', 'om_confirmed', [
        { id: 'ou_peer' },
        { id: config.botOpenId }
      ])
    ).toBe(false)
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
    expect(
      inbox.receive(config, { ...message, message_id: 'om_visitor', sender_id: 'ou_visitor' })
    ).toBeUndefined()
    expect(await run('om_direct', '请整理样稿。', 'om_confirmed')).toBe(true)
    const revoked = inbox.receive(config, { ...message, message_id: 'om_revoked' })!
    await deliverFeishuJob(
      { ...config, routes: [{ ...route, operators: ['ou_successor'] }] },
      inbox,
      revoked,
      client
    )
    expect(inbox.receipt('om_revoked', route.chat, route.session)?.linked).toBe(false)
    expect(prompts).toHaveLength(6)
    expect(targets).toEqual(['orca_session_id:booklet', 'orca_session_id:booklet'])
  } finally {
    vi.useRealTimers()
    transportCall.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})
