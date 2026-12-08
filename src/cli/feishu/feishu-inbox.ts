import { logMatterDecision, type MatterQuestion, type MatterJob } from './feishu-matter-recall'
import { planGroupTurn, type GroupContext } from './feishu-group-context'
import { blockingFeishuTurn } from './feishu-queued-mention'
import { observeAlert, type AlertIncident } from './feishu-alert-rules'
import type { MinutesPass } from './feishu-meeting-minutes'
import type { Processing, StatusCleanup } from './feishu-processing'
import { findTopic, type TopicBinding } from './feishu-topics'
import type { IssueReview } from './feishu-issue-review'
import type { HistoryScan } from './feishu-history'
import type { FeishuMeeting } from './feishu-meetings'
import type { FollowUp } from './feishu-follow-up'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  classifierSession,
  routeFingerprint,
  routeFeishuMessage,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'

export type FeishuJob = MatterJob & {
  queuedBehind?: string
  queuedMentionText?: string
  alertStage?: { anchor: string; rule: string; stage: number }
  processing?: Processing
  topic?: string
  candidates?: string[]
  topicOptions?: string[] // Snapshot order defines T1, T2, … for this job.
  groupDecision?: 'topics' | 'continuation'
  clarifying?: boolean
  newTopicAllowed?: boolean
  groupReply?: boolean
  mentions?: string[]
  published?: string
  classification?: {
    stateless?: boolean
    session?: string
    id: string
    prompt: string
    phase: 'new' | 'sending' | 'waiting' | 'accepted'
  }
  policy?: string
  inviter?: string
  callId?: string
  eventKey?: string
  prompt?: string
  meetingId?: string
  minutes?: MinutesPass
  liveSpeaker?: string
  liveUntil?: number
  message: FeishuMessage
  session: string
  requestId: string
  received: number
  phase: 'received' | 'sending' | 'waiting' | 'replying' | 'held'
  replies?: string[]
  part?: number
  firstAttempt?: number
}
type Receipt = {
  sentTo?: 'group' | 'p2p'
  thread?: string
  root?: string
  linked?: boolean
  chat: string
  session: string
  at: number
}
type Inbox = {
  version: 1
  questions?: Record<string, MatterQuestion>
  host?: string
  profile?: string
  destinations?: Record<string, string>
  statusCleanup?: StatusCleanup[]
  incidents?: AlertIncident[]
  issueReviews?: Record<string, IssueReview>
  scans: Record<string, HistoryScan>
  groupContext?: Record<string, GroupContext>
  threadBindings?: TopicBinding[]
  topics?: Record<string, { id: string; text: string; at: number; operator?: string }[]>
  alertMutes?: { session: string; phrase: string; until: number }[]
  alerts?: { session: string; id: string; text: string; at: number; ack: boolean }[]
  followUps: FollowUp[]
  meetings: FeishuMeeting[]
  jobs: FeishuJob[]
  receipts: Record<string, Receipt>
}

export class FeishuInbox {
  readonly file: string
  private readonly replyAnchors = new Set<string>()
  readonly state: Inbox
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.file = join(directory, 'inbox.json')
    this.state = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, 'utf8'))
      : { version: 1, jobs: [], receipts: {}, followUps: [], meetings: [], scans: {} }
    if (this.state.version !== 1 || !Array.isArray(this.state.jobs) || !this.state.receipts) {
      throw new Error('Unreadable Feishu inbox.')
    }
    const cutoff = Date.now() - 30 * 86400000
    for (const [id, receipt] of Object.entries(this.state.receipts)) {
      if (receipt.at < cutoff) {
        delete this.state.receipts[id]
      } else {
        this.indexReply(receipt)
      }
    }
  }
  bind(config: FeishuConfig, host: string): void {
    if (this.state.host && this.state.host !== host) {
      throw new Error('This Feishu inbox belongs to a different Orca host.')
    }
    if (this.state.profile && this.state.profile !== config.profile) {
      throw new Error('This Feishu inbox belongs to a different CLI profile.')
    }
    const saved = { ...this.state.destinations }
    for (const route of config.routes) {
      const audience = JSON.stringify([route.chat, route.thread ?? null])
      for (const session of [route.session, classifierSession(route)]) {
        if (!session) {
          continue
        }
        if (this.state.threadBindings?.some((t) => t.session === session)) {
          throw new Error('A topic chat cannot be reused as a route session.')
        }
        if (saved[session] && saved[session] !== audience) {
          throw new Error('Use a fresh Orca chat for a new Feishu audience.')
        }
        saved[session] = audience
      }
    }
    this.state.profile = config.profile
    this.state.host = host
    this.state.destinations = saved
    this.save()
  }
  save(): void {
    const temporary = `${this.file}.new`
    writeFileSync(temporary, JSON.stringify(this.state), { mode: 0o600, flush: true })
    renameSync(temporary, this.file)
  }
  private indexReply(receipt: Receipt) {
    if (receipt.sentTo === 'group' && receipt.linked !== false) {
      for (const anchor of [receipt.thread, receipt.root]) {
        if (anchor) {
          this.replyAnchors.add(JSON.stringify([receipt.chat, receipt.session, anchor]))
        }
      }
    }
  }
  recordReply(id: string, receipt: Receipt) {
    this.state.receipts[id] = receipt
    this.indexReply(receipt)
  }
  followed = (message: FeishuMessage, route: FeishuRoute): boolean => {
    if (!route.autoTopics && findTopic(this, route.session, message)?.session) {
      return false
    }
    const { chat_id, root_id, reply_to, thread_id } = message
    const anchors = [root_id, reply_to, thread_id].filter((id): id is string => !!id)
    return anchors.some(
      (id) =>
        this.replyAnchors.has(JSON.stringify([chat_id, route.session, id])) ||
        ((id === root_id || id === reply_to || !!route.autoTopics) &&
          this.followedMessage(chat_id, id, route.session))
    )
  }
  private followedMessage(chat: string, id: string, session: string): boolean {
    const done = this.state.receipts[id]
    return (
      this.state.threadBindings?.some((t) => t.route === session && t.aliases.includes(id)) ===
        true ||
      (done?.chat === chat && done.session === session && done.linked !== false) ||
      this.state.jobs.some(
        (job) =>
          !job.clarifying &&
          (!job.classification || job.classification.phase === 'accepted') &&
          job.message.message_id === id &&
          job.message.chat_id === chat &&
          job.session === session
      )
    )
  }
  receive(
    config: FeishuConfig,
    raw: unknown,
    source: 'live' | 'history' = 'live'
  ): FeishuJob | undefined {
    const admitted = routeFeishuMessage(config, raw, this.followed)
    if (!admitted) {
      return
    }
    const { message, destination } = admitted
    if (
      this.state.receipts[message.message_id] ||
      this.state.threadBindings?.some(
        (t) => t.route === destination.session && t.aliases.includes(message.message_id)
      ) ||
      this.state.jobs.some((job) => job.message.message_id === message.message_id)
    ) {
      return
    }
    if (destination.alertRules?.length) {
      observeAlert(this, destination, message, Date.now())
      this.save()
    }
    if (message.sender_type === 'bot') {
      if (
        destination.muteAlertsContaining.some((filter) => message.content.includes(filter)) ||
        this.state.alertMutes?.some(
          (rule) =>
            rule.session === destination.session &&
            rule.until > Date.now() &&
            message.content.includes(rule.phrase)
        )
      ) {
        this.state.receipts[message.message_id] = {
          chat: message.chat_id,
          session: destination.session,
          at: Date.now()
        }
        this.save()
        return
      }
      const alerts = (this.state.alerts ??= [])
      alerts.push({
        session: destination.session,
        id: message.message_id,
        text: message.content.slice(0, 2000),
        at: Date.now(),
        ack: false
      })
      if (alerts.length > 2000) {
        alerts.splice(0, alerts.length - 2000)
      }
    }
    const policy = routeFingerprint(destination)
    const plan = planGroupTurn(
      this,
      destination,
      message,
      config.botOpenId,
      admitted.ambient,
      source === 'live',
      policy,
      destination.autoTopics ? findTopic(this, destination.session, message) : undefined
    )
    if (!plan) {
      this.state.receipts[message.message_id] = {
        chat: message.chat_id,
        session: destination.session,
        at: Date.now(),
        linked: false
      }
      this.save()
      return
    }
    const job: FeishuJob = {
      queuedBehind:
        source === 'live' &&
        !plan.classification &&
        message.sender_type === 'user' &&
        message.mentions?.some((m) => m.id === config.botOpenId)
          ? blockingFeishuTurn(this, destination, message)?.requestId
          : undefined,
      ...plan,
      message,
      policy,
      session: destination.session,
      requestId: randomUUID(),
      received: Date.now(),
      phase: 'received'
    }
    if (job.topic && !job.classification) {
      logMatterDecision(job, 'native', 0, 0)
    }
    if (job.queuedBehind) {
      job.queuedMentionText = config.queuedMentionText || undefined
    }
    this.state.jobs.push(job)
    this.save()
    return job
  }
  finish(job: FeishuJob, linked = true): void {
    this.state.receipts[job.eventKey ?? job.message.message_id] = {
      linked,
      chat: job.message.chat_id,
      session: job.session,
      at: Date.now()
    }
    this.state.jobs.splice(this.state.jobs.indexOf(job), 1)
    this.save()
  }
}
