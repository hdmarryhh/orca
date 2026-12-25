import { localRoutingName, namedLocalRequest } from './feishu-local-provider'
import { isMemberFeedbackCandidate } from './feishu-members'
import { groupConfig } from './feishu-default-groups'
import type { FeishuInbox } from './feishu-inbox'
import {
  foreignMention,
  selectFeishuRoute,
  type FeishuConfig,
  type FeishuMessage
} from './feishu-routing'

export type Subscription = { config: FeishuConfig; inbox: FeishuInbox }

function ownsThread({ config, inbox }: Subscription, message: FeishuMessage) {
  const route = selectFeishuRoute(groupConfig(config, inbox, message.chat_id), message)
  if (!route) {
    return false
  }
  const parent = message.reply_to
  if (parent) {
    const receipt = inbox.receipt(parent, route.chat, route.session)
    // Member feedback to the bound root still requires the native invitation check.
    if (
      !inbox.subscriptions &&
      (!message.root_id || parent === message.root_id) &&
      isMemberFeedbackCandidate(config, route, message) &&
      inbox.state.threadBindings?.some(
        (t) => t.route === route.session && t.aliases.includes(parent)
      )
    ) {
      return true
    }
    if (
      (receipt && (receipt.sentTo === 'group' || receipt.linked !== false)) ||
      inbox.state.threadBindings?.some(
        (t) =>
          t.route === route.session &&
          (!t.chat || t.chat === route.chat) &&
          t.botReplies?.includes(parent)
      ) ||
      inbox.state.jobs.some(
        (job) =>
          job.session === route.session &&
          job.message.chat_id === route.chat &&
          job.phase !== 'held' &&
          (job.mentionReceipt === parent ||
            (job.message.message_id === parent &&
              ((job.message.sender_type === 'bot' &&
                route.alertSenders.includes(job.message.sender_id)) ||
                (job.message.mentions?.some((m) => m.id === config.botOpenId) &&
                  !foreignMention(config, job.message)))))
      )
    ) {
      return true
    }
  } else if (route.thread || inbox.followed(message, route)) {
    return true
  }
  const matches = (id?: string) =>
    !!id && (parent ? id === parent : [message.thread_id, message.root_id].includes(id))
  return (
    (!parent &&
      inbox.state.jobs.some(
        (job) =>
          job.session === route.session &&
          job.message.chat_id === message.chat_id &&
          job.message.mentions?.some((m) => m.id === config.botOpenId) &&
          (matches(job.message.thread_id) ||
            matches(job.message.root_id) ||
            matches(job.message.message_id))
      )) ||
    Object.values(inbox.state.questions ?? {}).some(
      (q) =>
        q.chat === message.chat_id &&
        q.route === route.session &&
        q.expires > Date.now() &&
        (matches(q.thread) || matches(q.receipt))
    ) ||
    Object.values(inbox.state.askSources ?? {}).some(
      (source) =>
        source.origin.chat_id === message.chat_id &&
        source.route === route.session &&
        source.expires > Date.now() &&
        Object.values(source.sent).some(
          (sent) => matches(sent.receipt) || matches(sent.thread) || matches(sent.root)
        )
    )
  )
}

// Apply before choices, member feedback, ambient classification and history admission.
export function addressedTo(config: FeishuConfig, inbox: FeishuInbox, message: FeishuMessage) {
  const subscriptions = inbox.subscriptions ?? [{ config, inbox }]
  if (
    foreignMention(config, message) ||
    subscriptions.some((s) => s.config.botOpenId === message.sender_id)
  ) {
    return false
  }
  if (message.chat_type !== 'group') {
    return true
  }
  if (message.sender_type === 'bot') {
    return (
      subscriptions.filter((s) =>
        selectFeishuRoute(s.config, message)?.alertSenders.includes(message.sender_id)
      ).length === 1
    )
  }
  const candidates = subscriptions.filter(
    (s) =>
      s.config.defaultGroup ||
      s.config.routes.some((r) => r.chat === message.chat_id && r.kind !== 'p2p')
  )
  const names = candidates.flatMap((s) => {
    const route = selectFeishuRoute(groupConfig(s.config, s.inbox, message.chat_id), message)
    const name = route && localRoutingName(s.config, route)
    return name ? [{ name, bot: s.config.botOpenId }] : []
  })
  const targets = names.filter(({ name }) => namedLocalRequest(name, message.content))
  if (targets.length) {
    const own = targets.find((t) => t.bot === config.botOpenId)
    if (!own || (targets.length !== 1 && !message.mentions?.length)) {
      return false
    }
    const remainder = message.content
      .trimStart()
      .replace(/^[@＠]/u, '')
      .slice(own.name.length)
    const words = remainder.split(/[\s，,、：:和与]+/u)
    if (
      /[@＠]/u.test(remainder) ||
      names.some(
        ({ name, bot }) =>
          bot !== config.botOpenId && words.some((word) => namedLocalRequest(name, word))
      )
    ) {
      return false
    }
  }
  if (message.mentions?.length) {
    return true
  }
  if (!message.reply_to && candidates.length <= 1) {
    return true
  }
  const owners = candidates.filter((s) => ownsThread(s, message))
  if (!owners.length && !message.reply_to && targets.length === 1) {
    return true
  }
  return owners.length === 1 && owners[0]?.config.botOpenId === config.botOpenId
}
