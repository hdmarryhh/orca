import { recoverQuotedBot } from './feishu-quoted-reply'
import { prepareMentionHistory } from './feishu-group-prompt'
import { prepareThreadRecipient } from './feishu-thread-recipient'
import { classifyFeishu } from './feishu-local-provider'
import { FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import {
  answerMatterQuestion,
  askMatter,
  logMatterDecision,
  matterAvailable
} from './feishu-matter-recall'
import { prepareMatterResolution, applyMatterResolution } from './feishu-matter-resolution'
import { classifierSession, type FeishuConfig, type FeishuRoute } from './feishu-routing'
import { isProviderBinding } from '../../shared/feishu-classifier'
import type { FeishuClassifier } from '../../shared/feishu-desktop'
import type {
  AgentSendResult,
  AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { groupTopicOption, upgradePendingGroupTurn } from './feishu-group-context'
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

export async function acceptsGroupTurn(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  client: Pick<RuntimeClient, 'call'>,
  route: FeishuRoute,
  ambient: boolean
) {
  if (!upgradePendingGroupTurn(inbox, job, route, config.botOpenId, ambient)) {
    return false
  }
  await recoverQuotedBot(config, inbox, job, route)
  if (answerMatterQuestion(inbox, route, job, config.botOpenId, config) === 'finished') {
    return false
  }
  if (!(await prepareThreadRecipient(config, inbox, job, route))) {
    return false
  }
  await prepareMentionHistory(config, inbox, job)
  return acceptsContinuation(
    inbox,
    job,
    job.classification?.phase === 'sending' && !job.classification.session
      ? route.continuationSession
      : classifierSession(route),
    client,
    route.classifier,
    route,
    config
  )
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
      if (job.boundedDecision && job.groupDecision === 'topics' && route && !job.topic) {
        await prepareMatterResolution(inbox, route, job, config)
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
      const { result } = await classifyFeishu(client, {
        inputBudget: FEISHU_ROUTING_TOKENS,
        ...selection,
        prompt: classification.prompt
      })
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
    if (job.groupDecision === 'recipient') {
      const sources = classification.halSourceTurns
      const addressed = sources
        ? answer === 'DIRECT' || sources.includes(answer)
        : answer === 'CONTINUE'
      const recognized = answer === 'IGNORE' || (sources && /^R(?:0|[1-9]\d?)$/u.test(answer))
      logMatterDecision(
        job,
        addressed ? 'native' : 'ignore',
        0,
        providerInputTokens,
        addressed || recognized ? answer : 'invalid'
      )
      if (!addressed) {
        inbox.finish(job, false)
        return false
      }
    } else if (job.groupDecision) {
      const decision = answer?.startsWith('HAL ') ? answer.slice(4) : undefined
      const topic = job.topicOptions
        ? job.topicOptions.find((_, index) => groupTopicOption(index) === decision)
        : job.candidates?.find((id) => id === decision)
      const unknownMention = job.topicOptions && job.newTopicAllowed && !topic && decision !== 'NEW'
      if (job.boundedDecision && route && job.groupDecision === 'topics') {
        if (job.matterOptions) {
          basis = applyMatterResolution(inbox, route, job, config, answer)
        } else if (job.topic && decision) {
          basis = 'native'
        } else if (
          topic &&
          inbox.state.threadBindings?.some(
            (t) => t.id === topic && matterAvailable(t, route, job.message)
          )
        ) {
          job.topic = topic
          basis = 'active'
        } else if (job.newTopicAllowed && (decision === 'NEW' || decision === 'RECALL')) {
          job.matterContext = 'selected'
          basis = 'new'
        } else if (job.newTopicAllowed || decision === 'CLARIFY') {
          askMatter(job, [])
          basis = 'clarify'
        }
        const label =
          /^(?:HAL )?(NEW|USE|RESTORE|ASK|IGNORE|HISTORY|RECALL|CLARIFY|T[1-8])(?: |$)/u.exec(
            answer
          )?.[1]
        logMatterDecision(
          job,
          basis,
          job.matterOptions?.filter((id) => !job.topicOptions?.includes(id)).length,
          providerInputTokens,
          label ?? 'invalid'
        )
        if (basis === 'ignore') {
          inbox.finish(job, false)
          return false
        }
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
      } else if (
        !(decision === 'NEW' && (job.groupDecision === 'topics' || classification.named)) &&
        !job.newTopicAllowed
      ) {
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
