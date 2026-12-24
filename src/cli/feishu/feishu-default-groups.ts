import { withCreationTime, withinAuthorization } from './feishu-authorization-time'
import { ownQuote } from './feishu-quoted-reply'
import { addressedTo } from './feishu-audience'
import { isGroupMemberMention } from './feishu-members'
import { isProviderBinding } from '../../shared/feishu-classifier'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { FeishuInbox } from './feishu-inbox'
import type { TopicBinding } from './feishu-topics'
import { memberFeedbackBinding } from './feishu-member-feedback'
import {
  selectFeishuRoute,
  feishuEvent,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'
import { larkRequest } from './feishu-transport'

export async function groupTenant(profile: string, chat: string) {
  const raw = await larkRequest(profile, ['api', 'GET', `/open-apis/im/v1/chats/${chat}`])
  return z.object({ data: z.object({ tenant_key: z.string().min(1) }) }).parse(raw).data.tenant_key
}

export async function verifyTemplateTenant(config: FeishuConfig) {
  if (
    config.defaultGroup &&
    (await groupTenant(config.profile, config.defaultGroup.templateChat)) !==
      config.defaultGroup.tenantKey
  ) {
    throw new Error('Default group template belongs to a different tenant.')
  }
}

function groupKey(config: FeishuConfig, chat: string) {
  return JSON.stringify([
    config.brand,
    config.profile,
    config.defaultGroup?.tenantKey,
    config.botOpenId,
    chat
  ])
}

function template(config: FeishuConfig) {
  return config.routes.find((r) => !r.thread && r.chat === config.defaultGroup?.templateChat)
}

const generatedRoutes = new WeakMap<FeishuRoute, Map<string, FeishuRoute>>()

export function groupConfig(config: FeishuConfig, inbox: FeishuInbox, chat: string) {
  if (
    !config.defaultGroup ||
    !inbox.state.defaultGroups?.[groupKey(config, chat)] ||
    config.routes.some((r) => r.chat === chat && !r.thread)
  ) {
    return config
  }
  const source = template(config)
  if (!source?.classifier || !isProviderBinding(source.classifier.session) || !source.autoTopics) {
    return config
  }
  let groups = generatedRoutes.get(source)
  if (!groups) {
    groups = new Map()
    generatedRoutes.set(source, groups)
  }
  const key = groupKey(config, chat)
  let route = groups.get(key)
  if (!route) {
    route = {
      kind: 'group',
      chat,
      session: `feishu-group-${createHash('sha256').update(key).digest('hex')}`,
      operators: source.operators,
      ...(source.orcaBotId ? { orcaBotId: source.orcaBotId } : {}),
      memberMentions: source.memberMentions,
      classifier: source.classifier,
      autoTopics: source.autoTopics,
      processingStatus: source.processingStatus,
      actions: {},
      alertSenders: [],
      muteAlertsContaining: [],
      history: false,
      recoverHistory: false,
      extractMedia: false,
      reactionEvents: false
    }
    groups.set(key, route)
  }
  return { ...config, routes: [...config.routes, route] }
}

export async function receiveGroupEvent(
  config: FeishuConfig,
  inbox: FeishuInbox,
  raw: unknown,
  tenant = groupTenant
) {
  const parsed = feishuEvent.safeParse(raw)
  if (!parsed.success) {
    return
  }
  const event = parsed.data
  if (
    config.defaultGroup &&
    event.tenant_key &&
    event.tenant_key !== config.defaultGroup.tenantKey
  ) {
    return
  }
  if (!addressedTo(config, inbox, event)) {
    const parent = event.reply_to
    const route = selectFeishuRoute(groupConfig(config, inbox, event.chat_id), event)
    if (
      !parent ||
      event.mentions?.length ||
      event.sender_type !== 'user' ||
      !route?.autoTopics ||
      !route.operators.includes(event.sender_id)
    ) {
      return
    }
    const topic = inbox.state.threadBindings?.find(
      (t) =>
        t.route === route.session &&
        !t.meeting &&
        (!t.chat || t.chat === event.chat_id) &&
        t.aliases.includes(parent)
    )
    if (!topic || !(await ownQuote(config, route.chat, parent))) {
      return
    }
    topic.botReplies = [...new Set([...(topic.botReplies ?? []), parent])]
    if (!addressedTo(config, inbox, event)) {
      return
    }
  }
  const message = await withCreationTime(config, inbox.state, parsed.data)
  if (!message || !withinAuthorization(config, inbox.state, message, 'live')) {
    return
  }
  if (!config.defaultGroup) {
    return inbox.receive(config, message)
  }
  const chat = message.chat_id
  const effective = groupConfig(config, inbox, chat)
  const destination = selectFeishuRoute(effective, message)
  if (
    destination &&
    chat !== config.defaultGroup.templateChat &&
    !inbox.state.defaultGroups?.[groupKey(config, chat)] &&
    (isGroupMemberMention(effective, destination, message) ||
      memberFeedbackBinding(effective, inbox, message)) &&
    (await tenant(config.profile, chat).catch(() => undefined)) !== config.defaultGroup.tenantKey
  ) {
    return
  }
  const needsEnrollment =
    !destination ||
    (config.defaultGroup.shareContext &&
      destination.kind === 'group' &&
      !destination.thread &&
      !!destination.autoTopics &&
      !destination.tracking &&
      destination.operators.includes(message.sender_id))
  if (
    !needsEnrollment ||
    chat === config.defaultGroup.templateChat ||
    inbox.state.defaultGroups?.[groupKey(config, chat)] ||
    message.chat_type !== 'group' ||
    message.sender_type !== 'user' ||
    message.sender_id === config.botOpenId ||
    !template(config)?.operators.includes(message.sender_id) ||
    !message.mentions?.some((m) => m.id === config.botOpenId)
  ) {
    return inbox.receive(effective, message)
  }
  const verified = await tenant(config.profile, chat).catch(() => undefined)
  if (verified !== config.defaultGroup.tenantKey) {
    if (!verified) {
      console.error('Feishu could not verify group metadata for default routing.')
    }
    return inbox.receive(effective, message)
  }
  const groups = (inbox.state.defaultGroups ??= {})
  groups[groupKey(config, chat)] = chat
  return inbox.receive(groupConfig(config, inbox, chat), message)
}

export function sharedGroupRoute(config: FeishuConfig, inbox: FeishuInbox, chat: string) {
  if (!config.defaultGroup?.shareContext) {
    return
  }
  if (
    chat !== config.defaultGroup.templateChat &&
    !inbox.state.defaultGroups?.[groupKey(config, chat)]
  ) {
    return
  }
  return groupConfig(config, inbox, chat).routes.find(
    (r) => r.chat === chat && !r.thread && r.kind === 'group' && r.autoTopics && !r.tracking
  )
}

export function sharingDomain(
  config: FeishuConfig,
  inbox: FeishuInbox,
  destination: FeishuRoute,
  message: FeishuMessage
) {
  const base = template(config)
  if (
    !config.defaultGroup?.shareContext ||
    message.chat_type !== 'group' ||
    message.sender_type !== 'user' ||
    message.chat_id !== destination.chat ||
    !base?.operators.includes(message.sender_id) ||
    !destination.operators.includes(message.sender_id) ||
    sharedGroupRoute(config, inbox, destination.chat)?.session !== destination.session
  ) {
    return undefined
  }
  return JSON.stringify([groupKey(config, base.chat), base.session, base.operators])
}

export function sharedMatterSource(
  config: FeishuConfig | undefined,
  inbox: FeishuInbox,
  destination: FeishuRoute,
  message: FeishuMessage,
  topic: TopicBinding
) {
  if (
    !config?.defaultGroup ||
    !sharingDomain(config, inbox, destination, message) ||
    !topic.answered ||
    topic.meeting ||
    !topic.operator
  ) {
    return
  }
  const chat =
    topic.chat ??
    (template(config)?.session === topic.route ? config.defaultGroup.templateChat : undefined)
  if (!chat || chat === destination.chat) {
    return
  }
  const source = sharedGroupRoute(config, inbox, chat)
  if (
    source?.session === topic.route &&
    source.operators.includes(message.sender_id) &&
    source.operators.includes(topic.operator)
  ) {
    return source
  }
  return undefined
}
