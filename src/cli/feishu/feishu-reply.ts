import { matterMessage } from './feishu-matter-request'
import { FEISHU_REPLY_CHUNK_BYTES } from '../../shared/feishu-message-text'
import { questionKey, updateMatterCard } from './feishu-matter-recall'
import { rememberGroupLine, usesGroupContext } from './feishu-group-context'
import { feishuMembers } from './feishu-members'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { larkRequest, sendFeishuReply, sendFeishuTopicReply } from './feishu-transport'
import type { FeishuConfig, FeishuRoute } from './feishu-routing'
import type { FeishuJob, FeishuInbox } from './feishu-inbox'

export function confirmedFeishuMessage(chat: string, result: unknown) {
  const message = z.object({
    message_id: z.string().regex(/^om_[\w-]+$/),
    chat_id: z.literal(chat).optional(),
    root_id: z.string().optional(),
    thread_id: z.string().optional(),
    parent_id: z.string().optional()
  })
  const parsed = z.object({ data: message }).safeParse(result)
  const receipt = parsed.success
    ? parsed.data
    : z.object({ data: z.object({ data: message }) }).parse(result).data
  return receipt.data
}

export function confirmedMessage(job: FeishuJob, result: unknown) {
  const receipt = confirmedFeishuMessage(job.message.chat_id, result)
  if (!job.meetingId && !job.inviter) {
    const target = job.workerReply?.final ? matterMessage(job) : job.message
    if (
      (receipt.parent_id && receipt.parent_id !== target.message_id) ||
      (receipt.thread_id && target.thread_id && receipt.thread_id !== target.thread_id) ||
      (receipt.root_id && target.root_id && receipt.root_id !== target.root_id)
    ) {
      throw new Error('Feishu reply receipt has a different destination.')
    }
  }
  if (job.meetingId && !job.liveUntil) {
    job.published ??= receipt.message_id
  }
  return receipt
}

async function sendMeetingPost(config: FeishuConfig, job: FeishuJob, text: string, key: string) {
  const members = await feishuMembers(config.profile, job.message.chat_id)
  const owners = (job.mentions ?? []).filter((id) => members.has(id))
  const blocks = [[{ tag: 'text', text }], owners.map((user_id) => ({ tag: 'at', user_id }))]
  return larkRequest(
    config.profile,
    [
      'im',
      '+messages-reply',
      '--message-id',
      job.message.message_id,
      '--reply-in-thread',
      '--idempotency-key',
      key,
      '--msg-type',
      'post',
      '--content',
      '-'
    ],
    JSON.stringify({ en_us: { content: blocks.filter((r) => r.length) } })
  )
}

export async function publishFeishuReply(
  config: FeishuConfig,
  route: FeishuRoute,
  inbox: FeishuInbox,
  job: FeishuJob,
  reply?: typeof sendFeishuReply
) {
  const { requestId } = job
  const message = job.workerReply?.final ? matterMessage(job) : job.message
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
    const key = createHash('sha256')
      .update(job.workerReply?.final ? `${requestId}/final/${index}` : `${requestId}/${index}`)
      .digest('hex')
      .slice(0, 40)
    if (job.liveUntil && job.meetingId) {
      if (
        Date.now() > job.liveUntil ||
        inbox.state.meetings.find((m) => m.id === job.meetingId)?.ended
      ) {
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
      const meeting = inbox.state.meetings.find((m) => m.id === job.meetingId)
      if (meeting && job.liveSpeaker) {
        meeting.lastReply = { speaker: job.liveSpeaker, at: Date.now() }
      }
    } else if (job.inviter) {
      const result = await larkRequest(
        config.profile,
        ['im', '+messages-send', '--user-id', job.inviter, '--idempotency-key', key, '--text', '-'],
        chunks[index]!
      )
      const receipt = confirmedMessage(job, result)
      if (
        message.message_type === 'meeting_invitation' &&
        !job.meetingId &&
        receipt.chat_id === message.chat_id
      ) {
        const meeting = inbox.state.meetings.find((m) => m.origin.message_id === message.message_id)
        if (meeting) {
          meeting.origin = { ...message, message_id: receipt.message_id, message_type: 'text' }
        }
      }
    } else {
      const threaded =
        message.chat_type === 'group' &&
        (!!message.thread_id || !job.groupReply || !!job.workerReply?.final)
      const response =
        index === 0 && job.mentions?.length
          ? await sendMeetingPost(config, job, chunks[index]!, key)
          : await (reply ?? (threaded ? sendFeishuTopicReply : sendFeishuReply))(
              config.profile,
              message.message_id,
              threaded,
              chunks[index]!,
              key
            )
      const receipt = confirmedMessage(job, response)
      if (job.workerReply?.final && index === chunks.length - 1) {
        job.workerReply.receipt = receipt.message_id
      }
      const memberReply = job.memberMention || !!job.memberFeedbackTarget
      if (job.memberFeedbackTarget) {
        job.nativeReply = receipt.message_id
      }
      if (
        message.chat_type === 'group' &&
        !memberReply &&
        !job.deliveryNotice &&
        usesGroupContext(route) &&
        !job.meetingId &&
        !job.eventKey &&
        message.sender_type === 'user' &&
        job.policy
      ) {
        rememberGroupLine(inbox, job.session, job.policy, {
          id: receipt.message_id,
          sender: config.botOpenId,
          replyTo: message.message_id,
          at: Date.now(),
          thread: threaded
            ? receipt.thread_id || message.thread_id || message.root_id || message.message_id
            : undefined,
          text: chunks[index]!,
          topic: job.topic
        })
      }
      if (job.clarifying) {
        const { content, ...metadata } = matterMessage(job)
        const questions = (inbox.state.questions ??= {})
        for (const [key, q] of Object.entries(questions)) {
          if (q.expires < Date.now()) {
            delete questions[key]
          }
        }
        questions[questionKey(job.session, message)] = {
          route: job.session,
          chat: message.chat_id,
          operator: message.sender_id,
          policy: job.policy ?? '',
          request: content,
          origin: job.questionOrigin ?? { message: metadata, history: job.mentionHistory },
          options: job.questionOptions ?? job.topicOptions ?? [],
          receipt: receipt.message_id,
          askedAt: Date.now(),
          thread: receipt.thread_id || message.thread_id,
          expires: Date.now() + 30 * 60_000,
          missingSession: job.missingSession
        }
        inbox.recordReply(receipt.message_id, {
          chat: message.chat_id,
          session: job.session,
          at: Date.now(),
          sentTo: message.chat_type,
          linked: false
        })
        job.part = index + 1
        inbox.save()
        continue
      }
      const topic = inbox.state.threadBindings?.find(
        (t) => t.id === job.topic && t.route === job.session
      )
      if (topic && !job.deliveryNotice) {
        topic.answered = true
        topic.chat ??= message.chat_id
        topic.operator ??= message.sender_id
        topic.updated = Math.max(topic.updated, Date.now())
        topic.botReplies = [...new Set([...(topic.botReplies ?? []), receipt.message_id])]
        if (!topic.meeting && message.sender_type === 'user') {
          const request = matterMessage(job)
          updateMatterCard(topic, request.content, chunks[index]!)
          if (config.defaultGroup?.shareContext) {
            const exchange = {
              request: request.content.slice(0, 600),
              answer: chunks
                .slice(0, index + 1)
                .join('')
                .slice(0, 1200),
              message: request.message_id,
              reply: receipt.message_id
            }
            topic.exchanges = [
              ...(topic.exchanges ?? []).filter((e) => e.message !== request.message_id).slice(-7),
              exchange
            ]
          }
        }
        topic.aliases = [
          ...new Set([
            ...topic.aliases,
            receipt.message_id,
            ...(receipt.thread_id ? [receipt.thread_id] : [])
          ])
        ]
      }
      inbox.recordReply(receipt.message_id, {
        sentTo: message.chat_type,
        requestId,
        linked: memberReply || job.deliveryNotice ? false : undefined,
        thread: receipt.thread_id || message.thread_id || message.root_id || message.message_id,
        root: receipt.root_id || message.root_id,
        chat: message.chat_id,
        session: job.session,
        at: Date.now()
      })
    }
    job.part = index + 1
    delete job.firstAttempt
    inbox.save()
  }
  if (job.published) {
    for (const task of inbox.state.followUps.filter(
      (r) => r.waitForPublication === job.requestId
    )) {
      task.anchor = job.published
      delete task.waitForPublication
    }
  }
}

export function queueReply(inbox: FeishuInbox, job: FeishuJob, text: string): void {
  job.phase = 'replying'
  job.replies = splitFeishuReply(text)
  job.part = 0
  inbox.save()
}

export function splitFeishuReply(text: string): string[] {
  const parts: string[] = []
  let chunk = ''
  let bytes = 0
  for (const character of text) {
    const size = Buffer.byteLength(character)
    if (bytes + size > FEISHU_REPLY_CHUNK_BYTES) {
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
