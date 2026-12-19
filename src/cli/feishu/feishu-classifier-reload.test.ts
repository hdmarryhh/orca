import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { classifierReload } from './feishu-classifier-reload'
import { FeishuInbox } from './feishu-inbox'
import { classifierSession, feishuConfig, routeFingerprint } from './feishu-routing'

it('preserves legacy matter policy and audience bindings when adopting a new classifier', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-classifier-'))
  try {
    const file = join(dir, 'config.json')
    const route = {
      kind: 'group',
      chat: 'oc_room',
      operators: ['ou_owner'],
      session: 'orca_session_id:business',
      continuationSession: 'orca_session_id:legacy'
    }
    const config = feishuConfig.parse({ profile: 'fixture', botOpenId: 'ou_bot', routes: [route] })
    const policy = routeFingerprint(config.routes[0])
    const inbox = new FeishuInbox(dir)
    inbox.bind(config, 'local')
    const session =
      'orca_session_id:feishu-router-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const classifier = { agent: 'pi', model: 'custom/router', connection: 'c'.repeat(64), session }
    let admitted: string[] = []
    const refresh = classifierReload(file, config, inbox, 'local', (sessions) => {
      admitted = sessions
    })
    const save = (chat: string) =>
      writeFileSync(file, JSON.stringify({ ...config, routes: [{ ...route, chat, classifier }] }))
    save('oc_elsewhere')
    refresh()
    expect(classifierSession(config.routes[0])).toBe('orca_session_id:legacy')
    save('oc_room')
    refresh()
    expect(admitted).toEqual([session])
    expect(routeFingerprint(config.routes[0])).toEqual(policy)
    expect(classifierSession(config.routes[0])).toEqual(session)
    expect(new FeishuInbox(dir).state.destinations).toEqual({
      'orca_session_id:business': '["oc_room",null]',
      'orca_session_id:legacy': '["oc_room",null]',
      [session]: '["oc_room",null]'
    })
    writeFileSync(file, '{')
    refresh()
    expect(classifierSession(config.routes[0])).toEqual(session)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
