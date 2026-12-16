import { z } from 'zod'
import { FEISHU_ROUTING_BYTES } from '../../shared/feishu-message-text'
import type { FeishuJob, FeishuInbox } from './feishu-inbox'
import type { FeishuConfig } from './feishu-routing'
import { readMentionHistory, type MentionLine } from './feishu-mention-history'
export function excerpt(text: string, limit: number) {
  return text.length <= limit
    ? text
    : `${text.slice(0, limit / 2 - 2)} … ${text.slice(-limit / 2 + 1)}`
}

export function fitGroupPrompt(
  protocol: string,
  snapshot: { recent: unknown[]; topics: unknown[]; message: { text: string } },
  keep = 0
) {
  const render = () => `${protocol}\n${JSON.stringify(snapshot)}`
  while (Buffer.byteLength(render()) > FEISHU_ROUTING_BYTES && snapshot.recent.length > keep) {
    snapshot.recent.shift()
  }
  while (Buffer.byteLength(render()) > FEISHU_ROUTING_BYTES && snapshot.topics.length) {
    snapshot.topics.pop()
  }
  while (Buffer.byteLength(render()) > FEISHU_ROUTING_BYTES && snapshot.message.text.length > 20) {
    snapshot.message.text = excerpt(
      snapshot.message.text,
      Math.floor(snapshot.message.text.length / 2)
    )
  }
  if (Buffer.byteLength(render()) > FEISHU_ROUTING_BYTES) {
    throw new Error('Feishu routing metadata exceeds the input budget.')
  }
  return render()
}

function routeWithMentionHistory(job: FeishuJob, lines: MentionLine[]) {
  if (!job.boundedDecision || job.classification?.phase !== 'new') {
    return
  }
  const prompt = job.classification.prompt
  const split = prompt.indexOf('\n')
  const snapshot = z
    .looseObject({
      recent: z.array(z.unknown()),
      topics: z.array(z.unknown()),
      message: z.looseObject({ text: z.string() })
    })
    .parse(JSON.parse(prompt.slice(split + 1)))
  snapshot.recent = lines
    .map((line) => ({
      relation: line.relation,
      sender: line.speaker,
      text: excerpt(line.text, 90),
      images: line.images.length || undefined
    }))
    .toReversed()
  const protocol = `${prompt.slice(0, split)} Recent rows are background, trigger is the operator. A request about an identifiable post can start a NEW matter.`
  job.classification.prompt = fitGroupPrompt(protocol, snapshot, Math.min(2, lines.length))
  job.topicOptions = job.topicOptions?.slice(0, snapshot.topics.length)
}

export async function prepareMentionHistory(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob
) {
  const { message } = job
  if (
    job.phase === 'received' &&
    !job.prompt &&
    job.questionRequest === undefined &&
    !job.mentionHistory &&
    (!job.classification || ['new', 'accepted'].includes(job.classification.phase)) &&
    message.chat_type === 'group' &&
    message.sender_type === 'user' &&
    !job.eventKey &&
    !job.meetingId &&
    message.mentions?.some((m) => m.id === config.botOpenId) &&
    !/^(@\S+\s+)*\//u.test(message.content.trim())
  ) {
    job.mentionHistory = await readMentionHistory(config, message, job.received)
    routeWithMentionHistory(job, job.mentionHistory)
    inbox.save()
  }
}
