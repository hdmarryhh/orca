import { setImmediate } from 'node:timers/promises'
import type { FeishuInbox } from './feishu-inbox'
import { sharedMatterSource } from './feishu-default-groups'
import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
import type { TopicBinding } from './feishu-topics'
import {
  busyMatters,
  cardText,
  coldMatter,
  matterAvailable,
  matterWords
} from './feishu-matter-recall'

type Index = {
  audience: string
  postings: Map<string, Set<TopicBinding>>
  entries: WeakMap<TopicBinding, { card: TopicBinding['card']; title: string; terms: string[] }>
}
const indexes = new WeakMap<FeishuInbox, WeakMap<FeishuRoute, Index>>()

// Short Chinese names can span dictionary word boundaries. Fragments only propose candidates.
function titleFragments(text: string) {
  return Array.from(text.matchAll(/(?=([\p{Script=Han}]{2}))/gu), (match) => `#${match[1]}`)
}

export async function recallMatters(
  inbox: FeishuInbox,
  route: FeishuRoute,
  message: FeishuMessage,
  options?: string[],
  config?: FeishuConfig,
  scope: 'cold' | 'all' | 'shared' | 'review' = 'cold'
) {
  const query = message.content
    .replace(/<at\b[^>]*>[\s\S]*?<\/at>|@\S+\s+/gu, ' ')
    .normalize('NFKC')
    .toLowerCase()
  const terms = matterWords(query.slice(0, 600))
  if (scope === 'review') {
    terms.push(...new Set(titleFragments(query.slice(0, 600))))
  }
  if (
    route.chat !== message.chat_id ||
    !route.operators.includes(message.sender_id) ||
    (!terms.length && scope !== 'review')
  ) {
    return { topics: [], unique: undefined, named: false }
  }
  const audience = JSON.stringify([inbox.file, route.chat, route.session, route.operators])
  let routes = indexes.get(inbox)
  if (!routes) {
    routes = new WeakMap()
    indexes.set(inbox, routes)
  }
  let index = routes.get(route)
  if (index?.audience !== audience) {
    index = { audience, postings: new Map(), entries: new WeakMap() }
    routes.set(route, index)
  }
  const local = (topic: TopicBinding) =>
    scope !== 'shared' && matterAvailable(topic, route, message)
  const foreign = (topic: TopicBinding) => sharedMatterSource(config, inbox, route, message, topic)
  const bindings = inbox.state.threadBindings ?? []
  const scores = new Map<TopicBinding, number>()
  for (let i = 0; i < bindings.length; i++) {
    const topic = bindings[i]!
    if (!local(topic) && !foreign(topic)) {
      continue
    }
    const names = [topic.card?.name ?? topic.title, ...(topic.card?.aliases ?? [])]
    if (
      scope === 'review' &&
      names.some((name) => name.length >= 2 && query.includes(name.normalize('NFKC').toLowerCase()))
    ) {
      scores.set(topic, 0)
    }
    const entry = index.entries.get(topic)
    if (entry && entry.card === topic.card && entry.title === topic.title) {
      continue
    }
    if (i % 128 === 0) {
      await setImmediate()
    }
    for (const term of entry?.terms ?? []) {
      const set = index.postings.get(term)
      set?.delete(topic)
      if (!set?.size) {
        index.postings.delete(term)
      }
    }
    const tokens = [
      ...new Set([
        ...matterWords(
          `${topic.title} ${cardText(topic)} ${(topic.exchanges ?? []).map((e) => `${e.request} ${e.answer}`).join(' ')}`
        ),
        ...names.flatMap(matterWords),
        ...titleFragments(topic.title.normalize('NFKC'))
      ])
    ]
    for (const term of tokens) {
      let rows = index.postings.get(term)
      if (!rows) {
        rows = new Set()
        index.postings.set(term, rows)
      }
      rows.add(topic)
    }
    index.entries.set(topic, { card: topic.card, title: topic.title, terms: tokens })
  }
  const busy = busyMatters(inbox, route)
  const now = Date.now()
  for (const term of terms) {
    for (const topic of index.postings.get(term) ?? []) {
      if (
        (!local(topic) && !foreign(topic)) ||
        (options
          ? !options.includes(topic.id)
          : scope === 'cold' && local(topic) && !coldMatter(topic, now, busy))
      ) {
        continue
      }
      scores.set(topic, (scores.get(topic) ?? 0) + 1)
    }
  }
  const best = Array.from(scores, ([topic, hits]) => {
    const title = topic.title.normalize('NFKC').toLowerCase()
    const names = [topic.card?.name ?? title, ...(topic.card?.aliases ?? [])]
      .map((n) => n.normalize('NFKC').toLowerCase().trim())
      .filter((n) => n.length >= 2 && query.includes(n))
    // A quoted name learned from later exchanges may refer to a different matter.
    const named = names.some((n) => title.includes(n))
    return { topic, hits, named, alias: names.length > 0 }
  })
    .sort(
      (a, b) =>
        Number(b.named) - Number(a.named) || Number(b.alias) - Number(a.alias) || b.hits - a.hits
    )
    .slice(0, scope === 'review' ? 6 : 3)
  const [first, next] = best
  const unique =
    first &&
    (first.named
      ? !next?.named
      : !first.alias &&
        first.hits >= Math.max(2, Math.ceil(terms.length / 2)) &&
        (!next || first.hits >= next.hits + 2))
  return {
    topics: best.filter((t) => scope === 'review' || !first?.named || t.named).map((t) => t.topic),
    unique: unique ? first.topic : undefined,
    named: !!first?.named
  }
}
