import { replyTarget } from './feishu-matter-request'
import { readHistoryBody } from './feishu-history-message'
import { readHistoryPage } from './feishu-mention-history'
import { mentionNoticeText } from './feishu-queued-mention'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import type { FeishuConfig } from './feishu-routing'

// Only an exact parent and the configured bot can attest to an out-of-band delivery.
async function nativeRequestReply(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  expected?: string
) {
  const { processing } = job
  const strict =
    job.memberFeedbackTarget || job.workerReply?.final || job.questionRequest !== undefined
  const message = replyTarget(job)
  const ignored = new Set([
    job.attemptedNotice,
    job.mentionNotice,
    job.queuedMentionText,
    config.queuedMentionText,
    mentionNoticeText(job, false),
    mentionNoticeText(job, true),
    '正在处理别的消息，请稍等。',
    'Orca is still working on this request.',
    '正在等待这条请求的处理结果。'
  ])
  const read = (suffix: string, params?: Record<string, unknown>) =>
    readHistoryPage(config.profile, strict ? 'throw' : 'empty', suffix, params)
  let thread = message.thread_id
  if (!thread && message.chat_type === 'group') {
    const origin = (await read(`/${message.message_id}`)).rows.find(
      (row) => row.message_id === message.message_id && row.chat_id === message.chat_id
    )
    thread = origin?.thread_id
  }
  const since = Number(message.create_time) || job.received
  const containers = thread ? [thread] : [message.chat_id]
  // A group root can have ordinary replies as well as replies inside its new thread.
  if (thread && !message.thread_id) {
    containers.push(message.chat_id)
  }
  for (const container of containers) {
    let cursor: string | undefined
    const visited = new Set<string>()
    for (let page = 0; strict || page < 3; page++) {
      const { rows, next } = await read('', {
        container_id_type: container === thread ? 'thread' : 'chat',
        container_id: container,
        with_sender_name: true,
        sort_type: 'ByCreateTimeDesc',
        page_size: 50,
        ...(container === thread ? {} : { start_time: String(Math.floor(since / 1000)) }),
        ...(cursor ? { page_token: cursor } : {})
      })
      for (const row of rows) {
        if (
          row.chat_id !== message.chat_id ||
          row.parent_id !== message.message_id ||
          row.deleted !== false ||
          (message.thread_id && row.thread_id !== message.thread_id) ||
          (message.root_id && row.root_id && row.root_id !== message.root_id) ||
          !['app', 'bot'].includes(row.sender.sender_type) ||
          (row.sender.open_bot_id ?? row.sender.id) !== config.botOpenId ||
          row.message_id === processing?.notice ||
          row.message_id === job.mentionReceipt ||
          (!job.memberFeedbackTarget &&
            inbox.receipt(row.message_id, message.chat_id, job.session)?.sentTo)
        ) {
          continue
        }
        const body = readHistoryBody(row)
        const text = body?.text.trim()
        if (text && !ignored.has(text) && (expected === undefined || text === expected.trim())) {
          return { id: row.message_id, type: row.msg_type, text: body?.text }
        }
        if (
          expected === undefined &&
          ['file', 'audio', 'media', 'interactive', 'image'].includes(row.msg_type)
        ) {
          return { id: row.message_id, type: row.msg_type }
        }
      }
      if (!next || rows.some((row) => row.message_id === message.message_id)) {
        break
      }
      if (visited.has(next)) {
        if (strict) {
          throw new Error('Feishu returned a repeated cursor while checking for a member reply.')
        }
        break
      }
      visited.add(next)
      cursor = next
    }
  }
  return undefined
}

export async function reconcileQueuedReply(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob
) {
  inbox.assertIdentity(config)
  if (
    job.checkExistingReply &&
    !job.nativeReply &&
    (!job.firstAttempt ||
      job.memberFeedbackTarget ||
      job.workerReply?.final ||
      job.questionRequest !== undefined) &&
    !job.part
  ) {
    const existing = await nativeRequestReply(
      config,
      inbox,
      job,
      job.deliveryNotice || job.memberFeedbackTarget ? undefined : job.replies?.join('')
    )
    if (existing) {
      job.nativeReply = existing.id
      if (job.memberClarification?.invitation) {
        job.memberClarification.existingReply = { type: existing.type, text: existing.text }
      }
      job.replies = []
      delete job.deliveryNotice
      inbox.save()
    }
  }
}
