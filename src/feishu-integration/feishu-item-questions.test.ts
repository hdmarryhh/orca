import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { BotItemsStore } from '../main/bots/bot-items-store'
import { botItemChangeMail } from '../main/bots/bot-items-mail-text'
import { FEISHU_QUESTION_METHODS } from '../main/runtime/rpc/methods/integrations/feishu-questions'
import type { RpcContext } from '../main/runtime/rpc/core'
import { RuntimeClient } from '../cli/runtime/client'
import { botItemAskFromFlags, botItemAskParams } from '../cli/bots/bot-item-ask-flags'
import { deliverFeishuJob } from '../cli/feishu/feishu-delivery'
import { FeishuInbox } from '../cli/feishu/feishu-inbox'
import { itemChoice, publishItemQuestions } from '../cli/feishu/feishu-item-questions'
import { feishuConfig } from '../cli/feishu/feishu-routing'

it('round trips only explicitly published, still-open decisions through the original requester and thread across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-feishu-ask-'))
  const db = join(dir, 'items.sqlite')
  let store = BotItemsStore.open(db)
  try {
    const chatId = 'synthetic_session'
    const actor = { kind: 'bot', botId: 'fixture', chatId } as const
    const config = feishuConfig.parse({
      profile: 'fixture',
      botOpenId: 'ou_bot',
      routes: [
        {
          session: `orca_session_id:${chatId}`,
          chat: 'oc_room',
          operators: ['ou_requester', 'ou_bystander']
        }
      ]
    })
    const origin = {
      type: 'im.message.receive_v1',
      chat_id: 'oc_room',
      chat_type: 'group',
      message_type: 'text',
      thread_id: 'omt_thread',
      root_id: 'om_root',
      message_id: 'om_request',
      sender_type: 'user',
      sender_id: 'ou_requester',
      mentions: [{ id: 'ou_bot' }],
      content: 'Which format should we use?'
    }
    let inbox = new FeishuInbox(dir)
    let reference = ''
    const client = new RuntimeClient(dir)
    const host = {
      runtime: {
        bots: { enabled: () => true, assertEnabled: () => {} },
        botItems: {
          store: () => store,
          chatRootOf: (id: string) => id,
          changed: () => {},
          sendOwedMail: async () => {}
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connector methods use only these runtime ports.
    const context = host as unknown as RpcContext
    vi.spyOn(client, 'call').mockImplementation(async (name, params) => {
      let result: unknown
      if (name === 'agent.send') {
        reference = /--feishu-request ([a-f0-9]{64})/.exec(JSON.stringify(params))![1]!
        result = { status: 'accepted' }
      } else if (name === 'agent.wait') {
        result = { status: 'done', turn: 'own', outcome: 'success', reply: 'NO_REPLY' }
      } else {
        const list = FEISHU_QUESTION_METHODS.find((m) => m.name === 'feishu.questions')!
        const answer = FEISHU_QUESTION_METHODS.find((m) => m.name === 'feishu.answerQuestion')!
        result =
          name === list.name
            ? await list.handler(list.params.parse(params), context)
            : await answer.handler(answer.params.parse(params), context)
      }
      return { id: 'fixture', ok: true, _meta: { runtimeId: 'fixture' }, result }
    })
    await deliverFeishuJob(config, inbox, inbox.receive(config, origin)!, client, async () => {
      throw new Error('Unexpected turn reply')
    })
    expect(inbox.state.jobs).toEqual([])
    const { uid } = store.add(
      {
        ownerBotId: actor.botId,
        chatId,
        source: { kind: 'chat', title: null },
        title: 'Private title',
        status: 'working',
        links: []
      },
      actor
    )
    function ask(prompts: string[], publish = true) {
      const rawArgs = prompts.flatMap((q) => [
        '--ask',
        q,
        '--option',
        'PDF | Private detail',
        '--option',
        'HTML',
        '--multi'
      ])
      const flags = new Map<string, string | boolean>([['ask', prompts.join('\0')]])
      if (publish) {
        rawArgs.push('--feishu-request', reference)
        flags.set('feishu-request', reference)
      }
      const ask = botItemAskFromFlags({ flags, rawArgs }, ['multi'])!
      store.set(uid, { status: 'needs_you', ...botItemAskParams(ask, 'Private context') }, actor)
      return store.get(uid)!.questionEvent!
    }
    const sent = new Map<string, string>()
    const attempts: string[] = []
    let lose = true
    const transport = async (
      profile: string,
      anchor: string,
      threaded: boolean,
      text: string,
      key: string
    ) => {
      expect([profile, anchor, threaded]).toEqual(['fixture', 'om_request', true])
      expect(text).not.toContain('Private')
      attempts.push(key)
      sent.set(key, text)
      if (lose) {
        lose = false
        throw new Error('lost receipt')
      }
      return {
        data: {
          message_id: `om_${key}`,
          chat_id: 'oc_room',
          root_id: 'om_root',
          thread_id: 'omt_thread'
        }
      }
    }
    const poll = () => publishItemQuestions(config, inbox, client, transport)
    ask(['Private approval?'], false)
    await poll()
    expect(sent.size).toBe(0)
    const stale = ask(['Replaced?'])
    const current = ask(['Which export?', 'Which preview?'])
    await poll()
    // The requester can see a post before the listener has persisted its transport receipt.
    const early = { ...origin, message_id: 'om_early', content: `/choose e${current}.1 1` }
    expect(itemChoice(config, inbox, early)?.answer.line).toBe(0)
    expect(
      itemChoice(config, inbox, { ...early, root_id: undefined, thread_id: undefined })
    ).toBeNull()
    store.dispose()
    store = BotItemsStore.open(db)
    inbox = new FeishuInbox(dir)
    await poll()
    await poll()
    expect(sent.size).toBe(2)
    expect(
      [...sent.values()].every(
        (text) => text.includes('1. PDF') && text.includes('2. HTML') && !text.includes('Private')
      )
    ).toBe(true)
    expect(attempts).toEqual([attempts[0], attempts[1], attempts[0]])
    expect([...sent.values()].join('\n')).toContain(`/choose e${current}.2`)
    expect([...sent.values()].join('\n')).not.toContain('Replaced?')
    const reply = (id: string, command: string, changes = {}) =>
      inbox.receive(config, {
        ...origin,
        mentions: [],
        message_id: `om_${id}`,
        content: command,
        ...changes
      })
    const choose = `/choose e${current}.1 1,2`
    expect(reply('other', choose, { sender_id: 'ou_bystander' })).toBeUndefined()
    expect(reply('stranger', choose, { sender_id: 'ou_stranger' })).toBeUndefined()
    expect(reply('wrong', choose, { thread_id: 'omt_wrong' })).toBeUndefined()
    expect(reply('chat', choose, { chat_id: 'oc_other' })).toBeUndefined()
    expect(reply('old', `/choose e${stale}.1 1`)).toBeUndefined()
    const source = inbox.state.askSources![reference]!.proof
    const forged = await client.call('feishu.answerQuestion', {
      source: { ...source, sender: 'ou_bystander' },
      event: current,
      line: 0,
      answer: '1',
      message: 'om_forged'
    })
    expect(forged.result).toEqual({ accepted: false })
    expect(store.feishuQuestions([{ request: reference, chatId: 'other_session' }])).toEqual([])
    const job = reply('selected', choose)!
    await deliverFeishuJob(config, inbox, job, client)
    expect(reply('selected', choose)).toBeUndefined()
    const repeated = reply('again', choose)!
    await deliverFeishuJob(config, inbox, repeated, client)
    const next = reply('second', `/choose e${current}.2 2`)!
    // Desktop answers it after the command arrived but before the listener commits.
    store.ownerComment(
      uid,
      'Which preview? → PDF',
      { kind: 'owner' },
      [],
      undefined,
      undefined,
      current
    )
    await deliverFeishuJob(config, inbox, next, client)
    const answers = store.events(uid, 0, 100).filter((e) => e.data.answers === `e${current}`)
    expect(answers.map((a) => a.data.text)).toEqual([
      'Which export? → PDF, HTML',
      'Which preview? → PDF'
    ])
    expect(answers[0]?.actor).toEqual({ kind: 'orca', why: 'feishu_requester' })
    expect(botItemChangeMail([{ item: store.get(uid)!, event: answers[0]! }])?.body).toContain(
      'The Feishu requester'
    )
    expect(store.feishuQuestions([{ request: reference, chatId }])).toEqual([])
  } finally {
    store.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
