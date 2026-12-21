import { busyMatterIds, matterColdAt } from '../../shared/feishu-matter-activity'
import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { sharedMatterSource } from './feishu-default-groups'
import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
import { mergeMatterSends, type TopicBinding } from './feishu-topics'
import { matterChoice, restoreMatterRequest, type RequestOrigin } from './feishu-matter-request'

export type MatterCard = {
  name: string
  aliases: string[]
  entities: string[]
  decisions: string[]
  todos: string[]
}

export type MatterJob = {
  matterContext?: 'selected' | 'history'
  matterOptions?: string[]
  sharedMatter?: string
  boundedDecision?: boolean
  decisionStarted?: number
  questionOptions?: string[]
  questionRequest?: string
  questionOrigin?: RequestOrigin
  recreationSummary?: string
  missingSession?: string
}

export type MatterQuestion = {
  chat: string
  operator: string
  route: string
  policy: string
  receipt: string
  askedAt?: number
  thread?: string
  expires: number
  request: string
  origin?: RequestOrigin
  options: string[]
  missingSession?: string
}

const stop = new Set(
  'hal orca 麻烦 帮我 请问 之前 上次 那个 这个 事情 事项 进展 进度 怎么样 如何 继续 现在 后来 确认 请帮 看看 可以 已经 一下 那件 项目 还有 有没有 结果 新建 名称 回复 只需 今天 昨天 明天 时间 问题 那件事 什么 哪里 了吗 在吗 我们 他们 你们 工作'.split(
    ' '
  )
)
const normalize = (s: string) => s.normalize('NFKC').toLowerCase()
const compact = (s: string) =>
  s
    .replace(/<at\b[^>]*>[\s\S]*?<\/at>|@\S+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 100)
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

export function matterWords(s: string) {
  return [
    ...new Set(
      Array.from(segmenter.segment(normalize(s)), ({ segment, isWordLike }) =>
        isWordLike && segment.length >= 2 && !stop.has(segment) ? segment : ''
      ).filter(Boolean)
    )
  ]
}

function union(old: string[], next: string[], limit: number) {
  return [...new Set([...old, ...next].filter(Boolean))].slice(-limit)
}

export function updateMatterCard(topic: TopicBinding, request: string, reply: string) {
  const title = compact(topic.title)
  const card = topic.card ?? { name: title, aliases: [], entities: [], decisions: [], todos: [] }
  const source = `${request.slice(0, 1600)}\n${reply.slice(0, 1600)}`
  const names = Array.from(
    source.matchAll(
      /[《「【“]([^》」】”\n]{2,40})[》」】”]|(?:名为|叫作|命名为|事项名[：:])\s*([^。，\n；]{2,40})/gu
    ),
    (m) => (m[1] ?? m[2]!).trim()
  )
  const lines = source.split(/[。；;\n]/u).map(compact)
  topic.card = {
    name: topic.card?.name ?? names[0] ?? title,
    aliases: union(card.aliases, names, 6),
    entities: union(card.entities, matterWords(request.slice(0, 400)), 18),
    decisions: union(
      card.decisions,
      lines.filter((l) =>
        /确定|决定|已定|采用|定为|选用|同意|已完成|确认(?:为|采用)|decided|agreed/i.test(l)
      ),
      4
    ),
    todos: union(
      card.todos,
      lines.filter((l) => /待办|还需|下一步|待确认|尚待|需要|todo|pending/i.test(l)),
      4
    )
  }
}

export function cardText(t: TopicBinding) {
  const c = t.card
  return c
    ? [...new Set([c.name, ...c.aliases, ...c.entities, ...c.decisions, ...c.todos])].join(' · ')
    : t.title
}

export function matterAvailable(t: TopicBinding, route: FeishuRoute, message: FeishuMessage) {
  return (
    message.chat_id === route.chat &&
    route.operators.includes(message.sender_id) &&
    t.route === route.session &&
    (!t.chat || t.chat === message.chat_id) &&
    !t.meeting &&
    t.answered &&
    t.operator &&
    route.operators.includes(t.operator)
  )
}

export function busyMatters(inbox: FeishuInbox, route: FeishuRoute) {
  mergeMatterSends(inbox)
  return busyMatterIds(inbox.state, route.session, route.chat)
}

export function coldMatter(t: TopicBinding, now: number, busy: Set<string>) {
  const deadline = matterColdAt(t.updated, busy.has(t.id))
  return deadline !== null && now >= deadline
}

export function logMatterDecision(
  job: FeishuJob,
  basis: string,
  cold = 0,
  providerInputTokens?: number,
  modelLabel?: string
) {
  console.info(
    'Feishu routing',
    JSON.stringify({
      request: job.requestId,
      basis,
      active: job.topicOptions?.length ?? 0,
      cold,
      inputBytes: job.classification ? Buffer.byteLength(job.classification.prompt) : 0,
      providerInputTokens,
      modelLabel,
      latencyMs: Math.max(0, Date.now() - (job.decisionStarted ?? job.received))
    })
  )
}

export function questionKey(route: string, message: FeishuMessage) {
  return JSON.stringify([route, message.chat_id, message.sender_id])
}

export function currentQuestion(
  inbox: FeishuInbox,
  job: Pick<FeishuJob, 'session' | 'message' | 'policy' | 'received' | 'topic'>
) {
  const question = inbox.state.questions?.[questionKey(job.session, job.message)]
  if (
    question &&
    question.policy === job.policy &&
    question.expires >= Date.now() &&
    (!question.askedAt || job.received >= question.askedAt) &&
    (!job.message.thread_id ||
      job.message.reply_to === question.receipt ||
      job.message.thread_id === question.thread) &&
    (!job.message.reply_to ||
      job.message.reply_to === question.receipt ||
      question.options.includes(job.topic ?? '')) &&
    question.operator === job.message.sender_id &&
    question.chat === job.message.chat_id
  ) {
    return question
  }
  return undefined
}

export function answerMatterQuestion(
  inbox: FeishuInbox,
  route: FeishuRoute,
  job: FeishuJob,
  bot: string,
  config?: FeishuConfig
) {
  if (
    job.phase !== 'received' ||
    (job.classification && job.classification.phase !== 'new') ||
    job.message.mentions?.some((m) => m.id !== bot)
  ) {
    return
  }
  const pending = currentQuestion(inbox, job)
  if (!pending) {
    return
  }
  if (
    !job.classification &&
    job.topic &&
    !pending.missingSession &&
    pending.options.includes(job.topic) &&
    job.message.reply_to
  ) {
    restoreMatterRequest(job, pending)
    delete inbox.state.questions![questionKey(job.session, job.message)]
    inbox.save()
    return
  }
  if (
    job.topic &&
    !(job.message.reply_to === pending.receipt && pending.options.includes(job.topic))
  ) {
    return
  }
  const answer = job.message.content
    .trim()
    .replace(/^(@\S+\s+)+/u, '')
    .trim()
  const cancel = /^(取消|算了|不用了)[。！!]?$/u.test(answer)
  const number = matterChoice(answer)
  const confirm = pending.missingSession && /^确认新开[。！!]?$/u.test(answer)
  if (!cancel && !number && !confirm) {
    return
  }
  const index = number
    ? '一二三'.includes(number)
      ? '一二三'.indexOf(number)
      : Number(number) - 1
    : 0
  const available = (inbox.state.threadBindings ?? []).filter(
    (t) =>
      pending.options.includes(t.id) &&
      (matterAvailable(t, route, job.message) ||
        (!pending.missingSession && sharedMatterSource(config, inbox, route, job.message, t)))
  )
  const topic = available.find((t) => t.id === pending.options[index])
  if (!cancel && (!topic || (pending.missingSession && !confirm))) {
    available.sort((a, b) => pending.options.indexOf(a.id) - pending.options.indexOf(b.id))
    delete job.classification
    restoreMatterRequest(job, pending)
    askMatter(job, available, available.length ? pending.missingSession : undefined)
    inbox.save()
    return
  }
  delete inbox.state.questions![questionKey(job.session, job.message)]
  delete job.classification
  logMatterDecision(
    job,
    cancel ? 'cancel' : confirm ? 'recreate' : 'choice',
    pending.options.length,
    0
  )
  if (cancel) {
    inbox.finish(job, false)
    return 'finished'
  }
  if (topic) {
    if (topic.route === route.session) {
      job.topic = topic.id
    } else {
      job.sharedMatter = topic.id
    }
    job.groupReply = true
    restoreMatterRequest(job, pending)
    if (confirm && pending.missingSession === topic.session) {
      delete topic.session
      topic.operationId = createStructuredAgentSessionOperationId(randomUUID)
      job.recreationSummary = cardText(topic)
    }
    inbox.save()
  }
  return undefined
}
export function askMatter(
  job: FeishuJob,
  topics: TopicBinding[],
  missingSession?: string,
  question?: string
) {
  job.questionOptions = topics.map((t) => t.id)
  job.missingSession = missingSession
  job.clarifying = true
  job.groupReply = true
  job.phase = 'replying'
  job.part = 0
  delete job.firstAttempt
  delete job.topic
  const labels = topics.map((t) => compact(t.card?.name ?? t.title).slice(0, 46))
  const options = topics
    .map((t, i) => {
      const label = labels[i]!
      const detail =
        labels.indexOf(label) === labels.lastIndexOf(label)
          ? ''
          : `（${t.route === job.session ? '本群' : '共享群'}：${compact(t.title).slice(0, 46)}）`
      return `${i + 1}. ${label}${detail}`
    })
    .join('；')
  job.replies = [
    missingSession
      ? `「${compact(topics[0]!.card?.name ?? topics[0]!.title).slice(0, 46)}」的原会话已不存在。要根据事项摘要新开会话吗？请回复“确认新开”或“取消”。`
      : `${question ?? '你是指哪件事？'}${options ? `\n${options}。请回复编号或事项名。` : question ? '' : '请带上事项名，或引用原回复。'}`
  ]
}
