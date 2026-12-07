import { DEFAULT_FEISHU_QUEUED_MENTION_TEXT } from '../../shared/feishu-message-text'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { confirmedMessage } from './feishu-reply'
import {
  routeFeishuMessage,
  routeFingerprint,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'
import { matchingTopics } from './feishu-topics'
import { sendFeishuReply } from './feishu-transport'

const noticeSlots = new PrioritySemaphore(4)

export function hasActiveFeishuTurn(job: FeishuJob) {
  return (
    job.phase === 'sending' ||
    job.phase === 'waiting' ||
    (job.phase === 'received' &&
      (job.minutes?.phase === 'sending' || job.minutes?.phase === 'waiting'))
  )
}

export function blockingFeishuTurn(inbox: FeishuInbox, route: FeishuRoute, message: FeishuMessage) {
  const topics = route.autoTopics ? matchingTopics(inbox, route.session, message) : []
  if (route.autoTopics && (topics.length !== 1 || !topics[0]?.session)) {
    return
  }
  const policy = routeFingerprint(route)
  return inbox.state.jobs.find(
    (job) =>
      job.session === route.session &&
      (!job.policy || job.policy === policy) &&
      job.topic === topics[0]?.id &&
      hasActiveFeishuTurn(job)
  )
}

export async function deliverQueuedMention(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  signal: AbortSignal,
  reply = sendFeishuReply
) {
  const { message } = job
  const route = routeFeishuMessage(config, message, inbox.followed)?.destination
  if (!job.queuedBehind || !route || routeFingerprint(route) !== job.policy) {
    return
  }
  const key = createHash('sha256').update(`${job.requestId}/queued`).digest('hex').slice(0, 40)
  let backoff = 1000
  while (!signal.aborted) {
    const release = await noticeSlots.acquire(0, signal)
    try {
      if (
        Date.now() - job.received >= 55 * 60_000 ||
        blockingFeishuTurn(inbox, route, message)?.requestId !== job.queuedBehind
      ) {
        break
      }
      const result = await reply(
        config.profile,
        message.message_id,
        message.chat_type === 'group',
        job.queuedMentionText ?? DEFAULT_FEISHU_QUEUED_MENTION_TEXT,
        key
      )
      confirmedMessage(job, result)
      break
    } catch {
      // An unconfirmed send can only be retried with its original key.
    } finally {
      release()
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
    backoff = Math.min(5000, backoff * 2)
  }
  if (!signal.aborted) {
    delete job.queuedBehind
    inbox.save()
  }
}
