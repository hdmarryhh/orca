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
    if (
      result.status !== 'done' ||
      result.turn !== 'own' ||
      result.outcome !== 'success' ||
      (job.candidates
        ? !(
            job.candidates.includes(result.reply?.trim() ?? '') ||
            (job.newTopicAllowed && result.reply?.trim() === 'NEW')
          )
        : result.reply?.trim() !== 'CONTINUE')
    ) {
      inbox.finish(job, false)
      return false
    }
    if (job.candidates && result.reply?.trim() !== 'NEW') {
      job.topic = result.reply?.trim()
      job.groupReply = !job.newTopicAllowed
    }
    classification.phase = 'accepted'
    inbox.save()
  }
  return true
}
