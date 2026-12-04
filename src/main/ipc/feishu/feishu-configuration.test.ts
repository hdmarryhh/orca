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
  const { fields } = projectConfiguration(text)
  expect(JSON.parse(editConfiguration(text, { ...fields, operators: ['ou_new'] }))).toEqual({
    profile: 'bot',
    botOpenId: 'ou_bot',
    transport: 'sdk',
    routes: [{ ...first, operators: ['ou_new'] }, second]
  })
})
