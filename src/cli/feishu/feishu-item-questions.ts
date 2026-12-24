import { createHash, randomUUID } from 'node:crypto'
import { feishuQuestionReference } from '../../shared/feishu-question-reference'
import type {
  FeishuQuestionLine,
  FeishuSourceProof
} from '../../shared/rpc-contract/feishu-question-params'
import type { RuntimeClient } from '../runtime/client'
import { groupConfig } from './feishu-default-groups'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { matterMessage } from './feishu-matter-request'
import { confirmedFeishuMessage } from './feishu-reply'
import {
  feishuEvent,
  routeFingerprint,
  selectFeishuRoute,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'
import { sendFeishuTopicReply } from './feishu-transport'

type Delivery = { attempted: number; receipt?: string; thread?: string; root?: string }
export type FeishuAskSource = {
  requestId?: string
  proof: FeishuSourceProof
  route: string
  policy: string
  botOpenId?: string
  brand: FeishuConfig['brand']
  origin: Omit<FeishuMessage, 'content'>
  expires: number
  sent: Record<string, Delivery>
}

const lifetime = 30 * 86400000
type Client = Pick<RuntimeClient, 'call'>

export function feishuAskInstructions(
  inbox: FeishuInbox,
  job: FeishuJob,
  session: string,
  route: FeishuRoute,
  config: FeishuConfig
) {
  const message = matterMessage(job)
  if (
    (job.questionRequest !== undefined && !job.questionOrigin) ||
    job.meetingId ||
    job.eventKey ||
    job.inviter ||
    job.memberMention ||
    message.sender_type !== 'user' ||
    !route.operators.includes(message.sender_id) ||
    message.chat_id !== route.chat ||
    !['text', 'post', 'image', 'file', 'audio'].includes(message.message_type)
  ) {
    return ''
  }
  const { content: _content, ...origin } = message
  const proof = { secret: randomUUID(), session, sender: message.sender_id }
  const ref = feishuQuestionReference(proof)
  const sources = (inbox.state.askSources ??= {})
  sources[ref] = {
    requestId: job.requestId,
    proof,
    origin,
    botOpenId: config.botOpenId,
    brand: config.brand,
    route: route.session,
    policy: routeFingerprint(route),
    expires: Date.now() + lifetime,
    sent: {}
  }
  job.workerRequest = { reference: ref, session, topic: job.topic, bot: config.botOpenId }
  return `\nFor this request, put decisions the Feishu requester can make in the original conversation on the Item with --status needs-you --feishu-request ${ref} and an --ask for each question. Its prompts and option labels go to everyone in that conversation. Use plain public wording. Keep private information, owner-only decisions, and permission requests in Orca by omitting --feishu-request. Do not repeat the published questions in your final reply.`
}

export function activeFeishuSource(
  config: FeishuConfig,
  inbox: FeishuInbox,
  source: FeishuAskSource
) {
  const route = selectFeishuRoute(groupConfig(config, inbox, source.origin.chat_id), {
    ...source.origin,
    content: ''
  })
  return (
    (!source.botOpenId || source.botOpenId === config.botOpenId) &&
    source.brand === config.brand &&
    source.expires > Date.now() &&
    route &&
    route.session === source.route &&
    (source.proof.session === route.session ||
      inbox.state.threadBindings?.some(
        (binding) =>
          binding.route === source.route &&
          binding.session === source.proof.session &&
          !binding.meeting &&
          (!binding.chat || binding.chat === source.origin.chat_id)
      )) &&
    routeFingerprint(route) === source.policy &&
    route.operators.includes(source.proof.sender) &&
    (!config.defaultGroup ||
      !source.origin.tenant_key ||
      config.defaultGroup.tenantKey === source.origin.tenant_key)
  )
}

export async function publishItemQuestions(
  config: FeishuConfig,
  inbox: FeishuInbox,
  client: Client,
  send = sendFeishuTopicReply
) {
  inbox.assertIdentity(config)
  const sources = inbox.state.askSources ?? {}
  const live: FeishuSourceProof[] = []
  for (const [ref, source] of Object.entries(sources)) {
    if (source.expires <= Date.now()) {
      delete sources[ref]
      inbox.save()
    } else if (activeFeishuSource(config, inbox, source)) {
      live.push(source.proof)
    }
  }
  for (let at = 0; at < live.length; at += 100) {
    const proofs = live.slice(at, at + 100)
    const { result } = await client.call<FeishuQuestionLine[]>('feishu.questions', {
      sources: proofs
    })
    for (const q of result) {
      const source = sources[q.request]
      if (!source || !activeFeishuSource(config, inbox, source)) {
        continue
      }
      const id = `e${q.event}.${q.line + 1}`
      const delivery = source.sent[id] ?? { attempted: Date.now() }
      if (delivery.receipt || Date.now() - delivery.attempted > 55 * 60000) {
        continue
      }
      // Other lines may have taken a network round trip since discovery.
      const current = await client.call<FeishuQuestionLine[]>('feishu.questions', {
        sources: [source.proof]
      })
      if (!current.result.some((row) => row.event === q.event && row.line === q.line)) {
        continue
      }
      source.sent[id] = delivery
      const cmd = `/choose ${id} ${q.options.length ? (q.multi && q.options.length > 1 ? '1,2' : '1') : '你的回答'}`
      const text = [
        q.prompt,
        ...q.options.map((o, i) => `${i + 1}. ${o}`),
        `请原提问人在此话题回复（示例）：${cmd}`
      ].join('\n')
      inbox.save()
      const key = createHash('sha256').update(`${q.request}/${id}`).digest('hex').slice(0, 40)
      try {
        const sent = await send(
          config.profile,
          source.origin.message_id,
          source.origin.chat_type === 'group',
          text,
          key
        )
        const receipt = confirmedFeishuMessage(source.origin.chat_id, sent)
        if (
          (receipt.parent_id && receipt.parent_id !== source.origin.message_id) ||
          (receipt.thread_id &&
            source.origin.thread_id &&
            receipt.thread_id !== source.origin.thread_id) ||
          (receipt.root_id && source.origin.root_id && receipt.root_id !== source.origin.root_id)
        ) {
          throw new Error('Unexpected Feishu question destination.')
        }
        Object.assign(delivery, {
          receipt: receipt.message_id,
          thread: receipt.thread_id,
          root: receipt.root_id
        })
        inbox.save()
      } catch {
        console.error(`Feishu could not confirm question delivery (${id}).`)
      }
    }
  }
}

const choiceCommand = /^\/choose(?:\s|$)/i
function words(message: FeishuMessage) {
  return message.content.replace(/^(@\S+\s+)+/u, '').trim()
}

// Consume the command even when stale, malformed or from a bystander: it must never become agent input.
export function itemChoice(config: FeishuConfig, inbox: FeishuInbox, raw: unknown) {
  const parsed = feishuEvent.safeParse(raw)
  if (!parsed.success || !choiceCommand.test(words(parsed.data))) {
    return undefined
  }
  const msg = parsed.data
  const match = /^\/choose\s+(e([1-9]\d*)\.([1-5]))\s+(.{1,1000})$/iu.exec(words(msg))
  const route = selectFeishuRoute(config, msg)
  if (
    !match ||
    !route ||
    msg.sender_type !== 'user' ||
    msg.message_type !== 'text' ||
    msg.sender_id === config.botOpenId ||
    (config.defaultGroup && msg.tenant_key && config.defaultGroup.tenantKey !== msg.tenant_key)
  ) {
    return null
  }
  for (const source of Object.values(inbox.state.askSources ?? {})) {
    const sent = source.sent[match[1]!]
    if (
      !sent ||
      msg.chat_id !== source.origin.chat_id ||
      msg.chat_type !== source.origin.chat_type ||
      msg.sender_id !== source.proof.sender ||
      route.session !== source.route ||
      !activeFeishuSource(config, inbox, source)
    ) {
      continue
    }
    if (msg.chat_type === 'group') {
      const thread = sent.thread || source.origin.thread_id
      const root = sent.root || source.origin.root_id || source.origin.message_id
      if (
        (msg.thread_id && thread && msg.thread_id !== thread) ||
        (msg.root_id && msg.root_id !== root) ||
        !(
          (sent.receipt && msg.reply_to === sent.receipt) ||
          msg.root_id === root ||
          (thread && msg.thread_id === thread)
        )
      ) {
        continue
      }
    }
    return {
      message: msg,
      route,
      answer: {
        source: source.proof,
        event: Number(match[2]),
        line: Number(match[3]) - 1,
        message: msg.message_id,
        answer: match[4]!.trim()
      }
    }
  }
  return null
}

export function itemChoiceJob(message: FeishuMessage, session: string): FeishuJob {
  return {
    itemChoice: true,
    message,
    session,
    requestId: randomUUID(),
    received: Date.now(),
    phase: 'received'
  }
}

export async function deliverItemChoice(
  config: FeishuConfig,
  inbox: FeishuInbox,
  job: FeishuJob,
  client: Client
) {
  const choice = itemChoice(config, inbox, job.message)
  if (choice && choice.route.session === job.session) {
    await client.call('feishu.answerQuestion', choice.answer)
  }
  inbox.finish(job, false)
}
