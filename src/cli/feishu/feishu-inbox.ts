import { itemChoice, itemChoiceJob } from './feishu-item-questions'
import { memberFeedbackBinding } from './feishu-member-feedback'
import { sharingDomain } from './feishu-default-groups'
import { logMatterDecision } from './feishu-matter-recall'
import { planGroupTurn } from './feishu-group-context'
import { blockingFeishuTurn, mentionNoticeText } from './feishu-queued-mention'
import { observeAlert } from './feishu-alert-rules'
import { findTopic, mergeMatterSends } from './feishu-topics'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  classifierSession,
  memberMentionSession,
  routeFingerprint,
  routeFeishuMessage,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'

import type { FeishuJob, Inbox, Receipt } from './feishu-inbox-state'
export type { FeishuJob } from './feishu-inbox-state'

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
    mergeMatterSends(this)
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
  private received(id: string, chat: string) {
    const scoped = this.state.receipts[JSON.stringify([chat, id])]
    const legacy = this.state.receipts[id]
    return scoped ?? (legacy?.chat === chat ? legacy : undefined)
  }
  receipt(id: string, chat: string, session: string) {
    const row = this.received(id, chat)
    return row?.session === session ? row : undefined
  }
  private receiptKey(id: string, chat: string, session: string) {
    const legacy = this.state.receipts[id]
    return session.startsWith('feishu-group-') || (legacy && legacy.chat !== chat)
      ? JSON.stringify([chat, id])
      : id
  }
  recordReply(id: string, receipt: Receipt) {
    this.state.receipts[this.receiptKey(id, receipt.chat, receipt.session)] = receipt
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
    const done = this.receipt(id, chat, session)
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
    const choice = itemChoice(config, this, raw)
    if (choice === null) {
      return
    }
    const admitted = choice
      ? { message: choice.message, destination: choice.route, ambient: false, memberMention: false }
      : (routeFeishuMessage(config, raw, this.followed) ??
        (source === 'live' ? memberFeedbackBinding(config, this, raw) : undefined))
    if (!admitted) {
      return
    }
    const { message, destination } = admitted
    if (
      this.received(message.message_id, message.chat_id) ||
      this.state.threadBindings?.some(
        (t) => t.route === destination.session && t.aliases.includes(message.message_id)
      ) ||
      this.state.jobs.some(
        (job) =>
          job.message.chat_id === message.chat_id && job.message.message_id === message.message_id
      )
    ) {
      return
    }
    if (choice) {
      return this.enqueue(config, itemChoiceJob(message, destination.session), source)
    }
    if ('feedback' in admitted || admitted.memberMention) {
      if (source !== 'live') {
        return
      }
      const job: FeishuJob = {
        ...('feedback' in admitted
          ? { topic: admitted.feedback.id, memberFeedbackTarget: admitted.feedback.session }
          : { memberMention: true, groupReply: !message.thread_id && !message.root_id }),
        message,
        policy: routeFingerprint(destination),
        session: memberMentionSession(config, destination),
        requestId: randomUUID(),
        received: Date.now(),
        phase: 'received'
      }
      return this.enqueue(config, job, source)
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
        this.state.receipts[
          this.receiptKey(message.message_id, message.chat_id, destination.session)
        ] = {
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
      this.state.receipts[
        this.receiptKey(message.message_id, message.chat_id, destination.session)
      ] = {
        chat: message.chat_id,
        session: destination.session,
        at: Date.now(),
        linked: false
      }
      this.save()
      return
    }
    const job: FeishuJob = {
      sharingDomain: sharingDomain(config, this, destination, message),
      queuedBehind:
        source === 'live' &&
        message.chat_type !== 'group' &&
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
    return this.enqueue(config, job, source)
  }
  private enqueue(config: FeishuConfig, job: FeishuJob, source: 'live' | 'history') {
    const { message } = job
    if (
      !job.itemChoice &&
      source === 'live' &&
      message.chat_type === 'group' &&
      message.sender_type === 'user' &&
      message.mentions?.some((m) => m.id === config.botOpenId)
    ) {
      const queued = this.state.jobs.some((j) => j.session === job.session && j.phase !== 'held')
      job.mentionNotice = mentionNoticeText(job, queued, config.queuedMentionText)
    }
    this.state.jobs.push(job)
    this.save()
    return job
  }
  finish(job: FeishuJob, linked = true): void {
    const { message, session, nativeReply, requestId, workerReply } = job
    const index = this.state.jobs.indexOf(job)
    if (index === -1) {
      return
    }
    const chat = message.chat_id
    const key = job.eventKey ?? this.receiptKey(message.message_id, chat, session)
    const workerFinal = workerReply?.final ? (nativeReply ?? workerReply.receipt) : undefined
    const at = Date.now()
    this.state.receipts[key] = { workerFinal, nativeReply, requestId, linked, chat, session, at }
    this.state.jobs.splice(index, 1)
    this.save()
  }
}
