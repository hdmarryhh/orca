import { hasFeishuReplyControl } from '../../shared/feishu-message-text'
import { feishuQuestionReference } from '../../shared/feishu-question-reference'
import { activeFeishuSource } from './feishu-item-questions'
import { matterMessage } from './feishu-matter-request'
import { quietBotResultText } from '../../shared/bot-quiet-result'
import type { RuntimeClient } from '../runtime/client'
import { applyTrackingAnswer } from './feishu-tracking'
import { processingNotice } from './feishu-processing'
import { queueReply } from './feishu-reply'
import type { AgentWaitResult } from '../../shared/agent-conversations/agent-conversation-contracts'
import { historyMessageId } from './feishu-history-message'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import type { FeishuConfig, FeishuRoute } from './feishu-routing'

type CheckReason = NonNullable<FeishuJob['replyCheck']>['reason']
type Notice = CheckReason | 'failure' | 'cancellation' | 'refused'

const notices: Record<Notice, [string, string]> = {
  shared: [
    '这条消息与其他消息一起处理，我没有可单独转发给这条消息的答复。',
    'This message shared a turn with other messages. I have no separate answer to forward for it.'
  ],
  empty: [
    '本次处理已结束，我没有收到可转发的答复。',
    'The turn ended without an answer for me to forward.'
  ],
  unconfirmed: [
    '我暂时无法确认这条请求的处理结果。',
    'I could not verify the outcome of this request.'
  ],
  failure: [
    '处理这条请求的回合失败了。请在 Orca 会话中查看详情。',
    'The turn handling this request failed. See the Orca conversation for details.'
  ],
  cancellation: ['处理这条请求的回合已取消。', 'The turn handling this request was cancelled.'],
  refused: ['Orca 未受理这条请求。', 'Orca declined this request.']
}

export function requestNotice(job: FeishuJob, reason: Notice) {
  return notices[reason][/\p{Script=Han}/u.test(job.questionRequest ?? job.message.content) ? 0 : 1]
}

function missingReplyReason(result: Exclude<AgentWaitResult, { status: 'timed_out' }>): Notice {
  if (result.status === 'done') {
    if (result.outcome !== 'success') {
      return result.outcome
    }
    return result.turn === 'shared' ? 'shared' : 'empty'
  }
  return result.status === 'refused' ? 'refused' : 'unconfirmed'
}

function canCheckNativeReply(job: FeishuJob) {
  return (
    job.message.sender_type === 'user' &&
    historyMessageId.test(job.message.message_id) &&
    !job.meetingId &&
    !job.eventKey &&
    !job.inviter
  )
}

export function workerReplyAuthorized(config: FeishuConfig, inbox: FeishuInbox, job: FeishuJob) {
  const request = job.workerRequest
  const source = request && inbox.state.askSources?.[request.reference]
  const message = matterMessage(job)
  return !!(
    request &&
    source &&
    source.requestId === job.requestId &&
    request.bot === config.botOpenId &&
    request.topic === job.topic &&
    source.route === job.session &&
    source.proof.session === request.session &&
    feishuQuestionReference(source.proof) === request.reference &&
    source.proof.sender === message.sender_id &&
    source.origin.chat_id === message.chat_id &&
    source.origin.message_id === message.message_id &&
    source.origin.chat_type === message.chat_type &&
    source.origin.root_id === message.root_id &&
    source.origin.thread_id === message.thread_id &&
    historyMessageId.test(message.message_id) &&
    activeFeishuSource(config, inbox, source) &&
    (!job.topic ||
      inbox.state.threadBindings?.some(
        (t) =>
          t.route === job.session &&
          t.id === job.topic &&
          t.session === request.session &&
          !t.meeting &&
          (!t.chat || t.chat === message.chat_id) &&
          t.aliases.includes(message.message_id)
      ))
  )
}

function prepareWorkerReply(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  result: AgentWaitResult
) {
  const request = job.workerRequest
  const reply = result.status === 'done' && result.outcome === 'success' && result.feishuReply
  if (
    !request ||
    !reply ||
    !reply.item ||
    !reply.dispatches.length ||
    Date.now() >= job.received + 86_400_000 ||
    reply.request !== request.reference ||
    result.requestId !== job.requestId ||
    `orca_session_id:${result.orcaSessionId}` !== request.session ||
    !workerReplyAuthorized(config, inbox, job) ||
    (job.workerReply &&
      (reply.item !== job.workerReply.item ||
        JSON.stringify(reply.dispatches) !== JSON.stringify(job.workerReply.dispatches)))
  ) {
    if (job.workerReply && (result.status === 'timed_out' || result.status === 'unproven')) {
      job.phase = 'waiting'
      job.workerReply.next = Date.now() + 15000
      inbox.save()
      return
    }
    queueReply(inbox, job, '')
    return
  }
  delete job.replyCheck
  const worker = (job.workerReply ??= {
    item: reply.item,
    dispatches: reply.dispatches,
    next: 0,
    expires: job.received + 86_400_000
  })
  if (reply.state === 'working' || reply.state === 'settling') {
    job.phase = 'waiting'
    worker.next = Date.now() + 10_000
    worker.settling = reply.state === 'settling'
    if (reply.state === 'settling') {
      worker.expires = Math.min(worker.expires, Date.now() + 30 * 60000)
    }
    inbox.save()
    return
  }
  worker.next = 0
  delete worker.settling
  if (worker.final) {
    // A restored outbox entry may only resume its original bytes and part number.
    if (
      reply.state !== 'final' ||
      hasFeishuReplyControl(reply.text, request.reference) ||
      quietBotResultText(reply.text) !== job.replies?.join('')
    ) {
      queueReply(inbox, job, '')
      return
    }
    job.phase = 'replying'
    return
  }
  if (reply.state === 'failure' || reply.state === 'cancellation') {
    job.deliveryNotice = true
    if (job.processing) {
      job.processing.failed = reply.state === 'failure'
    }
    queueReply(inbox, job, requestNotice(job, reply.state))
    return
  }
  const text =
    reply.state === 'final' && !hasFeishuReplyControl(reply.text, request.reference)
      ? quietBotResultText(reply.text)
      : ''
  worker.final = !!text
  job.checkExistingReply = !!text
  queueReply(inbox, job, text)
}

export async function prepareAgentReply(
  config: FeishuConfig,
  route: FeishuRoute,
  inbox: FeishuInbox,
  job: FeishuJob,
  client: Pick<RuntimeClient, 'call'>
) {
  if (
    job.phase === 'checking' &&
    job.replyCheck?.reason === 'unconfirmed' &&
    Date.now() >= job.replyCheck.after
  ) {
    job.phase = 'waiting'
  }
  const resumeFinal =
    job.workerReply?.final &&
    job.phase === 'replying' &&
    (job.part ?? 0) < (job.replies?.length ?? 0)
  if (job.phase === 'waiting' || resumeFinal) {
    const { result } = await client.call<AgentWaitResult>(
      'agent.wait',
      {
        requestId: job.requestId,
        timeoutMs: 4000,
        includeReply: true,
        feishuRequest: job.workerRequest?.reference
      },
      { timeoutMs: 14000 }
    )
    const target =
      job.workerRequest?.session ??
      (job.topic
        ? inbox.state.threadBindings?.find((t) => t.id === job.topic && t.route === job.session)
            ?.session
        : job.session)
    if (
      (result.requestId && result.requestId !== job.requestId) ||
      (result.orcaSessionId && target !== `orca_session_id:${result.orcaSessionId}`) ||
      (inbox.subscriptions &&
        result.status === 'done' &&
        (!result.orcaSessionId || !result.requestId))
    ) {
      job.phase = 'held'
      inbox.save()
      return
    }
    if (
      job.topic &&
      (result.status === 'done' ||
        (result.status === 'timed_out' && result.stage === 'turn_running'))
    ) {
      const topic = inbox.state.threadBindings?.find(
        (t) => t.route === job.session && t.id === job.topic && !t.meeting
      )
      if (topic && topic.updated < job.received) {
        topic.updated = Math.max(job.received, Date.now())
        inbox.save()
      }
    }
    if (job.workerReply || (result.status === 'done' && result.feishuReply)) {
      prepareWorkerReply(config, inbox, job, result)
      return
    }
    if (result.status === 'timed_out') {
      if (job.replyCheck) {
        delete job.replyCheck
        inbox.save()
      }
      await processingNotice(config.profile, inbox, job)
      return
    }
    if (job.processing) {
      job.processing.failed = result.status === 'done' && result.outcome === 'failure'
    }
    if (
      result.status === 'done' &&
      result.turn === 'own' &&
      result.outcome === 'success' &&
      result.reply?.trim()
    ) {
      let answer = result.reply
      const request = job.workerRequest
      if (request && hasFeishuReplyControl(answer, request.reference)) {
        // An ordinary, non-delegated turn may echo its own public answer header.
        // Only unwrap a full first line tied to this exact request and destination.
        const header = `FEISHU_FINAL ${request.reference}\n`
        const normalized = answer.replace(/\r\n/g, '\n')
        const body = normalized.slice(header.length).trim()
        if (
          !normalized.startsWith(header) ||
          !body ||
          hasFeishuReplyControl(body, request.reference) ||
          result.requestId !== job.requestId ||
          `orca_session_id:${result.orcaSessionId}` !== request.session ||
          !workerReplyAuthorized(config, inbox, job)
        ) {
          queueReply(inbox, job, '')
          return
        }
        answer = body
      }
      const text = quietBotResultText(
        route.tracking && !job.liveUntil
          ? applyTrackingAnswer(config, inbox, job, route.tracking, answer)
          : answer
      )
      job.checkExistingReply = Boolean(text) && canCheckNativeReply(job)
      queueReply(inbox, job, text)
    } else {
      const reason = missingReplyReason(result)
      if (
        (reason === 'empty' || reason === 'shared' || reason === 'unconfirmed') &&
        canCheckNativeReply(job)
      ) {
        // An independently posted update can arrive after the runtime has settled the turn.
        if (job.replyCheck?.reason !== reason) {
          job.replyCheck = { reason, after: Date.now() + 90_000 }
        }
        job.phase = 'checking'
        inbox.save()
      } else {
        job.deliveryNotice = true
        queueReply(inbox, job, requestNotice(job, reason))
      }
    }
  }
  if (job.phase === 'checking' && job.replyCheck) {
    if (Date.now() < job.replyCheck.after) {
      return
    }
    job.deliveryNotice = true
    job.checkExistingReply = true
    queueReply(inbox, job, requestNotice(job, job.replyCheck.reason))
  }
}

export { reconcileQueuedReply } from './feishu-native-reply'
