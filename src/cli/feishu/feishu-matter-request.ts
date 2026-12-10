import type { FeishuJob } from './feishu-inbox'
import type { FeishuMessage } from './feishu-routing'
import type { MatterQuestion } from './feishu-matter-recall'
import type { MentionLine } from './feishu-mention-history'

export type RequestOrigin = {
  message: Omit<FeishuMessage, 'content'>
  history?: MentionLine[]
}

export function matterMessage(job: FeishuJob): FeishuMessage {
  return job.questionRequest === undefined
    ? job.message
    : { ...(job.questionOrigin?.message ?? job.message), content: job.questionRequest }
}

export function restoreMatterRequest(job: FeishuJob, pending: MatterQuestion) {
  job.matterContext = 'selected'
  job.questionRequest = pending.request
  job.questionOrigin = pending.origin
}

export function matterChoice(text: string) {
  return /^(?:第|选)?(\d+|[一二三])(?:个|项|件)?[。！!]?$/u.exec(
    text
      .trim()
      .replace(/^(@\S+\s+)+/u, '')
      .trim()
  )?.[1]
}
