import type {
  AgentSendResult,
  AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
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
    if (!session) {
      inbox.finish(job, false)
      return false
    }
    if (classification.phase !== 'waiting') {
      const replay = classification.phase === 'sending'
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
      if (decision === 'CLARIFY' && job.groupDecision === 'topics') {
        delete job.topic
        job.clarifying = true
        job.groupReply = true
        job.phase = 'replying'
        job.replies = ['你是指哪件事？请带上事项名称，或引用那件事里我的回复。']
      } else if (decision && job.candidates?.includes(decision)) {
        if (job.groupDecision === 'topics') {
          job.topic ??= decision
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
