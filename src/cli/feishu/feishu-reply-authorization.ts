import { feishuQuestionReference } from '../../shared/feishu-question-reference'
import { activeFeishuSource } from './feishu-item-questions'
import { matterMessage } from './feishu-matter-request'
import { matchingTopics } from './feishu-topics'
import { foreignMention, selectFeishuRoute } from './feishu-routing'
import { historyMessageId } from './feishu-history-message'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import type { FeishuConfig } from './feishu-routing'

export function restoredRequestAuthorized(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob
) {
  const origin = job.questionOrigin
  if (
    !origin?.message ||
    !origin.requestId ||
    origin.bot !== config.botOpenId ||
    job.questionRequest === undefined
  ) {
    return false
  }
  const message = matterMessage(job)
  const route = selectFeishuRoute(config, message)
  const receipt = inbox.receipt(message.message_id, message.chat_id, job.session)
  return (
    message.sender_type === 'user' &&
    message.sender_id === job.message.sender_id &&
    message.chat_id === job.message.chat_id &&
    message.chat_type === 'group' &&
    message.chat_type === job.message.chat_type &&
    message.message_id !== job.message.message_id &&
    historyMessageId.test(message.message_id) &&
    !foreignMention(config, message) &&
    route?.session === job.session &&
    route.operators.includes(message.sender_id) &&
    receipt?.linked === false &&
    receipt.requestId === origin.requestId &&
    receipt.chat === message.chat_id &&
    receipt.thread === message.thread_id &&
    receipt.root === message.root_id &&
    (!(job.firstAttempt || job.part) || job.replyAnchor === message.message_id) &&
    (job.clarifying || job.phase === 'received' || !!job.workerRequest) &&
    matchingTopics(inbox, job.session, message).every((t) => t.id === job.topic) &&
    (!job.workerRequest || workerReplyAuthorized(config, inbox, job))
  )
}

export function workerReplyAuthorized(config: FeishuConfig, inbox: FeishuInbox, job: FeishuJob) {
  const request = job.workerRequest
  const source = request && inbox.state.askSources?.[request.reference]
  const message = matterMessage(job)
  return !!(
    request &&
    source &&
    (job.questionRequest === undefined || !!job.questionOrigin) &&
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
    source.origin.reply_to === message.reply_to &&
    source.origin.sender_id === message.sender_id &&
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
