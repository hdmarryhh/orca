import { setTimeout as delay } from 'node:timers/promises'
import { normalizeAgentSessionConversationName } from '../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { groupConfig } from './feishu-default-groups'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { matterMessage } from './feishu-matter-request'
import type { FeishuConfig } from './feishu-routing'
import type { TopicBinding } from './feishu-topics'

function subject(text: string) {
  const line = text
    .slice(0, 600)
    .replace(
      /https?:\/\/\S+|<at\b[^>]*>.*?<\/at>|\S+@\S+\.\S+|(?:^|\s)@[^\s，,。！？]+|@[^\s@]+$/giu,
      ' '
    )
    .replace(/\b(?:ou_|om_|oc_|omt_)\w+|\b[\w-]{32,}\b/gu, '')
    .trim()
    .replace(/^(?:(?:新话题|联调测试|联调样例)[:：]|[^｜\n]{0,8}联调｜)\s*/u, '')
    .replace(
      /^(?:HAL[，, ]+|麻烦|帮我|请|我想开一个独立的(?:新话题，)?|我们开个|(?:还有)?这个(?:也)?(?:一起)?看下，)+/iu,
      ''
    )
    .replace(/^(?:[^：\n]{1,12}事项|[^：\n]{1,14}提醒|[^：\n]{1,12}练习)：/u, '')
    .split(/[。！？!?\n；]|：请在|，只(?:需|回)|(?<=】)请在/u)[0]!
    .trim()
  if (
    /^(?:[[{/]|A trusted Feishu |[\d\s]+$)|密码|验证码|密钥|\b(?:token|password|secret|api[_ -]?key)\b/iu.test(
      line
    )
  ) {
    return
  }
  if (
    /^(?:再?看看(?:这个)?|(?:不用.{1,5}，)?继续(?:查|核对)?|已登录|好了|收到|谢谢|进度如何|怎么样了|已确认|ok|thanks|yes|no)$/iu.test(
      line
    )
  ) {
    return
  }
  const name = normalizeAgentSessionConversationName(line)
  return name && name.length > 1 ? name : undefined
}

function short(text: string, limit: number) {
  const chars = Array.from(text)
  return chars.length <= limit
    ? text
    : `${chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd()}…`
}

export function feishuChatName(topic: TopicBinding, request?: string) {
  const opening = subject(topic.title)
  const base = opening ?? subject(topic.card?.name ?? '')
  const focus =
    request === undefined
      ? topic.exchanges?.map((e) => subject(e.request)).findLast(Boolean)
      : subject(request)
  if (!base) {
    return focus ? short(focus, 32) : `飞书话题 · ${topic.id.slice(0, 6)}`
  }
  if (!focus || focus === opening || base.includes(focus)) {
    return short(base, 32)
  }
  const anchor = /《[^《》]{1,16}》|「[^「」]{1,16}」/u.exec(base)?.[0] ?? short(base, 16)
  const detail = /《[^《》]{1,16}》/u.exec(focus)?.[0]
  return `${anchor} · ${detail && detail !== anchor ? detail : short(focus, 18)}`
}

export function queueFeishuChatName(inbox: FeishuInbox, job: FeishuJob, target: string) {
  if (!job.topic || job.meetingId || job.eventKey || job.memberFeedbackTarget) {
    return
  }
  const message = matterMessage(job)
  if (
    message.sender_type !== 'user' ||
    message.message_type !== 'text' ||
    !subject(message.content)
  ) {
    return
  }
  const topic = inbox.state.threadBindings?.find(
    (t) => t.id === job.topic && t.route === job.session && t.session === target
  )
  if (topic && topic.chatName !== null && !topic.meeting) {
    topic.pendingChatName = feishuChatName(topic, message.content)
  }
}

// Keep metadata retries off the delivery path, including the first pass over cold chats.
export async function syncFeishuChatNames(
  config: FeishuConfig,
  inbox: FeishuInbox,
  client: Pick<RuntimeClient, 'call'>,
  signal: AbortSignal
) {
  const retry = new Map<string, number>()
  while (!signal.aborted) {
    for (const topic of inbox.state.threadBindings ?? []) {
      if (signal.aborted) {
        return
      }
      const session = topic.session
      if (
        !session?.startsWith('orca_session_id:') ||
        topic.meeting ||
        topic.chatName === null ||
        (topic.chatName && !topic.pendingChatName) ||
        (retry.get(session) ?? 0) > Date.now()
      ) {
        continue
      }
      const routes = topic.chat ? groupConfig(config, inbox, topic.chat).routes : config.routes
      if (
        !routes.some(
          (r) => r.autoTopics && r.session === topic.route && (!topic.chat || r.chat === topic.chat)
        ) ||
        session === topic.route ||
        inbox.state.destinations?.[session]
      ) {
        continue
      }
      const name = topic.pendingChatName ?? feishuChatName(topic)
      if (name === topic.chatName) {
        delete topic.pendingChatName
        continue
      }
      const response = await client
        .call<{ applied: boolean; name: string | null }>(
          'agentSession.rename',
          {
            sessionId: session.slice('orca_session_id:'.length),
            name,
            ...(topic.chatName
              ? { expectedName: topic.chatName, expectedNameSource: 'user' }
              : { legacyAlias: true, expectedNameSource: null })
          },
          { timeoutMs: 5000 }
        )
        .catch(() => null)
      if (topic.session !== session) {
        continue
      }
      if (!response) {
        // Keep a deleted chat's routing history. Recreating it gives it a fresh session ID.
        const missing = await client.call('agent.show', { id: session }, { timeoutMs: 5000 }).then(
          () => false,
          (error) => error instanceof RuntimeClientError && error.code === 'agent_unknown'
        )
        retry.set(session, missing ? Infinity : Date.now() + 300_000)
        continue
      }
      retry.delete(session)
      topic.chatName = response.result.applied ? response.result.name : null
      if (!topic.chatName || topic.pendingChatName === name) {
        delete topic.pendingChatName
      }
      inbox.save()
    }
    await delay(3000, undefined, { signal }).catch(() => {})
  }
}
