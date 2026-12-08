import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { prepareMentionHistory } from './feishu-group-prompt'
import { feishuJobContext } from './feishu-context'
import { feishuConfig, type FeishuMessage } from './feishu-routing'
import * as transport from './feishu-transport'
import { RuntimeClient } from '../runtime/client'

const before = Date.UTC(2026, 0, 4)
const config = feishuConfig.parse({
  profile: 'fixture',
  botOpenId: 'ou_bot',
  routes: [
    {
      chat: 'oc_demo',
      kind: 'group',
      operators: ['ou_owner'],
      session: 'orca_session_id:main',
      continuationSession: 'orca_session_id:judge',
      autoTopics: { workspace: 'demo', agent: 'codex' }
    }
  ]
})
const trigger: FeishuMessage = {
  type: 'im.message.receive_v1',
  chat_id: 'oc_demo',
  chat_type: 'group',
  message_type: 'text',
  message_id: 'om_ask',
  sender_id: 'ou_owner',
  sender_type: 'user',
  mentions: [{ id: 'ou_bot' }],
  create_time: String(before),
  content: '@HAL 你觉得呢？'
}
const prior = {
  chat_id: 'oc_demo',
  message_id: 'om_prior',
  sender: { id: 'ou_member', sender_type: 'user' },
  create_time: String(before - 1000),
  msg_type: 'text',
  body: { content: JSON.stringify({ text: '群头像需适合圆形裁切' }) }
}
afterEach(() => vi.restoreAllMocks())

it('keeps root and quote through truncation and isolates interleaved threads at the trigger time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mention-history-'))
  const inbox = new FeishuInbox(dir)
  const root = {
    ...prior,
    message_id: 'om_root',
    thread_id: 'omt_a',
    msg_type: 'post',
    body: {
      content: JSON.stringify({
        content: [
          [
            { tag: 'text', text: `头像候选${'景'.repeat(3000)}` },
            { tag: 'img', image_key: 'img_unreadable' }
          ]
        ]
      })
    }
  }
  const quote = {
    ...prior,
    message_id: 'om_quote',
    thread_id: 'omt_a',
    sender: { id: 'ou_owner', sender_type: 'user' }
  }
  const list = [
    { ...prior, message_id: 'om_foreign', chat_id: 'oc_else', thread_id: 'omt_a' },
    { ...prior, message_id: 'om_other', thread_id: 'omt_b' },
    { ...prior, message_id: 'om_future', thread_id: 'omt_a', create_time: String(before + 1) },
    { ...prior, message_id: 'om_deleted', thread_id: 'omt_a', deleted: true },
    {
      ...prior,
      message_id: 'om_edit',
      thread_id: 'omt_a',
      updated: true,
      update_time: String(before + 1)
    },
    ...Array.from({ length: 30 }, (_, i) => ({
      ...prior,
      message_id: `om_a${i}`,
      thread_id: 'omt_a',
      create_time: String(before - 1 - i)
    }))
  ]
  vi.spyOn(transport, 'larkRequest').mockImplementation(async (_, args) => {
    if (args.includes('+messages-resources-download')) {
      throw new Error('unreadable')
    }
    const endpoint = args[2]?.split('/').at(-1)
    if (endpoint === 'messages' && !args.some((arg) => arg.includes('page_token'))) {
      return {
        data: {
          items: [{ ...prior, create_time: String(before + 1000) }],
          has_more: true,
          page_token: 'earlier'
        }
      }
    }
    const items =
      endpoint === 'om_ask'
        ? [
            {
              ...prior,
              create_time: String(before),
              message_id: 'om_ask',
              root_id: 'om_root',
              parent_id: 'om_quote',
              thread_id: 'omt_a'
            }
          ]
        : endpoint === 'om_root'
          ? [root]
          : endpoint === 'om_quote'
            ? [quote]
            : list
    return { data: { data: { items } } }
  })
  try {
    const job = inbox.receive(config, { ...trigger, thread_id: 'omt_a', reply_to: 'om_quote' })!
    await prepareMentionHistory(config, inbox, job)
    expect(job.mentionHistory?.map((r) => r.id)).toEqual([
      'om_root',
      'om_quote',
      'om_a0',
      'om_a1',
      'om_a2',
      'om_a3',
      'om_a4',
      'om_a5'
    ])
    expect(job.mentionHistory?.[0]?.text.length).toBeLessThanOrEqual(500)
    const restored = new FeishuInbox(dir).state.jobs[0]!
    const text = await feishuJobContext(
      config,
      config.routes[0]!,
      restored,
      job.session,
      new RuntimeClient(dir)
    )
    expect(text).toContain('"relation":"root","speaker":"member1"')
    expect(text).toContain('"images":["unavailable"]')
    expect(text).toContain('"relation":"quote","speaker":"trigger"')
    expect(text).not.toContain('img_unreadable')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('grounds a room decision and its business prompt in the same bounded, authorized history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mention-room-'))
  const inbox = new FeishuInbox(dir)
  try {
    const job = inbox.receive(config, trigger)!
    expect(
      inbox.receive(config, { ...trigger, sender_id: 'ou_member', message_id: 'om_denied' })
    ).toBeUndefined()
    vi.spyOn(transport, 'larkRequest').mockResolvedValue({
      data: {
        items: [
          { ...prior, thread_id: 'omt_else', message_id: 'om_else' },
          { ...prior, message_id: 'om_expired', create_time: String(before - 31 * 60_000) },
          prior
        ]
      }
    })
    await prepareMentionHistory(config, inbox, job)
    const prompt = job.classification!.prompt
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(3000)
    expect(prompt).toContain('群头像需适合圆形裁切')
    expect(job.mentionHistory?.map((r) => r.id)).toEqual(['om_prior'])
    const text = await feishuJobContext(
      config,
      config.routes[0]!,
      job,
      job.session,
      new RuntimeClient(dir)
    )
    expect(text).toContain('群头像需适合圆形裁切')
    vi.mocked(transport.larkRequest).mockRejectedValue(new Error('forbidden'))
    const denied = inbox.receive(config, {
      ...trigger,
      message_id: 'om_next',
      reply_to: 'om_denied'
    })!
    await prepareMentionHistory(config, inbox, denied)
    expect(denied.mentionHistory).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
