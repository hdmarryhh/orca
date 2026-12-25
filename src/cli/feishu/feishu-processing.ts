import { replyTarget } from './feishu-matter-request'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { routeFingerprint, type FeishuConfig } from './feishu-routing'
import { larkRequest, sendFeishuReply } from './feishu-transport'

export type Processing = {
  started: number
  reaction?: string
  notice?: string
  attempted?: number
  noticeText?: string
  failed?: boolean
}
const reaction = z.object({ reaction_id: z.string().min(1) })

export async function startProcessing(profile: string, inbox: FeishuInbox, job: FeishuJob) {
  if (job.processing) {
    return
  }
  job.processing = { started: Date.now() }
  inbox.save()
  try {
    const raw = await addReaction(profile, replyTarget(job).message_id, 'Typing')
    const id = z.object({ data: reaction }).safeParse(raw)
    job.processing.reaction = id.success
      ? id.data.data.reaction_id
      : z.object({ data: z.object({ data: reaction }) }).parse(raw).data.data.reaction_id
    inbox.save()
  } catch {
    /* Status is best effort. */
  }
}

function addReaction(profile: string, message: string, emoji: string) {
  return larkRequest(profile, [
    'im',
    'reactions',
    'create',
    '--message-id',
    message,
    '--data',
    JSON.stringify({ reaction_type: { emoji_type: emoji } })
  ])
}

export async function processingNotice(profile: string, inbox: FeishuInbox, job: FeishuJob) {
  const status = job.processing
  if (
    !status ||
    status.notice ||
    Date.now() - status.started < 180000 ||
    (status.attempted && Date.now() - status.attempted > 55 * 60000)
  ) {
    return
  }
  if (!status.attempted && /\p{Script=Han}/u.test(job.questionRequest ?? job.message.content)) {
    status.noticeText = '正在等待这条请求的处理结果。'
  }
  status.attempted ??= Date.now()
  inbox.save()
  try {
    const key = createHash('sha256')
      .update(`${job.requestId}/processing`)
      .digest('hex')
      .slice(0, 40)
    const target = replyTarget(job)
    const raw = await sendFeishuReply(
      profile,
      target.message_id,
      target.chat_type === 'group' &&
        (!!target.thread_id || !job.groupReply || job.questionRequest !== undefined),
      status.noticeText ?? 'Orca is still working on this request.',
      key
    )
    status.notice = z
      .object({
        data: z.object({
          message_id: z.string().regex(/^om_[\w-]+$/),
          chat_id: z.literal(job.message.chat_id).optional()
        })
      })
      .parse(raw).data.message_id
    inbox.save()
  } catch {
    /* Retry with the original delivery key. */
  }
}

export type StatusCleanup = { message: string; session: string; policy: string; status: Processing }

async function clearStatus(profile: string, pending: StatusCleanup) {
  const { status, message } = pending
  if (status.notice) {
    try {
      await larkRequest(profile, [
        'im',
        'messages',
        'delete',
        '--message-id',
        status.notice,
        '--yes'
      ])
      delete status.notice
    } catch {
      /* Keep the receipt for another cleanup attempt. */
    }
  }
  if (status.reaction) {
    try {
      await larkRequest(profile, [
        'im',
        'reactions',
        'delete',
        '--message-id',
        message,
        '--reaction-id',
        status.reaction
      ])
      delete status.reaction
      if (status.failed) {
        await addReaction(profile, message, 'CrossMark')
      }
    } catch {
      /* Preserve an unconfirmed removal. */
    }
  }
}
export async function retryStatusCleanup(config: FeishuConfig, inbox: FeishuInbox) {
  const queue = inbox.state.statusCleanup
  if (!queue) {
    return
  }
  for (let index = queue.length - 1; index >= 0; index--) {
    const pending = queue[index]!
    const route = config.routes.find((r) => r.session === pending.session)
    if (
      !route?.processingStatus ||
      routeFingerprint(route) !== pending.policy ||
      Date.now() - pending.status.started > 86400000
    ) {
      continue
    }
    await clearStatus(config.profile, pending)
    if (!pending.status.notice && !pending.status.reaction) {
      queue.splice(queue.indexOf(pending), 1)
    }
    inbox.save()
  }
}
export async function endProcessing(profile: string, inbox: FeishuInbox, job: FeishuJob) {
  const status = job.processing
  if (!status || !job.policy) {
    return
  }
  if (status.attempted && !status.notice) {
    await processingNotice(profile, inbox, job)
  }
  const pending = {
    message: replyTarget(job).message_id,
    session: job.session,
    policy: job.policy,
    status
  }
  delete job.processing
  const cleanup = (inbox.state.statusCleanup ??= [])
  cleanup.push(pending)
  inbox.save()
  await clearStatus(profile, pending)
  if (!pending.status.notice && !pending.status.reaction) {
    cleanup.splice(cleanup.indexOf(pending), 1)
  }
  inbox.save()
}
