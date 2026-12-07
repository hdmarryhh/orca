import { randomUUID } from 'node:crypto'
import type { FeishuInbox } from './feishu-inbox'
import {
  routeFingerprint,
  type FeishuConfig,
  type FeishuMessage,
  type FeishuRoute
} from './feishu-routing'

export type AlertIncident = {
  route: string
  rule: string
  policy: string
  anchor: FeishuMessage
  ids: string[]
  events: number[]
  opened: number
  last: number
  stage: number
  closed?: boolean
  urgent: boolean
}

function muted(inbox: FeishuInbox, route: FeishuRoute, content: string, now: number) {
  return (
    route.muteAlertsContaining.some((w) => content.includes(w)) ||
    inbox.state.alertMutes?.some(
      (m) => m.session === route.session && m.until > now && content.includes(m.phrase)
    )
  )
}

export function observeAlert(
  inbox: FeishuInbox,
  route: FeishuRoute,
  message: FeishuMessage,
  now: number
) {
  const policy = routeFingerprint(route)
  for (const rule of route.alertRules ?? []) {
    const cases = (inbox.state.incidents ??= [])
    const incident = cases.findLast(
      (c) => c.route === route.session && c.policy === policy && c.rule === rule.name && !c.closed
    )
    if (message.sender_type === 'user') {
      if (
        !incident ||
        ![message.reply_to, message.root_id].some((id) => id && incident.ids.includes(id))
      ) {
        continue
      }
      if (rule.mute?.phrases.some((w) => message.content.includes(w))) {
        ;(inbox.state.alertMutes ??= []).push({
          session: route.session,
          phrase: rule.match,
          until: now + rule.mute.minutes * 60000
        })
        incident.closed = true
      } else if (!rule.acknowledge || rule.acknowledge.some((w) => message.content.includes(w))) {
        incident.closed = true
      }
      continue
    }
    if (!message.content.includes(rule.match)) {
      continue
    }
    if (rule.recovery.some((w) => message.content.includes(w))) {
      if (incident) {
        incident.closed = true
      }
      continue
    }
    if (muted(inbox, route, message.content, now)) {
      continue
    }
    if (incident && now - incident.last > rule.staleMinutes * 60000) {
      incident.closed = true
    }
    const active =
      incident && !incident.closed
        ? incident
        : {
            route: route.session,
            rule: rule.name,
            policy,
            anchor: message,
            ids: [],
            events: [],
            opened: now,
            last: now,
            stage: 0,
            urgent: false
          }
    if (active !== incident) {
      cases.push(active)
    }
    active.ids.push(message.message_id)
    active.last = now
    active.events = active.events.filter(
      (at) => rule.burst && now - at <= rule.burst.minutes * 60000
    )
    active.events.push(now)
    let count = 0
    if (rule.countField) {
      const escaped = rule.countField.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      count = Number(
        new RegExp(`(?:^|[\\s,"{])${escaped}["\\s]*[:=]\\s*"?([0-9]+)`, 'i').exec(
          message.content
        )?.[1] ?? 0
      )
    }
    active.urgent ||= Boolean(
      (rule.burst && active.events.length >= rule.burst.count) ||
      rule.priority?.some((w) => message.content.includes(w)) ||
      (rule.countField && count >= rule.countField.threshold)
    )
  }
}

export function queueAlertReminders(config: FeishuConfig, inbox: FeishuInbox, now: number) {
  for (const incident of inbox.state.incidents ?? []) {
    const route = config.routes.find(
      (r) => r.session === incident.route && routeFingerprint(r) === incident.policy
    )
    const rule = route?.alertRules?.find((r) => r.name === incident.rule)
    if (!route || !rule || incident.closed) {
      continue
    }
    const stage = rule.stages[incident.stage]
    if (now - incident.last >= rule.staleMinutes * 60000) {
      incident.closed = true
      inbox.save()
      continue
    }
    if (
      !stage ||
      now - incident.opened < stage.afterMinutes * 60000 ||
      muted(inbox, route, incident.anchor.content, now)
    ) {
      continue
    }
    const key = ['nudge', incident.anchor.message_id, incident.rule, incident.stage].join('/')
    if (inbox.state.jobs.some((j) => j.eventKey === key)) {
      continue
    }
    const text = (incident.urgent ? 'High priority · ' : '') + stage.text
    inbox.state.jobs.push({
      message: incident.anchor,
      session: route.session,
      requestId: randomUUID(),
      received: now,
      phase: 'replying',
      policy: incident.policy,
      eventKey: key,
      alertStage: { anchor: incident.anchor.message_id, rule: rule.name, stage: incident.stage },
      mentions: stage.mentions,
      replies: [text]
    })
    inbox.save()
  }
}
export function currentAlertStage(
  inbox: FeishuInbox,
  job: { session: string; alertStage?: { anchor: string; rule: string; stage: number } },
  route: FeishuRoute,
  now: number
) {
  const pending = job.alertStage
  const incident = inbox.state.incidents?.find(
    (i) =>
      i.route === job.session &&
      i.rule === pending?.rule &&
      i.anchor.message_id === pending?.anchor &&
      i.stage === pending?.stage
  )
  const rule = route.alertRules?.find((r) => r.name === incident?.rule)
  return incident &&
    rule &&
    !incident.closed &&
    now - incident.last < rule.staleMinutes * 60000 &&
    !muted(inbox, route, incident.anchor.content, now)
    ? incident
    : undefined
}
