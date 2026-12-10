import { restoreMatterRequest } from './feishu-matter-request'
import { textEditRequest } from './feishu-text-request'
import { FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import {
  askMatter,
  logMatterDecision,
  currentQuestion,
  matterAvailable,
  questionKey
} from './feishu-matter-recall'
import { recentGroupHistory } from './feishu-shared-history'
import { recallMatters } from './feishu-matter-index'
import { classifierSession, type FeishuConfig, type FeishuRoute } from './feishu-routing'
import { isProviderBinding } from '../../shared/feishu-classifier'
import type { FeishuClassifier } from '../../shared/feishu-desktop'
import type {
  AgentSendResult,
  AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { groupTopicOption } from './feishu-group-context'
import type { RuntimeClient } from '../runtime/client'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'

async function legacyAnswer(
  inbox: FeishuInbox,
  job: FeishuJob,
  classification: NonNullable<FeishuJob['classification']>,
  session: string,
  client: Pick<RuntimeClient, 'call'>
) {
  if (classification.phase === 'sending') {
    classification.session = session
    classification.phase = 'sending'
    inbox.save()
    const { result } = await client.call<AgentSendResult>(
      'agent.send',
      { id: session, text: classification.prompt },
      {
        orchestrationRequestId: classification.id,
        orchestrationReplayOnly: true
      }
    )
    if (result.status !== 'accepted') {
      inbox.finish(job, false)
      return false
    }
    classification.phase = 'waiting'
    inbox.save()
  }
  const { result } = await client.call<AgentWaitResult>(
    'agent.wait',
    { requestId: classification.id, timeoutMs: 4000, includeReply: true },
    { timeoutMs: 14000 }
  )
  if (result.status === 'timed_out') {
    return false
  }
  if (result.status !== 'done' || result.turn !== 'own' || result.outcome !== 'success') {
    inbox.finish(job, false)
    return false
  }
  return result.reply?.trim() ?? ''
}

export async function acceptsContinuation(
  inbox: FeishuInbox,
  job: FeishuJob,
  session: string | undefined,
  client: Pick<RuntimeClient, 'call'>,
  binding?: FeishuClassifier,
  route?: FeishuRoute,
  config?: FeishuConfig
): Promise<boolean> {
  const classification = job.classification
  if (classification && classification.phase !== 'accepted') {
    session = classification.session ?? session
    if (!session) {
      inbox.finish(job, false)
      return false
    }
    job.decisionStarted ??= Date.now()
    let providerInputTokens: number | undefined
    let coldCount = 0
    let basis = 'ignore'
    let answer: string | false
    const provider = isProviderBinding(session)
    if (
      !provider &&
      !classification.stateless &&
      (classification.phase === 'waiting' || classification.phase === 'sending')
    ) {
      answer = await legacyAnswer(inbox, job, classification, session, client)
      if (answer === false) {
        return false
      }
    } else {
      if (classification.phase !== 'new' || (provider && binding?.session !== session)) {
        job.phase = 'held'
        inbox.save()
        return false
      }
      classification.session = session
      classification.stateless = true
      classification.phase = 'sending'
      inbox.save()
      const selection =
        provider && binding
          ? {
              selection: {
                agent: binding.agent,
                model: binding.model,
                connection: binding.connection
              }
            }
          : { legacySession: session }
      const { result } = await client.call<{
        reply?: string
        inputTokens?: number
        rebindRequired?: boolean
      }>(
        'feishu.classify',
        { inputBudget: FEISHU_ROUTING_TOKENS, ...selection, prompt: classification.prompt },
        { timeoutMs: 120000 }
      )
      if (result.rebindRequired) {
        logMatterDecision(job, 'rebind-required', 0, 0)
        inbox.finish(job, false)
        return false
      }
      if (!result.reply || !result.inputTokens || result.inputTokens > FEISHU_ROUTING_TOKENS) {
        throw new Error('Unverified Feishu classifier response')
      }
      providerInputTokens = result.inputTokens
      answer = result.reply.trim()
    }
    if (job.groupDecision) {
      const decision = answer?.startsWith('HAL ') ? answer.slice(4) : undefined
      const topic = job.topicOptions
        ? job.topicOptions.find((_, index) => groupTopicOption(index) === decision)
        : job.candidates?.find((id) => id === decision)
      const unknownMention = job.topicOptions && job.newTopicAllowed && !topic && decision !== 'NEW'
      if (job.boundedDecision && route && job.groupDecision === 'topics') {
        const modelLabel =
          answer === 'IGNORE' || /^HAL (?:NEW|CLARIFY|RECALL|T[1-8])$/u.test(answer)
            ? answer
            : 'invalid'
        const diagnostic = () =>
          logMatterDecision(job, basis, coldCount, providerInputTokens, modelLabel)
        const pending = currentQuestion(inbox, job)
        const option =
          topic &&
          inbox.state.threadBindings?.find(
            (t) => t.id === topic && matterAvailable(t, route, job.message)
          )
        const knownLabel =
          decision === 'NEW' || decision === 'CLARIFY' || decision === 'RECALL' || !!option
        if (!knownLabel && !job.newTopicAllowed) {
          diagnostic()
          inbox.finish(job, false)
          return false
        }
        if (job.topic && decision) {
          basis = 'native'
        } else if (
          decision === 'NEW' ||
          (answer === 'IGNORE' &&
            job.newTopicAllowed &&
            job.message.mentions?.length === 1 &&
            job.message.message_type === 'text' &&
            !job.topic &&
            !job.message.reply_to &&
            !job.message.thread_id &&
            !job.message.root_id &&
            textEditRequest(job.message.content)?.inlineSource)
        ) {
          basis = 'new'
        } else if (option && !job.newTopicAllowed && !pending?.missingSession) {
          basis = 'active'
          job.topic = option.id
        } else {
          const searchOptions = pending?.options.length ? pending.options : undefined
          const recall = await recallMatters(
            inbox,
            route,
            job.message,
            searchOptions,
            config,
            'all'
          )
          coldCount = searchOptions ? 0 : recall.topics.length
          if (option && !recall.named && !pending?.missingSession) {
            basis = 'active'
            job.topic = option.id
          } else if (
            recall.unique &&
            (decision === 'RECALL' || recall.named) &&
            !pending?.missingSession
          ) {
            if (recall.unique.route === route.session) {
              job.topic = recall.unique.id
            } else {
              job.sharedMatter = recall.unique.id
            }
            basis = 'recall'
          } else if (
            decision === 'RECALL' &&
            config &&
            !pending &&
            !recall.topics.length &&
            recentGroupHistory(config, inbox, route, job).length
          ) {
            basis = 'group-history'
          } else {
            const options = pending?.missingSession
              ? (inbox.state.threadBindings ?? [])
                  .filter(
                    (t) => pending.options.includes(t.id) && matterAvailable(t, route, job.message)
                  )
                  .slice(0, 3)
              : recall.topics
            const missing = pending?.missingSession
              ? options.find((t) => t.session === pending.missingSession)
              : undefined
            askMatter(job, missing ? [missing] : options, missing?.session)
            basis = 'clarify'
          }
        }
        if (pending && basis !== 'new') {
          restoreMatterRequest(job, pending)
        }
        if (pending && !job.clarifying) {
          delete inbox.state.questions![questionKey(job.session, job.message)]
        }
        diagnostic()
      } else if (job.groupDecision === 'topics' && (decision === 'CLARIFY' || unknownMention)) {
        delete job.topic
        job.clarifying = true
        job.groupReply = true
        job.phase = 'replying'
        job.replies = ['你是指哪件事？请带上事项名称，或引用那件事里我的回复。']
      } else if (topic) {
        if (job.groupDecision === 'topics') {
          job.topic ??= topic
        }
      } else if (!(decision === 'NEW' && job.groupDecision === 'topics') && !job.newTopicAllowed) {
        inbox.finish(job, false)
        return false
      }
    } else if (job.candidates && answer && job.candidates.includes(answer)) {
      job.topic = answer
      job.groupReply = !job.newTopicAllowed
    } else if (
      !(job.candidates ? job.newTopicAllowed && answer === 'NEW' : answer === 'CONTINUE')
    ) {
      inbox.finish(job, false)
      return false
    }
    classification.phase = 'accepted'
    inbox.save()
  }
  return true
}

export function rememberContinuation(inbox: FeishuInbox, route: FeishuRoute, job: FeishuJob) {
  const { message } = job
  if (
    classifierSession(route) &&
    !route.autoTopics &&
    !job.meetingId &&
    job.replies?.length &&
    message.sender_type === 'user' &&
    job.prompt
  ) {
    const topics = (inbox.state.topics ??= {})
    const current = topics[job.session] ?? []
    topics[job.session] = [
      ...current.slice(-7),
      {
        id: message.message_id,
        text: message.content.slice(0, 500),
        at: Date.now(),
        operator: message.sender_id
      }
    ]
  }
}
