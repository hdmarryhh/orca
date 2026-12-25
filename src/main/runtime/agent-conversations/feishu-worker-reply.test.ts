import { feishuWorkerInstructions } from '../../../shared/feishu-message-text'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { expect, it } from 'vitest'
import { structuredMailMessage } from '../orchestration/mailbox/structured-mail/structured-mail-source'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { MessageRow } from '../orchestration/db/orchestration-records'
import { BotItemsStore } from '../../bots/bot-items-store'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  CHAT,
  completeTurnWithAnswer,
  respond,
  writeTurn
} from './agent-conversation-send-wait-turns.test-fixture'
import { readAgentSendVerdict } from './agent-conversation-wait-verdict'
import { feishuWorkerStamp } from './feishu-worker-stamp'
import { feishuWorkerReply } from './feishu-worker-reply'

function renderMail(db: OrchestrationDb, message: MessageRow) {
  const { body } = structuredMailMessage({
    db,
    message,
    mailboxHandle: message.to_handle,
    dispatchId: null,
    cliCommand: 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    followUp: undefined,
    sessionId: CHAT
  })
  const block = body.blocks[0]
  if (block?.type !== 'text' || !body.from) {
    throw new Error('Missing orchestration mail')
  }
  return { text: block.text, from: body.from }
}

it.each([
  'setup',
  'none',
  'person',
  'private',
  'quiet',
  'raw',
  'other request',
  'unproven sender',
  'cancel',
  'failure'
])('only a proven report can supply the public answer after %s', async (scenario) => {
  const rig = await createQueuedMessageTestRig({ sessionId: CHAT })
  const db = new OrchestrationDb(':memory:')
  const items = BotItemsStore.open(':memory:')
  try {
    const ref = 'b'.repeat(64)
    const request = rig.send(`Verify the shelves${feishuWorkerInstructions(ref)}`)
    await request.result
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === request.id)).toBe(true)
    )
    await rig.settleAccepted(request.id, 'first')
    await writeTurn(rig, request.id, 'first', 'running')
    const opener = (await rig.host.currentWork(CHAT))?.activeTurnOpener()
    const stamp = feishuWorkerStamp(opener)
    expect(stamp.answerDeliveryId).toBeTruthy()
    const actor = { kind: 'bot', chatId: CHAT, botId: 'catalogue' } as const
    const { uid } = items.add(
      {
        chatId: CHAT,
        ownerBotId: actor.botId,
        title: 'Private issue',
        status: 'working',
        source: { kind: 'chat', title: null },
        links: []
      },
      actor
    )
    const runId = db.createRun({
      objective: 'test',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: CHAT, ...stamp },
      originRef: `bot-item:${uid}`,
      maxDepth: 2,
      taskRunId: runId,
      taskSpec: 'verify',
      startOptions: {},
      chatLineage: false
    })
    items.linkStartedWorker(uid, dispatch.id, actor)
    const to = `run:${runId}`
    if (scenario === 'setup' || scenario === 'person') {
      const status = db.insertMessage({
        runId,
        from: `dispatch:${dispatch.id}`,
        to,
        type: 'status',
        subject: 'Setup failed'
      })
      const { text, from } = renderMail(db, status)
      const steer = rig.send(
        text,
        undefined,
        scenario === 'setup' ? { internal: true, from } : undefined
      )
      expect(await steer.result).toMatchObject({
        ok: true,
        value: { queued: { messageId: steer.id } }
      })
      let handoff = ''
      await eventually(async () => {
        handoff = await rig.handoffId(steer.id)
        expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === handoff)).toBe(true)
      })
      expect(handoff).not.toBe(steer.id)
      const turn = {
        provider: 'codex' as const,
        threadId: HOST_TEST_THREAD,
        turnId: 'first',
        ordinal: 0
      }
      await rig.host.settleLateDispatch({
        sessionId: CHAT,
        clientMessageId: handoff,
        providerIdentity: { ...turn, turnId: 'steer' },
        answeredInTurn: { turn, via: 'steer' }
      })
    }
    await completeTurnWithAnswer(rig, request.id, 'first', 'FEISHU_PENDING')
    const { epoch } = await (await rig.host.journalReads(CHAT)).cursor()
    const chat = {
      sessionId: CHAT,
      operationId: request.id,
      fingerprint: (await rig.submission(request.id))!.payloadFingerprint,
      epoch,
      fence: 1
    }
    const read = () =>
      feishuWorkerReply(db, rig.host, chat, ref, CHAT, () => ({
        get: async (id) => items.get(id),
        links: async (id) => items.links(id)
      }))
    expect(await readAgentSendVerdict(rig.host, chat)).toMatchObject({
      turn: scenario === 'setup' || scenario === 'person' ? 'shared' : 'own'
    })
    expect((await read())?.state).toBe(scenario === 'person' ? 'silent' : 'working')
    if (scenario === 'cancel' || scenario === 'failure') {
      if (scenario === 'cancel') {
        items.close(uid, 'canceled', 'internal reason', actor)
      } else {
        db.db
          .prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?")
          .run(dispatch.id)
      }
      expect((await read())?.state).toBe(scenario === 'cancel' ? 'cancellation' : 'failure')
      return
    }
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    items.close(uid, 'done', 'private close note', actor)
    expect((await read())?.state).toBe(scenario === 'person' ? 'silent' : 'settling')
    const mail = db.insertMessage({
      runId,
      from: 'term_worker',
      senderDispatchId: scenario === 'unproven sender' ? undefined : dispatch.id,
      to,
      type: 'worker_done',
      subject: 'worker report',
      body: 'Private worker text',
      payload: JSON.stringify({ dispatchId: dispatch.id })
    })
    const { text, from } = renderMail(db, mail)
    const delivery = rig.send(text, undefined, { internal: true, from })
    await delivery.result
    const report = delivery.id
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === report)).toBe(true)
    )
    const header = `FEISHU_FINAL ${ref}\n`
    const answers: Record<string, string> = {
      private: 'Private approval',
      quiet: 'NO_REPLY',
      raw: `${header}Copied report follows.\nPrivate worker text`,
      'other request': `FEISHU_FINAL ${'c'.repeat(64)}\nOther user`
    }
    const answer = answers[scenario] ?? `${header}Shelf 42`
    await respond(rig, report, 'second', answer)
    const expected = ['setup', 'none'].includes(scenario)
      ? { state: 'final', text: 'Shelf 42' }
      : { state: scenario === 'unproven sender' ? 'settling' : 'silent' }
    expect(await read()).toMatchObject(expected)
    if (scenario === 'none') {
      expect(await read()).toMatchObject({ request: ref, item: uid, dispatches: [dispatch.id] })
    }
    await rig.quitRestartHostProcess()
    expect(await read()).toMatchObject(expected)
  } finally {
    db.close()
    items.dispose()
    await rig.dispose()
  }
})
