import { acceptsContinuation } from './feishu-continuation'
import { z } from 'zod'
import { trackingPrompt, applyTrackingAnswer } from './feishu-tracking'
import { meetingCommand } from './feishu-meetings'
import { larkRequest, sendFeishuReply } from './feishu-transport'
import { feishuActionPlan, executeFeishuAction } from './feishu-actions'
import { followUpCommand } from './feishu-follow-up'
import { createHash } from 'node:crypto'
import { quietBotResultText } from '../../shared/bot-quiet-result'
import type {
  AgentSendResult,
  AgentWaitResult
} from '../../shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeClient } from '../runtime/client'
import { feishuContext } from './feishu-context'
import { routeFingerprint, routeFeishuMessage, type FeishuConfig } from './feishu-routing'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'

export function splitFeishuReply(text: string): string[] {
  const parts: string[] = []
  let chunk = ''
  let bytes = 0
  for (const character of text) {
    const size = Buffer.byteLength(character)
    if (bytes + size > 8000) {
      parts.push(chunk)
      chunk = ''
      bytes = 0
    }
    chunk += character
    bytes += size
  }
  if (chunk) {
    parts.push(chunk)
  }
  return parts
}

function queueReply(inbox: FeishuInbox, job: FeishuJob, text: string): void {
  job.phase = 'replying'
  job.replies = splitFeishuReply(text)
  job.part = 0
  inbox.save()
}

export async function deliverFeishuJob(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  client: Pick<RuntimeClient, 'call'>,
  reply = sendFeishuReply
): Promise<void> {
  const { message, requestId } = job
  const authorized = routeFeishuMessage(config, message, inbox.followed)
  if (
    authorized?.destination.session !== job.session ||
    (job.policy && routeFingerprint(authorized.destination) !== job.policy)
  ) {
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
    !(await acceptsContinuation(inbox, job, authorized.destination.continuationSession, client))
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
      const [, operation, ...terms] = words.split(/\s+/)
      const alerts = (inbox.state.alerts ?? []).filter((a) => a.session === job.session)
      const query = terms.join(' ')
      if (operation === 'ack') {
        const alert = alerts.find((a) => a.id === query)
        if (alert) {
          alert.ack = true
        }
        queueReply(
          inbox,
          job,
          alert ? 'Alert acknowledged.' : 'No matching alert in this conversation.'
        )
      } else if (operation === 'list' || operation === 'search') {
        const rows = alerts
          .filter((a) => (operation === 'search' ? a.text.includes(query) : !a.ack))
          .slice(-20)
        queueReply(
          inbox,
          job,
          rows.map((a) => `${a.id} · ${a.text.slice(0, 400)}`).join('\n') || 'No matching alerts.'
        )
      } else {
        queueReply(inbox, job, 'Use /alert list, /alert search <text>, or /alert ack <message id>.')
      }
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
    const replay = job.phase === 'sending'
    job.prompt ??= await feishuContext(config, authorized.destination, message)
    if (!replay && authorized.destination.tracking && !job.liveUntil) {
      job.prompt = trackingPrompt(config, inbox, job, job.prompt, authorized.destination.tracking)
    }
    job.phase = 'sending'
    inbox.save()
    const { result } = await client.call<AgentSendResult>(
      'agent.send',
      { id: job.session, text: job.prompt },
      { orchestrationRequestId: requestId, ...(replay ? { orchestrationReplayOnly: true } : {}) }
    )
    if (result.status === 'accepted') {
      job.phase = 'waiting'
      inbox.save()
    } else {
      queueReply(inbox, job, 'Orca declined this request. Check the dedicated chat in Orca.')
    }
  }
  if (job.phase === 'waiting') {
    const { result } = await client.call<AgentWaitResult>(
      'agent.wait',
      { requestId, timeoutMs: 4000, includeReply: true },
      { timeoutMs: 14000 }
    )
    if (result.status === 'timed_out') {
      return
    }
    const text =
      result.status === 'done' &&
      result.turn === 'own' &&
      result.outcome === 'success' &&
      result.reply !== undefined
        ? quietBotResultText(
            authorized.destination.tracking && !job.liveUntil
              ? applyTrackingAnswer(
                  config,
                  inbox,
                  job,
                  authorized.destination.tracking,
                  result.reply
                )
              : result.reply
          )
        : 'Orca could not return a separate answer for this request. Check the dedicated chat in Orca.'
    queueReply(inbox, job, text)
  }
  if (job.phase !== 'replying') {
    return
  }
  const chunks = job.replies ?? []
  while ((job.part ?? 0) < chunks.length) {
    const index = job.part ?? 0
    if (job.firstAttempt && Date.now() - job.firstAttempt > 55 * 60000) {
      job.phase = 'held'
      inbox.save()
      throw new Error(
        'Feishu delivery is uncertain after its deduplication window. Inspect the original conversation.'
      )
    }
    job.firstAttempt ??= Date.now()
    inbox.save()
    const key = createHash('sha256').update(`${requestId}/${index}`).digest('hex').slice(0, 40)
    if (job.liveUntil && job.meetingId) {
      if (
        Date.now() > job.liveUntil ||
        inbox.state.meetings.find((m) => m.id === job.meetingId)?.ended
      ) {
        inbox.finish(job)
        return
      }
      await larkRequest(config.profile, [
        'vc',
        '+meeting-message-send',
        '--meeting-id',
        job.meetingId,
        '--msg-type',
        'text',
        '--uuid',
        key,
        '--text',
        chunks[index]!
      ])
    } else if (job.inviter) {
      const result = await larkRequest(
        config.profile,
        ['im', '+messages-send', '--user-id', job.inviter, '--idempotency-key', key, '--text', '-'],
        chunks[index]!
      )
      if (message.message_type === 'meeting_invitation' && !job.meetingId) {
        const receipt = z
          .object({
            data: z.object({
              message_id: z.string().regex(/^om_[\w-]+$/),
              chat_id: z.literal(message.chat_id)
            })
          })
          .safeParse(result)
        const meeting = inbox.state.meetings.find((m) => m.origin.message_id === message.message_id)
        if (meeting && receipt.success) {
          meeting.origin = {
            ...message,
            message_id: receipt.data.data.message_id,
            message_type: 'text'
          }
        }
      }
    } else {
      const response = await reply(
        config.profile,
        message.message_id,
        message.chat_type === 'group',
        chunks[index]!,
        key
      )
      const parsed = z
        .object({ data: z.object({ message_id: z.string().regex(/^om_[\w-]+$/) }) })
        .safeParse(response)
      if (parsed.success) {
        inbox.state.receipts[parsed.data.data.message_id] = {
          chat: message.chat_id,
          session: job.session,
          at: Date.now()
        }
      }
    }
    job.part = index + 1
    delete job.firstAttempt
    inbox.save()
  }
  if (
    authorized.destination.continuationSession &&
    !job.meetingId &&
    chunks.length &&
    message.sender_type === 'user' &&
    job.prompt
  ) {
    const topics = (inbox.state.topics ??= {})
    const current = topics[job.session] ?? []
    topics[job.session] = [
      ...current.slice(-7),
      { id: message.message_id, text: message.content.slice(0, 500), at: Date.now() }
    ]
  }
  inbox.finish(job)
}
