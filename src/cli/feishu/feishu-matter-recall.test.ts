import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FeishuInbox, type FeishuJob } from './feishu-inbox'
import { recallMatters } from './feishu-matter-index'
import { applyMatterResolution } from './feishu-matter-resolution'
import { matterMessage } from './feishu-matter-request'
import { answerMatterQuestion, questionKey, updateMatterCard } from './feishu-matter-recall'
import { feishuConfig, routeFingerprint, type FeishuMessage } from './feishu-routing'
import type { TopicBinding } from './feishu-topics'

it('recovers only permitted idle matters and consumes recreation consent once across restarts', async () => {
  const now = Date.UTC(2026, 0, 15)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const dir = mkdtempSync(join(tmpdir(), 'orca-recall-'))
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
          continuationSession: 'orca_session_id:judge',
          autoTopics: { workspace: 'folder', agent: 'codex' }
        }
      ]
    })
    const route = config.routes[0]!
    const policy = routeFingerprint(route)
    const message: FeishuMessage = {
      type: 'im.message.receive_v1',
      chat_type: 'group',
      chat_id: route.chat,
      sender_type: 'user',
      sender_id: 'ou_owner',
      message_type: 'text',
      message_id: 'om_follow',
      content: 'HAL，之前的蓝鲸票务呢？'
    }
    const topic: TopicBinding = {
      id: 'blue',
      session: 'orca_session_id:deleted',
      route: route.session,
      operator: 'ou_owner',
      answered: true,
      title: '蓝鲸票务',
      updated: now - 30 * 86400000,
      aliases: ['om_original'],
      operationId: 'op'
    }
    updateMatterCard(topic, '《蓝鲸票务》已定为蓝色。待办是核实票数。', '收到')
    const inbox = new FeishuInbox(dir)
    inbox.state.threadBindings = [
      topic,
      { ...topic, id: 'wrong-room', chat: 'oc_other' },
      { ...topic, id: 'revoked', operator: 'ou_revoked' },
      { ...topic, id: 'busy' }
    ]
    const follow: FeishuJob = {
      message,
      requestId: 'r',
      session: route.session,
      phase: 'received',
      received: now,
      policy
    }
    inbox.state.jobs.push({ ...follow, topic: 'busy' })
    const key = questionKey(route.session, message)
    inbox.state.questions = {
      [key]: {
        route: route.session,
        chat: route.chat,
        operator: message.sender_id,
        policy,
        receipt: 'om_question',
        request: '蓝鲸票务原请求',
        options: ['blue'],
        missingSession: topic.session,
        expires: now + 60000
      }
    }
    inbox.save()
    const recovered = new FeishuInbox(dir)
    const pending = recovered.state.questions![key]!
    const choose = (decision: string) => {
      const job = {
        ...follow,
        matterOptions: ['blue', 'revoked'],
        newTopicAllowed: true,
        message: { ...message, mentions: [{ id: config.botOpenId }], content: '合同附件已收到' }
      }
      recovered.state.questions![key] = { ...pending, missingSession: undefined }
      applyMatterResolution(recovered, route, job, config, decision)
      return job
    }
    expect(matterMessage(choose('USE 1')).content).toBe('合同附件已收到')
    expect(matterMessage(choose('RESTORE 1')).content).toBe('蓝鲸票务原请求')
    expect(choose('USE 2')).toMatchObject({ clarifying: true, questionOptions: [] })
    recovered.state.questions![key] = pending
    const [first, second] = await Promise.all([
      recallMatters(recovered, route, message),
      recallMatters(recovered, route, message)
    ])
    for (const result of [first, second]) {
      expect(result.topics.map((t) => t.id)).toEqual(['blue'])
      expect(result.unique?.session).toBe('orca_session_id:deleted')
    }
    expect(recovered.receive(config, { ...message, message_id: 'om_original' })).toBeUndefined()
    for (const [sender, content] of [
      ['ou_revoked', '确认新开'],
      ['ou_owner', '1']
    ] as const) {
      answerMatterQuestion(
        recovered,
        route,
        { ...follow, message: { ...message, sender_id: sender, content } },
        'ou_bot'
      )
      expect(recovered.state.threadBindings![0]!.session).toBe('orca_session_id:deleted')
    }
    const consent: FeishuJob = {
      ...follow,
      message: { ...message, content: '确认新开', reply_to: 'om_question' }
    }
    answerMatterQuestion(recovered, route, consent, 'ou_bot')
    expect(consent.questionRequest).toBe('蓝鲸票务原请求')
    expect(consent.recreationSummary).toContain('核实票数')
    const saved = new FeishuInbox(dir)
    expect(saved.state.threadBindings![0]!.session).toBeUndefined()
    expect(saved.state.questions).toEqual({})
    expect(saved.state.threadBindings![0]!.aliases).toEqual(['om_original'])
    expect(saved.state.threadBindings![0]!.operationId).not.toBe('op')
  } finally {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  }
})
