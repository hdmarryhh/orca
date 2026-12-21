import { quietBotResultText } from '../../shared/bot-quiet-result'
import type { RuntimeClient } from '../runtime/client'
import { applyTrackingAnswer } from './feishu-tracking'
import { processingNotice } from './feishu-processing'
import { queueReply } from './feishu-reply'
import type { AgentWaitResult } from '../../shared/agent-conversations/agent-conversation-contracts'
import { historyMessageId, readHistoryBody } from './feishu-history-message'
import { readHistoryPage } from './feishu-mention-history'
import { mentionNoticeText } from './feishu-queued-mention'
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

// Only an exact parent and the configured bot can attest to an out-of-band delivery.
async function nativeRequestReply(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  expected?: string
) {
  const { message, processing } = job
  const ignored = new Set([
    job.attemptedNotice,
    job.mentionNotice,
    job.queuedMentionText,
    config.queuedMentionText,
    mentionNoticeText(job, false),
    mentionNoticeText(job, true),
    '正在处理别的消息，请稍等。',
    'Orca is still working on this request.',
    '正在等待这条请求的处理结果。'
  ])
  const read = (suffix: string, params?: Record<string, unknown>) =>
    readHistoryPage(config.profile, job.memberFeedbackTarget ? 'throw' : 'empty', suffix, params)
  let thread = message.thread_id
  if (!thread && message.chat_type === 'group') {
    const origin = (await read(`/${message.message_id}`)).rows.find(
      (row) => row.message_id === message.message_id && row.chat_id === message.chat_id
    )
    thread = origin?.thread_id
  }
  const since = Number(message.create_time) || job.received
  const containers = thread ? [thread] : [message.chat_id]
  // A group root can have ordinary replies as well as replies inside its new thread.
  if (thread && !message.thread_id) {
    containers.push(message.chat_id)
  }
  for (const container of containers) {
    let cursor: string | undefined
    const visited = new Set<string>()
    for (let page = 0; job.memberFeedbackTarget || page < 3; page++) {
      const { rows, next } = await read('', {
        container_id_type: container === thread ? 'thread' : 'chat',
        container_id: container,
        with_sender_name: true,
        sort_type: 'ByCreateTimeDesc',
        page_size: 50,
        ...(container === thread ? {} : { start_time: String(Math.floor(since / 1000)) }),
        ...(cursor ? { page_token: cursor } : {})
      })
      for (const row of rows) {
        if (
          row.chat_id !== message.chat_id ||
          row.parent_id !== message.message_id ||
          row.deleted !== false ||
          (message.thread_id && row.thread_id !== message.thread_id) ||
          !['app', 'bot'].includes(row.sender.sender_type) ||
          (row.sender.open_bot_id ?? row.sender.id) !== config.botOpenId ||
          row.message_id === processing?.notice ||
          row.message_id === job.mentionReceipt ||
          (!job.memberFeedbackTarget &&
            inbox.receipt(row.message_id, message.chat_id, job.session)?.sentTo)
        ) {
          continue
        }
        const body = readHistoryBody(row)
        const text = body?.text.trim()
        if (text && !ignored.has(text) && (expected === undefined || text === expected.trim())) {
          return { id: row.message_id, type: row.msg_type, text: body?.text }
        }
        if (
          expected === undefined &&
          ['file', 'audio', 'media', 'interactive', 'image'].includes(row.msg_type)
        ) {
          return { id: row.message_id, type: row.msg_type }
        }
      }
      if (!next || rows.some((row) => row.message_id === message.message_id)) {
        break
      }
      if (visited.has(next)) {
        if (job.memberFeedbackTarget) {
          throw new Error('Feishu returned a repeated cursor while checking for a member reply.')
        }
        break
      }
      visited.add(next)
      cursor = next
    }
  }
  return undefined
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
  if (job.phase === 'waiting') {
    const { result } = await client.call<AgentWaitResult>(
      'agent.wait',
      { requestId: job.requestId, timeoutMs: 4000, includeReply: true },
      { timeoutMs: 14000 }
    )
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
      const text = quietBotResultText(
        route.tracking && !job.liveUntil
          ? applyTrackingAnswer(config, inbox, job, route.tracking, result.reply)
          : result.reply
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

export async function reconcileQueuedReply(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob
) {
  if (
    job.checkExistingReply &&
    !job.nativeReply &&
    (!job.firstAttempt || job.memberFeedbackTarget) &&
    !job.part
  ) {
    const existing = await nativeRequestReply(
      config,
      inbox,
      job,
      job.deliveryNotice || job.memberFeedbackTarget ? undefined : job.replies?.join('')
    )
    if (existing) {
      job.nativeReply = existing.id
      if (job.memberClarification?.invitation) {
        job.memberClarification.existingReply = { type: existing.type, text: existing.text }
      }
      job.replies = []
      delete job.deliveryNotice
      inbox.save()
    }
  }
}
