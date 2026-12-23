import type {
  AgentSendChatTarget,
  FeishuWorkerReply
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalSnapshot,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import { readAgentJournalTurnOutcome } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { structuredAgentSessionSendTurn } from '../../../shared/structured-agent-session-send-turn'
import { hasFeishuReplyControl } from '../../../shared/feishu-message-text'
import { quietBotResultText } from '../../../shared/bot-quiet-result'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import type { StructuredSendObservationHost } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { readMessageSenderDispatch } from '../orchestration/db/messages/message-sender-dispatch'
import { feishuWorkerStamp } from './feishu-worker-stamp'

type Worker = { id: string; run: string }

// A folded mail card is eligible only when *every* member belongs to this request.
function workerMail(db: OrchestrationDb, workers: Worker[], journal: AgentJournalSnapshot) {
  const allowed = new Set<string>()
  const reports = new Set<string>()
  const internal = new Set<string>()
  for (const item of journal.items) {
    const body = item.body
    if (body.kind !== 'message' || body.role !== 'user' || !isRootAgentJournalItem(item)) {
      continue
    }
    const notice = orchestrationMailNotice(body.from)
    if (!notice?.messages.length || notice.itemOwner) {
      continue
    }
    let completion = false
    const valid = notice.messages.every(({ messageId, runId, from }) => {
      const mail = db.getMessageById(messageId)
      if (
        !mail ||
        mail.run_id !== runId ||
        mail.from_handle !== from ||
        mail.to_handle !== notice.mailbox
      ) {
        return false
      }
      const sender = mail.type === 'worker_done' && readMessageSenderDispatch(db, messageId)
      const matches = workers.some(
        (w) =>
          w.run === runId &&
          (sender
            ? sender.dispatchId === w.id
            : mail.type === 'status' && from === `dispatch:${w.id}`)
      )
      if (matches) {
        completion ||= mail.type === 'worker_done'
        internal.add(mail.subject.trim())
        internal.add(mail.body.trim())
      }
      return matches
    })
    if (valid) {
      allowed.add(item.itemId)
      if (completion) {
        reports.add(item.itemId)
      }
    }
  }
  return { allowed, reports, internal }
}

function exclusiveTurn(
  journal: AgentJournalSnapshot,
  opener: AgentJournalSubmission,
  allowed: Set<string>
) {
  // Exempt only host-proven worker steers. Unknown sends still go through soleInput.
  const submissions = journal.submissions.filter(
    (s) =>
      s === opener ||
      s.answeredInTurn?.via !== 'steer' ||
      !allowed.has(agentJournalSubmissionKey(s.clientMessageId))
  )
  const placed = structuredAgentSessionSendTurn(
    { items: journal.items, submissions },
    {
      clientMessageId: opener.clientMessageId,
      fingerprint: opener.payloadFingerprint
    }
  )
  return placed
}

export async function feishuWorkerReply(
  db: OrchestrationDb,
  host: Pick<StructuredSendObservationHost, 'journalReads'>,
  chat: AgentSendChatTarget,
  request: string,
  chatRoot: string,
  store: () => Pick<BotItemsRemote, 'get' | 'links'>,
  signal?: AbortSignal
): Promise<FeishuWorkerReply | undefined> {
  const rows = db.db
    .prepare(`SELECT id, run_id, origin_ref, status, creator_answer_delivery_id
    FROM dispatch_contexts WHERE creator_answer_delivery_id GLOB ?
    AND creator_turn_source IS NULL AND creator_orca_session_id = ? AND creator_dispatch_id IS NULL
    ORDER BY id`)
    .all(`feishu:${request}:*`, chatRoot)
  if (!rows.length) {
    return
  }
  const workers = rows.map((r) => ({ id: String(r.id), run: String(r.run_id) }))
  const dispatches = workers.map((w) => w.id)
  const origin = String(rows[0]!.origin_ref)
  const item = origin.startsWith('bot-item:') ? origin.slice('bot-item:'.length) : ''
  const binding = { request, item, dispatches }
  const silent = { ...binding, state: 'silent' } as const
  if (!item || rows.some((r) => r.origin_ref !== origin)) {
    return silent
  }
  const items = store()
  const record = await items.get(item)
  if (!record || record.chatId !== chatRoot || record.actsForAccounts || record.assigneeKind) {
    return silent
  }
  const settled = rows.every((r) => r.status === 'completed') && record.status === 'done'
  const reads = await host.journalReads(chat.sessionId)
  const { snapshot } = await reads.operationWindow(
    {
      operationIds: [chat.operationId],
      throughAnchoredTurns: !settled,
      withoutToolOutput: true,
      withoutReasoning: true
    },
    { signal }
  )
  if (snapshot.cursor.epoch !== chat.epoch || snapshot.sessionId !== chat.sessionId) {
    return silent
  }
  const handoff = snapshot.submissions.findLast((s) => s.queuedMessageId === chat.operationId)
  const first = handoff ?? snapshot.submissions.find((s) => s.clientMessageId === chat.operationId)
  if (!first || first.payloadFingerprint !== chat.fingerprint) {
    return silent
  }
  const journal = handoff
    ? {
        ...snapshot,
        submissions: snapshot.submissions.filter(
          (s) => s.clientMessageId !== chat.operationId || s === first
        )
      }
    : snapshot
  const opener = journal.items.find(
    (i) => i.itemId === agentJournalSubmissionKey(first.clientMessageId)
  )
  const stamp = feishuWorkerStamp(opener).answerDeliveryId
  if (!stamp || rows.some((r) => r.creator_answer_delivery_id !== stamp)) {
    return silent
  }
  const { allowed, reports, internal } = workerMail(db, workers, journal)
  const original = exclusiveTurn(journal, first, allowed)
  if (original.kind !== 'turn' || readAgentJournalTurnOutcome(original.turn) !== 'success') {
    return silent
  }
  const originalText = structuredAgentSessionTurnReply(journal.items, original.itemId).botProse
  if (originalText.trim() && !quietBotResultText(originalText)) {
    return silent
  }
  if (record.status === 'canceled') {
    return { ...binding, state: 'cancellation' }
  }
  if (rows.some((r) => r.status === 'failed' || r.status === 'circuit_broken')) {
    return { ...binding, state: 'failure' }
  }
  if (!settled) {
    return { ...binding, state: 'working' }
  }
  const links = await items.links(item)
  const settling = { ...binding, state: 'settling' } as const
  if (
    !dispatches.every((id) => links.some((link) => link.kind === 'dispatch' && link.ref === id))
  ) {
    return settling
  }
  for (const sub of journal.submissions.toReversed()) {
    if (
      !reports.has(agentJournalSubmissionKey(sub.clientMessageId)) ||
      sub.dispatchState !== 'accepted' ||
      sub.notAnswered
    ) {
      continue
    }
    const turn =
      sub.answeredInTurn?.via === 'steer' && sub.answeredInTurn.turnItemId === original.itemId
        ? original
        : exclusiveTurn(journal, sub, allowed)
    if (turn.kind === 'pending') {
      return settling
    }
    if (turn.kind !== 'turn') {
      return silent
    }
    if (
      turn.turn.state === 'running' ||
      journal.items.some(
        ({ turnScope, body }) =>
          turnScope?.kind === 'turn' &&
          turnScope.turnItemId === turn.itemId &&
          (body.kind === 'approval' || body.kind === 'question') &&
          body.resolution.state === 'pending'
      )
    ) {
      return settling
    }
    const outcome = readAgentJournalTurnOutcome(turn.turn)
    if (outcome !== 'success') {
      return { ...binding, state: outcome === 'cancellation' ? 'cancellation' : 'failure' }
    }
    const text = quietBotResultText(
      structuredAgentSessionTurnReply(journal.items, turn.itemId).botProse
    )
      .trim()
      .replaceAll('\r\n', '\n')
    const header = `FEISHU_FINAL ${request}\n`
    if (!text.startsWith(header)) {
      return silent
    }
    const answer = quietBotResultText(text.slice(header.length)).trim()
    if (
      !answer ||
      [...internal].some(
        (line) => !!line && (line === answer || (line.length >= 12 && answer.includes(line)))
      ) ||
      hasFeishuReplyControl(answer, request)
    ) {
      return silent
    }
    return { ...binding, state: 'final', text: answer }
  }
  return settling
}
