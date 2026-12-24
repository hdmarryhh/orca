import { expect, it } from 'vitest'
import { editConfiguration, projectConfiguration } from './feishu-configuration'

it('retains the imported grants, unrestricted route kind, and untouched destinations across a desktop edit', () => {
  const first = {
    chat: 'oc_room',
    operators: ['ou_owner'],
    session: 'orca_session_id:first',
    actions: { notes: { operation: 'doc.read', bind: { doc: 'example' } } }
  }
  const second = {
    chat: 'oc_dm',
    kind: 'p2p',
    operators: ['ou_owner'],
    session: 'orca_session_id:second'
  }
  const imported = {
    profile: 'bot',
    botOpenId: 'ou_bot',
    transport: 'sdk',
    routes: [first, second]
  }
  const text = JSON.stringify(imported)
  const { fields } = projectConfiguration(text).bots[0]!
  expect(JSON.parse(editConfiguration(text, { ...fields, operators: ['ou_new'] }))).toEqual({
    profile: 'bot',
    botOpenId: 'ou_bot',
    transport: 'sdk',
    routes: [{ ...first, operators: ['ou_new'] }, second]
  })
})

it('adds a blank-slate second bot and edits it without transferring grants or rewriting the primary', () => {
  const primary = {
    profile: 'first',
    botOpenId: 'ou_first',
    routes: [
      {
        chat: 'oc_room',
        session: 'orca_session_id:one',
        operators: ['ou_firstUser'],
        history: true,
        actions: { notes: { operation: 'doc.read', bind: { doc: 'example' } } }
      }
    ]
  }
  const second = {
    profile: 'second',
    botOpenId: 'ou_second',
    chat: 'oc_room',
    kind: 'group' as const,
    operators: ['ou_secondUser'],
    session: 'orca_session_id:two',
    orcaBotId: 'catalogue',
    queuedMentionText: ''
  }
  const added = editConfiguration(JSON.stringify(primary), second, 1)
  const projected = projectConfiguration(added)
  expect(projected.bots[1]?.fields).toEqual(second)
  const edited = editConfiguration(added, { ...second, queuedMentionText: 'Queued' }, 1)
  expect(JSON.parse(edited)).toEqual({
    ...primary,
    additionalBots: [
      {
        profile: 'second',
        botOpenId: 'ou_second',
        queuedMentionText: 'Queued',
        routes: [
          {
            chat: 'oc_room',
            kind: 'group',
            session: 'orca_session_id:two',
            orcaBotId: 'catalogue',
            operators: ['ou_secondUser']
          }
        ]
      }
    ]
  })
  expect(() => editConfiguration(added, second, 0)).toThrow('transfer')
})

it('rebuilds only the selected application without carrying over old grants, routes or classifiers', () => {
  const route = {
    chat: 'oc_previous',
    kind: 'group',
    session: 'orca_session_id:old',
    operators: ['ou_old'],
    actions: { read: { operation: 'doc.read', bind: { doc: 'fixture' } } }
  }
  const current = { profile: 'keep', botOpenId: 'ou_original', routes: [route] }
  const contents = JSON.stringify({
    ...current,
    additionalBots: [
      {
        profile: 'second',
        botOpenId: 'ou_mistyped',
        routes: [route, route],
        defaultGroup: { templateChat: 'oc_previous' }
      }
    ]
  })
  const next = editConfiguration(
    contents,
    {
      profile: 'second',
      botOpenId: 'ou_correct',
      queuedMentionText: '',
      kind: 'group',
      chat: 'oc_new',
      session: 'orca_session_id:fresh',
      operators: ['ou_new']
    },
    1,
    true
  )
  expect(JSON.parse(next)).toEqual({
    ...current,
    additionalBots: [
      {
        profile: 'second',
        botOpenId: 'ou_correct',
        routes: [
          { kind: 'group', chat: 'oc_new', session: 'orca_session_id:fresh', operators: ['ou_new'] }
        ]
      }
    ]
  })
})
