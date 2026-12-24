import { verifyBotChat } from './feishu-check-routes'
import { feishuFinalInstructions } from '../../shared/feishu-message-text'
import {
  workerReplyAuthorized,
  prepareAgentReply,
  reconcileQueuedReply,
  requestNotice
} from './feishu-request-reply'
import { deliverItemChoice, feishuAskInstructions } from './feishu-item-questions'
import { answerMemberMention } from './feishu-member-mention'
import { deliverMemberFeedback } from './feishu-member-feedback'
import { sharingDomain } from './feishu-default-groups'
import { sharedGroupHistory } from './feishu-shared-history'
import { recoverQuotedBot } from './feishu-quoted-reply'
import { prepareMentionHistory } from './feishu-group-prompt'
import { prepareThreadRecipient } from './feishu-thread-recipient'
import { upgradePendingGroupTurn } from './feishu-group-context'
import { RuntimeClientError } from '../runtime/connection/types'
import { answerMatterQuestion, askMatter } from './feishu-matter-recall'
import { currentAlertStage } from './feishu-alert-rules'
import { advanceMinutes } from './feishu-meeting-minutes'
import { startProcessing, endProcessing } from './feishu-processing'
import { resolveTopicSession } from './feishu-topics'
import { queueFeishuChatName } from './feishu-chat-names'
import { feishuAlertCommand } from './feishu-alerts'
import { meetingDocumentContext } from './feishu-meeting-documents'
import { acceptsContinuation, rememberContinuation } from './feishu-continuation'
import { trackingPrompt } from './feishu-tracking'
import { meetingCommand } from './feishu-meetings'
import type { sendFeishuReply } from './feishu-transport'
import { feishuActionPlan, executeFeishuAction } from './feishu-actions'
import { followUpCommand } from './feishu-follow-up'
import { publishFeishuReply, queueReply } from './feishu-reply'
import type { AgentSendResult } from '../../shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeClient } from '../runtime/client'
import { feishuJobContext } from './feishu-context'
import {
  classifierSession,
  routeFingerprint,
  routeFeishuMessage,
  type FeishuConfig
} from './feishu-routing'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'

export { splitFeishuReply } from './feishu-reply'

export async function deliverFeishuJob(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  client: Pick<RuntimeClient, 'call'>,
  reply?: typeof sendFeishuReply
): Promise<void> {
  inbox.assertIdentity(config)
  const { message, requestId } = job
  if (job.memberFeedbackTarget) {
    return deliverMemberFeedback(config, inbox, job, client, reply)
  }
  if (job.itemChoice) {
    return deliverItemChoice(config, inbox, job, client)
  }
  const authorized = routeFeishuMessage(config, message, inbox.followed)
  if (job.memberMention) {
    return answerMemberMention(
      config,
      inbox,
      job,
      authorized?.memberMention ? authorized.destination : undefined,
      client,
      reply
    )
  }
  if (
    authorized?.memberMention ||
    authorized?.destination.session !== job.session ||
    (job.sharingDomain &&
      sharingDomain(config, inbox, authorized.destination, message) !== job.sharingDomain) ||
    (job.policy && routeFingerprint(authorized.destination) !== job.policy)
  ) {
    inbox.finish(job, false)
    return
  }
  if (
    job.workerReply &&
    (Date.now() >= job.workerReply.expires || !workerReplyAuthorized(config, inbox, job))
  ) {
    await endProcessing(config.profile, inbox, job)
    inbox.finish(job, false)
    return
  }
  if (message.message_type === 'issue_review' && Date.now() - job.received > 86400000) {
    inbox.finish(job, false)
    return
  }
  if (
    job.meetingId &&
    (!authorized.destination.meetingName ||
      (job.liveUntil &&
        (Date.now() > job.liveUntil ||
          inbox.state.meetings.find((m) => m.id === job.meetingId)?.ended)))
  ) {
    inbox.finish(job)
    return
  }
  if (
    !upgradePendingGroupTurn(
      inbox,
      job,
      authorized.destination,
      config.botOpenId,
      authorized.ambient
    )
  ) {
    return
  }
  await recoverQuotedBot(config, inbox, job, authorized.destination)
  if (
    answerMatterQuestion(inbox, authorized.destination, job, config.botOpenId, config) ===
    'finished'
  ) {
    return
  }
  if (!(await prepareThreadRecipient(config, inbox, job, authorized.destination))) {
    return
  }
  await prepareMentionHistory(config, inbox, job)
  if (
    !(await acceptsContinuation(
      inbox,
      job,
      job.classification?.phase === 'sending' && !job.classification.session
        ? authorized.destination.continuationSession
        : classifierSession(authorized.destination),
      client,
      authorized.destination.classifier,
      authorized.destination,
      config
    ))
  ) {
    return
  }
  if (
    job.minutes &&
    !(await advanceMinutes(
      inbox,
      job,
      client,
      await resolveTopicSession(inbox, job, authorized.destination, client)
    ))
  ) {
    return
  }
  if (job.phase === 'received' && !job.prompt) {
    const words = message.content.replace(/^(@\S+\s+)+/u, '').trim()
    if (words.startsWith('/meeting ')) {
      try {
        queueReply(
          inbox,
          job,
          await meetingCommand(config, inbox, authorized.destination, job, words)
        )
      } catch {
        queueReply(
          inbox,
          job,
          'Meeting operation unconfirmed. Check the meeting status and bot scopes before retrying.'
        )
      }
    }
    if (message.sender_type === 'user' && /^\/alert(?: |$)/.test(words)) {
      queueReply(inbox, job, feishuAlertCommand(inbox, job.session, words))
    }
    const control = followUpCommand(inbox, authorized.destination, message, words)
    if (control !== null) {
      queueReply(inbox, job, control)
    }
    if (message.sender_type === 'user' && words === '/actions') {
      queueReply(
        inbox,
        job,
        Object.keys(authorized.destination.actions).join(', ') || 'No Feishu actions granted.'
      )
    }
    if (message.sender_type === 'user' && words.startsWith('/do ')) {
      try {
        const plan = feishuActionPlan(authorized.destination, message, words)
        if (!plan) {
          throw new Error('Unknown Feishu action.')
        }
        if (plan.write) {
          job.phase = 'held'
          inbox.save()
        }
        queueReply(inbox, job, await executeFeishuAction(config, message, plan))
      } catch {
        queueReply(
          inbox,
          job,
          'The Feishu action could not be verified. Check its inputs, identity, scopes and the target before retrying.'
        )
      }
    }
  }
  if (job.phase === 'received' || job.phase === 'sending') {
    const target = await resolveTopicSession(inbox, job, authorized.destination, client)
    await verifyBotChat(client, authorized.destination, target)
    if (
      authorized.destination.processingStatus &&
      message.sender_type === 'user' &&
      !job.meetingId &&
      !job.eventKey
    ) {
      await startProcessing(config.profile, inbox, job)
    }
    const replay = job.phase === 'sending'
    if (!job.prompt) {
      job.prompt = await feishuJobContext(config, authorized.destination, job, target, client)
      job.prompt += feishuAskInstructions(inbox, job, target, authorized.destination, config)
      job.prompt += await sharedGroupHistory(config, inbox, authorized.destination, job)
      if (job.recreationSummary) {
        job.prompt += `\nPrior matter summary (background): ${JSON.stringify(job.recreationSummary)}`
      }
    }
    if (!replay && job.meetingId) {
      const documents = inbox.state.meetings.find((m) => m.id === job.meetingId)?.documents
      if (documents?.length) {
        job.prompt += await meetingDocumentContext(
          config.profile,
          authorized.destination,
          documents
        )
      }
    }
    if (!replay && authorized.destination.tracking && !job.liveUntil) {
      job.prompt = trackingPrompt(config, inbox, job, job.prompt, authorized.destination.tracking)
    }
    if (!replay && job.workerRequest) {
      job.prompt += `\nOnly if you delegate to workers: start workers with --item on one Item in this chat. While waiting, end with FEISHU_PENDING. After worker_done, finish the Item if the work is complete. ${feishuFinalInstructions(job.workerRequest.reference)}\nFeishu worker reply key ${job.workerRequest.reference}\nIf you did not delegate, reply directly with the public answer only. Do not include a header, worker key or control line.`
    }
    job.phase = 'sending'
    inbox.save()
    const response = await client
      .call<AgentSendResult>(
        'agent.send',
        { id: target, text: job.prompt, imagePaths: job.imagePaths },
        { orchestrationRequestId: requestId, ...(replay ? { orchestrationReplayOnly: true } : {}) }
      )
      .catch((error) => {
        const topic = inbox.state.threadBindings?.find(
          (t) => t.id === job.topic && t.session === target && t.route === job.session
        )
        if (
          !replay &&
          topic &&
          !topic.meeting &&
          error instanceof RuntimeClientError &&
          error.code === 'agent_unknown'
        ) {
          askMatter(job, [topic], target)
          inbox.save()
          return null
        }
        throw error
      })
    if (response?.result.status === 'accepted') {
      job.phase = 'waiting'
      queueFeishuChatName(inbox, job, target)
      inbox.save()
    } else if (response) {
      if (job.processing) {
        job.processing.failed = true
      }
      job.deliveryNotice = true
      queueReply(inbox, job, requestNotice(job, 'refused'))
    }
  }
  await prepareAgentReply(config, authorized.destination, inbox, job, client)
  if (job.phase !== 'replying') {
    return
  }
  const incident =
    job.alertStage && currentAlertStage(inbox, job, authorized.destination, Date.now())
  if (job.alertStage && !incident) {
    inbox.finish(job, false)
    return
  }
  await reconcileQueuedReply(config, inbox, job)
  await endProcessing(config.profile, inbox, job)
  await publishFeishuReply(config, authorized.destination, inbox, job, reply)
  if (incident) {
    incident.stage++
  }
  if (!job.deliveryNotice) {
    rememberContinuation(inbox, authorized.destination, job)
  }
  inbox.finish(job, !job.clarifying)
}
