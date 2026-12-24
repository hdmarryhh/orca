import { DEFAULT_FEISHU_QUEUED_MENTION_TEXT } from '../../shared/feishu-message-text'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { groupConfig, sharingDomain } from './feishu-default-groups'
import { confirmedMessage } from './feishu-reply'
import {
  memberMentionSession,
  routeFeishuMessage,
  routeFingerprint,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'
import { matchingTopics } from './feishu-topics'
import { textEditRequest } from './feishu-text-request'
import { sendFeishuReply, sendFeishuTopicReply } from './feishu-transport'

const queues = new WeakMap<FeishuInbox, PrioritySemaphore>()

function hasActiveFeishuTurn(job: FeishuJob) {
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

function nextStep({ message, memberMention }: FeishuJob) {
  const words = message.content
    .trim()
    .replace(/^(?:@[^\s]+(?:\s+|$))+/u, '')
    .trim()
  if (words.startsWith('/')) {
    return memberMention ? '先确认这个命令需要哪些权限' : '先核对命令和参数'
  }
  if (message.message_type === 'image') {
    return memberMention ? '先看这张图附带的群聊上下文' : '先查看图片和相关说明'
  }
  const request = words.replace(/^(?:请|麻烦|帮我|帮忙|你能|能否|能不能|可以)*/u, '')
  const title = /《([^《》\n<>@]{1,24})》/u.exec(request)?.[0]
  const edit = textEditRequest(words)
  if (edit) {
    return edit.nextStep
  }
  if (/^(?:比较|对比|区分)|(?:有什么区别|有何不同)[？?。]?$/u.test(request)) {
    return '先看要比较的对象，再梳理差异'
  }
  if (/^(?:跟进|追踪)/u.test(request)) {
    return '先看你提到的进展，梳理下一步'
  }
  if (/^(?:查|找|核实|核对|确认|回顾)/u.test(request)) {
    return title ? `先核对你问到的${title}和相关说明` : '先核对你提到的内容'
  }
  if (/(?:是什么|属于哪|是哪个)/u.test(request)) {
    return title ? `先看${title}的相关说明，再回答你的问题` : '先确认你问的对象，再看相关说明'
  }
  if (/[?？]$|^(?:为什么|怎么|如何|什么)/u.test(words)) {
    return '先看你的问题和相关上下文，再回答'
  }
  if (memberMention) {
    return '先看这条消息和本群的相关讨论'
  }
  return title ? `先看你提到的${title}和相关说明` : '先核对这条消息涉及的事项，再查相关记录'
}

export function mentionNoticeText(job: FeishuJob, queued: boolean, custom?: string) {
  if (queued && custom) {
    return custom
  }
  const receipt = queued ? `${DEFAULT_FEISHU_QUEUED_MENTION_TEXT}轮到后我会` : '收到，我会'
  return `${receipt}${nextStep(job)}。`
}

export async function deliverMentionNotice(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  signal: AbortSignal,
  reply?: typeof sendFeishuReply
) {
  const { message } = job
  const admitted = routeFeishuMessage(config, message, inbox.followed)
  const route = admitted?.destination
  const notice = job.mentionNotice
  if (
    (!notice && !job.queuedBehind) ||
    !route ||
    routeFingerprint(route) !== job.policy ||
    (job.sharingDomain && job.sharingDomain !== sharingDomain(config, inbox, route, message)) ||
    !!job.memberMention !== !!admitted.memberMention ||
    job.session !== (job.memberMention ? memberMentionSession(config, route) : route.session)
  ) {
    return
  }
  const key = createHash('sha256').update(`${job.requestId}/queued`).digest('hex').slice(0, 40)
  const noticeSlots = queues.get(inbox) ?? new PrioritySemaphore(4)
  queues.set(inbox, noticeSlots)
  let attempts = 0
  let backoff = 1000
  while (!signal.aborted) {
    const release = await noticeSlots.acquire(0, signal)
    try {
      if (
        Date.now() - job.received >= 55 * 60_000 ||
        (!notice && blockingFeishuTurn(inbox, route, message)?.requestId !== job.queuedBehind)
      ) {
        break
      }
      const threaded = notice
        ? !!(message.thread_id || message.root_id || route.thread)
        : message.chat_type === 'group'
      const send = reply ?? (notice && threaded ? sendFeishuTopicReply : sendFeishuReply)
      // Keep the original payload for an unconfirmed send, including across a restart.
      job.attemptedNotice ??= notice ?? job.queuedMentionText ?? '正在处理别的消息，请稍等。'
      const result = await send(
        config.profile,
        message.message_id,
        threaded,
        job.attemptedNotice,
        key
      )
      job.mentionReceipt = confirmedMessage(job, result).message_id
      break
    } catch {
      if (notice && ++attempts >= 2) {
        console.error('Feishu mention notice unconfirmed; continuing with the request.')
        break
      }
    } finally {
      release()
    }
    await delay(backoff, undefined, { signal }).catch(() => {})
    backoff = Math.min(5000, backoff * 2)
  }
  if (!signal.aborted) {
    delete job.mentionNotice
    delete job.queuedBehind
    inbox.save()
  }
}

export function createMentionNotices(
  config: FeishuConfig,
  inbox: FeishuInbox,
  signal: AbortSignal
) {
  const notices = new Map<FeishuJob, Promise<void>>()
  // A restored turn may already have finished while the listener was offline.
  const unverified = new Set(
    inbox.state.jobs.filter(hasActiveFeishuTurn).map((job) => job.requestId)
  )
  const notify = (job?: FeishuJob) => {
    if (!job || (!job.mentionNotice && (!job.queuedBehind || unverified.has(job.queuedBehind)))) {
      return undefined
    }
    const pending = notices.get(job)
    if (pending) {
      return pending
    }
    const task = deliverMentionNotice(
      groupConfig(config, inbox, job.message.chat_id),
      inbox,
      job,
      signal
    )
      .catch((error) => console.error('Feishu mention notice:', error.message))
      .finally(() => notices.delete(job))
    notices.set(job, task)
    return task
  }
  const resumeNotices = (previous: FeishuJob) => {
    if (unverified.delete(previous.requestId) && hasActiveFeishuTurn(previous)) {
      for (const job of inbox.state.jobs) {
        if (job.queuedBehind === previous.requestId) {
          notify(job)
        }
      }
    }
  }
  for (const job of inbox.state.jobs) {
    if (job.mentionNotice) {
      void notify(job)
    }
  }
  return { notify, resumeNotices, pending: notices }
}
