import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig } from './feishu-routing'
import { receiveGroupEvent } from './feishu-default-groups'
import * as transport from './feishu-transport'

it('fences newly authorized routes without losing existing in-flight events or reopening old deliveries on restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'feishu-authorized-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const first = {
    chat: 'oc_old',
    kind: 'group',
    session: 'orca_session_id:one',
    operators: ['ou_owner']
  }
  const extra = { ...first, chat: 'oc_new', session: 'orca_session_id:two', recoverHistory: true }
  const old = feishuConfig.parse({ profile: 'test', botOpenId: 'ou_a', routes: [first] })
  const next = feishuConfig.parse({ ...old, routes: [first, extra] })
  const before = 1800000000000
  const msg = {
    type: 'im.message.receive_v1',
    chat_type: 'group',
    chat_id: 'oc_new',
    message_type: 'text',
    sender_type: 'user',
    sender_id: 'ou_owner',
    message_id: 'om_before',
    mentions: [{ id: 'ou_a' }],
    content: 'test',
    create_time: before
  }
  let inbox = new FeishuInbox(directory)
  inbox.bind(old, 'local', before - 1000)
  expect(inbox.receive(old, msg)).toBeUndefined()
  inbox.bind(next, 'local', before + 1000)
  expect(inbox.receive(next, msg)).toBeUndefined()
  expect(inbox.receive(next, { ...msg, create_time: undefined })).toBeUndefined()
  expect(
    inbox.receive(next, { ...msg, chat_id: 'oc_old', message_id: 'om_inflight' })?.session
  ).toBe('orca_session_id:one')
  expect(
    inbox.receive(next, { ...msg, message_id: 'om_history', create_time: before + 1100 }, 'history')
      ?.session
  ).toBe('orca_session_id:two')
  const live = { ...msg, message_id: 'om_current', create_time: before + 1200 }
  const accepted = inbox.receive(next, live)!
  inbox.finish(accepted)
  inbox = new FeishuInbox(directory)
  inbox.bind(next, 'local', before + 5000)
  expect(inbox.receive(next, live)).toBeUndefined()
  expect(inbox.receive(next, { ...live, message_id: 'om_delayed' })?.session).toBe(
    'orca_session_id:two'
  )
  const api = vi.spyOn(transport, 'larkRequest').mockResolvedValue({
    data: {
      items: [
        {
          message_id: 'om_missing',
          chat_id: 'oc_new',
          create_time: before + 1300,
          sender: { id: 'ou_owner', sender_type: 'user' },
          msg_type: 'text',
          body: { content: '{}' }
        }
      ]
    }
  })
  onTestFinished(() => {
    api.mockRestore()
  })
  expect(
    (
      await receiveGroupEvent(next, inbox, {
        ...msg,
        message_id: 'om_missing',
        create_time: undefined
      })
    )?.session
  ).toBe('orca_session_id:two')
  inbox.bind(old, 'local', before + 6000)
  inbox.bind(next, 'local', before + 7000)
  expect(inbox.receive(next, { ...live, message_id: 'om_readded' })).toBeUndefined()
})
