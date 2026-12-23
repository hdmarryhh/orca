import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  applyMatterSends,
  MATTER_SENDS_FILE,
  parseMatterSends
} from '../../shared/feishu-matter-activity'
import { createStructuredAgentSessionOperationId } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { callAgentLaunch, getAgentLaunchCapabilities } from '../agents/agent-launch-request'
import type { RuntimeClient } from '../runtime/client'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import type { FeishuMessage, FeishuRoute } from './feishu-routing'

import type { MatterCard } from './feishu-matter-recall'

export type TopicBinding = {
  exchanges?: { request: string; answer: string; message: string; reply: string }[]
  card?: MatterCard
  chat?: string
  botReplies?: string[]
  id: string
  route: string
  operator?: string
  meeting?: string
  aliases: string[]
  operationId: string
  session?: string
  chatName?: string | null // null relinquishes this session to a manual rename.
  pendingChatName?: string
  answered?: boolean
  title: string
  updated: number
}
export function matchingTopics(inbox: FeishuInbox, route: string, message: FeishuMessage) {
  const aliases = [message.thread_id, message.root_id, message.reply_to, message.message_id].filter(
    Boolean
  )
  return (inbox.state.threadBindings ?? []).filter(
    (t) =>
      t.route === route &&
      (!t.chat || t.chat === message.chat_id) &&
      t.aliases.some((id) => aliases.includes(id))
  )
}

export function findTopic(inbox: FeishuInbox, route: string, message: FeishuMessage) {
  return matchingTopics(inbox, route, message)[0]
}

export async function resolveTopicSession(
  inbox: FeishuInbox,
  job: FeishuJob,
  route: FeishuRoute,
  client: Pick<RuntimeClient, 'call'>
) {
  const workspace = job.meetingId ? (route.meetingWorkspace ?? route.autoTopics) : route.autoTopics
  if (!workspace) {
    return job.session
  }
  const bindings = (inbox.state.threadBindings ??= [])
  let topic = job.topic
    ? bindings.find((t) => t.route === route.session && t.id === job.topic)
    : job.meetingId
      ? bindings.find((t) => t.route === route.session && t.meeting === job.meetingId)
      : findTopic(inbox, route.session, job.message)
  if (
    topic &&
    !topic.meeting &&
    job.message.sender_type === 'user' &&
    ((topic.chat && topic.chat !== job.message.chat_id) ||
      (topic.operator && !route.operators.includes(topic.operator)))
  ) {
    throw new Error('Feishu matter is outside the configured audience.')
  }
  if (!topic && job.topic) {
    throw new Error('The selected Feishu topic binding is unavailable.')
  }
  const fresh = !topic
  if (!topic) {
    topic = {
      id: randomUUID(),
      route: route.session,
      chat: job.message.chat_id,
      meeting: job.meetingId,
      operator: job.message.sender_id,
      aliases: [],
      operationId: createStructuredAgentSessionOperationId(randomUUID),
      title: (job.questionRequest ?? job.message.content).slice(0, 400),
      updated: job.received
    }
  }
  const ids = job.meetingId
    ? []
    : job.groupDecision && job.groupReply
      ? [job.message.message_id]
      : [
          job.message.message_id,
          job.message.root_id,
          job.message.thread_id,
          job.message.reply_to
        ].filter((id): id is string => Boolean(id))
  if (job.questionOrigin) {
    ids.push(job.questionOrigin.message.message_id)
  }
  if (
    bindings.some(
      (t) => t !== topic && t.route === route.session && ids.some((id) => t.aliases.includes(id))
    )
  ) {
    job.phase = 'held'
    inbox.save()
    throw new Error('Conflicting native Feishu topic anchors.')
  }
  if (fresh) {
    bindings.push(topic)
  }
  job.topic = topic.id
  if (topic.meeting) {
    topic.updated = Math.max(topic.updated, job.received)
  }
  topic.aliases = [...new Set([...topic.aliases, ...ids])]
  inbox.save()
  if (!topic.session) {
    const capabilities = await getAgentLaunchCapabilities(client)
    const { result } = await callAgentLaunch(
      client,
      { agent: workspace.agent, operationId: topic.operationId, surface: 'chat' },
      {
        target: { kind: 'existing', worktree: workspace.workspace },
        presentation: 'background'
      },
      capabilities ?? []
    )
    if (result.outcome.kind !== 'structured') {
      throw new Error('This workspace cannot create an isolated Orca chat.')
    }
    topic.session = `orca_session_id:${result.outcome.sessionId}`
    delete topic.chatName
    delete topic.pendingChatName
    inbox.save()
  }
  return topic.session
}

export function mergeMatterSends(inbox: FeishuInbox): void {
  if ((inbox.state.host ?? 'local') !== 'local' || !inbox.state.threadBindings?.length) {
    return
  }
  try {
    const sends = parseMatterSends(
      readFileSync(join(dirname(inbox.file), MATTER_SENDS_FILE), 'utf8')
    )
    applyMatterSends(inbox.state.threadBindings, sends)
  } catch {
    // No desktop sends yet, or the optional projection is unavailable.
  }
}
