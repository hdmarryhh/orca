import type {
  AgentSendResult,
  AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import { groupTopicOption } from './feishu-group-context'
import type { RuntimeClient } from '../runtime/client'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'

export async function acceptsContinuation(
  inbox: FeishuInbox,
  job: FeishuJob,
  session: string | undefined,
  client: Pick<RuntimeClient, 'call'>
): Promise<boolean> {
  const classification = job.classification
  if (classification && classification.phase !== 'accepted') {
    session = classification.session ?? session
    if (!session) {
      inbox.finish(job, false)
      return false
    }
    if (classification.phase !== 'waiting') {
      const replay = classification.phase === 'sending'
      if (!replay && session.startsWith('orca_session_id:feishu-router-')) {
        const { result } = await client.call<{ feishuClassifierReady?: boolean }>(
          'agentSession.options',
          {
            sessionId: session.slice('orca_session_id:'.length)
          }
        )
        if (!result.feishuClassifierReady) {
          throw new Error('The selected Feishu classifier is unavailable on this host.')
        }
      }
      classification.session = session
      classification.phase = 'sending'
      inbox.save()
      const { result } = await client.call<AgentSendResult>(
        'agent.send',
        { id: session, text: classification.prompt },
        {
          orchestrationRequestId: classification.id,
          ...(replay ? { orchestrationReplayOnly: true } : {})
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
    const answer = result.reply?.trim()
    if (job.groupDecision) {
      const decision = answer?.startsWith('HAL ') ? answer.slice(4) : undefined
      const topic = job.topicOptions
        ? job.topicOptions.find((_, index) => groupTopicOption(index) === decision)
        : job.candidates?.find((id) => id === decision)
      const unknownMention = job.topicOptions && job.newTopicAllowed && !topic && decision !== 'NEW'
      if (job.groupDecision === 'topics' && (decision === 'CLARIFY' || unknownMention)) {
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
