const { FeishuInbox, resolveTopicSession } = require('./writer.cjs')
const inbox = new FeishuInbox(process.argv[2])
resolveTopicSession(
  inbox,
  {
    session: 'orca_session_id:route',
    topic: 'draft',
    received: Date.now(),
    message: {
      message_id: 'om_recall',
      chat_id: 'oc_demo',
      sender_id: 'ou_demo',
      sender_type: 'user'
    }
  },
  {
    session: 'orca_session_id:route',
    chat: 'oc_demo',
    operators: ['ou_demo'],
    autoTopics: { workspace: 'folder:fw-cos', agent: 'codex' }
  },
  {
    call: () => {
      throw Error('Unexpected new chat')
    }
  }
).then((session) => {
  if (session !== 'orca_session_id:draft') throw Error('Wrong session')
})
