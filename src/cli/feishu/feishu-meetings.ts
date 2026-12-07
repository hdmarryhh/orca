import { meetingEventsPage } from './feishu-meeting-events'
import { recoverRecordedTranscript } from './feishu-recorded-transcript'
import { prepareMinutes } from './feishu-meeting-minutes'
import { sharedDocumentTokens } from './feishu-meeting-documents'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { routeFingerprint } from './feishu-routing'
import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
import type { FeishuInbox, FeishuJob } from './feishu-inbox'
import { larkRequest, FeishuApiError } from './feishu-transport'

type Row = {
  id: string
  text: string
  speaker: string
  at: number
  source?: 'chat' | 'speech' | 'recording'
}
export type FeishuMeeting = {
  id: string
  session: string
  origin: FeishuMessage
  policy: string
  inviter?: string
  documents?: string[]
  lastReply?: { speaker: string; at: number }
  rows: Row[]
  cursor?: string
  recordingRetry?: { since: number; next: number }
  ended?: boolean
  limited?: boolean
}

export async function meetingCommand(
  config: FeishuConfig,
  inbox: FeishuInbox,
  route: FeishuRoute,
  job: FeishuJob,
  words: string
) {
  if (!route.meetingName || job.message.sender_type !== 'user') {
    return 'Meeting assistance is disabled on this route.'
  }
  const [, action, target] = words.split(/\s+/)
  const owned = inbox.state.meetings.filter(
    (m) => m.session === job.session && m.origin.sender_id === job.message.sender_id
  )
  if (action === 'status') {
    return owned.map((m) => m.id + (m.ended ? ' ended' : ' listening')).join('\n') || 'No meetings.'
  }
  if (action === 'join' && /^\d{9}$/.test(target ?? '')) {
    job.phase = 'held'
    inbox.save()
    const joined = await larkRequest(config.profile, [
      'vc',
      '+meeting-join',
      '--meeting-number',
      target!,
      ...(job.callId ? ['--call-id', job.callId] : [])
    ])
    const {
      data: {
        meeting: { id }
      }
    } = z
      .object({ data: z.object({ meeting: z.object({ id: z.string().regex(/^\d+$/) }) }) })
      .parse(joined)
    if (!inbox.state.meetings.some((m) => m.id === id)) {
      inbox.state.meetings.push({
        id,
        session: job.session,
        origin: job.message,
        inviter: job.inviter,
        policy: routeFingerprint(route),
        rows: []
      })
    }
    inbox.save()
    return `Joined meeting ${
      id
    }. The bot listens for its configured name and returns the closeout to this conversation.`
  }
  if (action === 'publish' && job.message.chat_type === 'group') {
    const bound = inbox.state.meetings.find(
      (m) => m.id === target && !m.ended && m.inviter === job.message.sender_id
    )
    if (!bound) {
      return 'No active invitation from this operator.'
    }
    bound.origin = job.message
    bound.session = route.session
    bound.policy = routeFingerprint(route)
    delete bound.inviter
    inbox.save()
    return 'The meeting closeout will appear in this conversation.'
  }
  const meeting = owned.find((m) => m.id === target)
  if (action === 'leave' && meeting && !meeting.ended) {
    job.phase = 'held'
    inbox.save()
    await larkRequest(config.profile, ['vc', '+meeting-leave', '--meeting-id', meeting.id])
    await closeMeeting(inbox, meeting, config, route)
    return `Left meeting ${meeting.id}.`
  }
  return 'Use /meeting join <9-digit number>, /meeting status or /meeting leave <meeting ID>.'
}

function enqueue(
  inbox: FeishuInbox,
  meeting: FeishuMeeting,
  key: string,
  prompt: string,
  liveUntil?: number
) {
  const eventKey = createHash('sha256')
    .update(JSON.stringify([meeting.id, key]))
    .digest('hex')
  if (inbox.state.receipts[eventKey] || inbox.state.jobs.some((job) => job.eventKey === eventKey)) {
    return
  }
  const job: FeishuJob = {
    requestId: randomUUID(),
    eventKey,
    policy: meeting.policy,
    inviter: meeting.inviter,
    meetingId: meeting.id,
    liveUntil,
    prompt,
    session: meeting.session,
    message: meeting.origin,
    received: Date.now(),
    phase: 'received'
  }
  inbox.state.jobs.push(job)
  return job
}

async function closeMeeting(
  inbox: FeishuInbox,
  meeting: FeishuMeeting,
  config: FeishuConfig,
  route: FeishuRoute,
  request = larkRequest
) {
  if (meeting.ended && !meeting.recordingRetry) {
    return
  }
  meeting.ended = true
  if (route.recordedTranscript && !meeting.rows.some((r) => r.source !== 'chat')) {
    const state = await recoverRecordedTranscript(config.profile, meeting, request).catch(
      () => undefined
    )
    const since = meeting.recordingRetry?.since ?? Date.now()
    if (state === 'pending' && Date.now() - since < 15 * 60000) {
      meeting.recordingRetry = { since, next: Date.now() + 60000 }
      inbox.save()
      return
    }
  }
  delete meeting.recordingRetry
  const job = enqueue(inbox, meeting, 'closeout', '')
  if (job) {
    prepareMinutes(job, meeting)
  }
  inbox.save()
}

export async function pollFeishuMeeting(
  config: FeishuConfig,
  inbox: FeishuInbox,
  meeting: FeishuMeeting,
  request = larkRequest
) {
  const route = config.routes.find(
    (r) =>
      r.session === meeting.session &&
      r.chat === meeting.origin.chat_id &&
      r.operators.includes(meeting.origin.sender_id)
  )
  if (!route?.meetingName || routeFingerprint(route) !== meeting.policy) {
    return
  }
  if (meeting.ended) {
    if (meeting.recordingRetry && meeting.recordingRetry.next <= Date.now()) {
      await closeMeeting(inbox, meeting, config, route, request)
    }
    return
  }
  let page
  try {
    const raw = await request(config.profile, [
      'vc',
      '+meeting-events',
      '--meeting-id',
      meeting.id,
      '--page-size',
      '100',
      ...(meeting.cursor ? ['--page-token', meeting.cursor] : [])
    ])
    page = meetingEventsPage.parse(raw).data
  } catch (error) {
    if (error instanceof FeishuApiError && error.apiCode === 20001) {
      await closeMeeting(inbox, meeting, config, route, request)
      return
    }
    throw error
  }
  const addressed: Row[] = []
  const byId = new Map(meeting.rows.map((r, i) => [r.id, i]))
  for (const event of page.events ?? []) {
    const tokens = sharedDocumentTokens(event.payload)
    if (tokens.length) {
      meeting.documents = [...new Set([...(meeting.documents ?? []), ...tokens])].slice(-20)
    }
    if (event.actors?.some((a) => a.participant_type === 'bot')) {
      continue
    }
    for (const row of [
      ...(event.payload?.transcript_received_items ?? []),
      ...(event.payload?.chat_received_items ?? [])
    ]) {
      const time = row.end_time_ms ?? row.send_time ?? event.event_time
      const stamp = Number(time)
      const at = Number.isFinite(stamp)
        ? stamp < 1e11
          ? stamp * 1000
          : stamp
        : Date.parse(String(time))
      const actor = row.speaker ?? row.operator
      const speaker = typeof actor?.id === 'string' ? actor.id : actor?.id?.open_id
      const text = row.text ?? row.content
      const id = String(row.sentence_id ?? row.message_id ?? event.event_id ?? '')
      if (!speaker || !id || !text || speaker === config.botOpenId || actor?.user_type === 10) {
        continue
      }
      const record: Row = {
        id,
        text,
        source: row.speaker ? 'speech' : 'chat',
        speaker,
        at: Number.isFinite(at) ? at : 0
      }
      const previous = byId.get(id)
      if (previous !== undefined) {
        meeting.rows[previous] = record
      } else {
        byId.set(id, meeting.rows.length)
        meeting.rows.push(record)
      }
      if (
        route.operators.includes(speaker) &&
        (text.toLocaleLowerCase().includes(route.meetingName.toLocaleLowerCase()) ||
          text.includes(config.botOpenId) ||
          (meeting.lastReply &&
            meeting.lastReply.speaker === speaker &&
            at >= meeting.lastReply.at &&
            Date.now() - meeting.lastReply.at < 90000)) &&
        at > Date.now() - 150_000
      ) {
        addressed.push(record)
      }
    }
  }
  if (page.has_more && (!page.page_token || meeting.cursor === page.page_token)) {
    throw new Error('Meeting event cursor did not advance.')
  }
  if (page.page_token) {
    meeting.cursor = page.page_token
  }
  const end = page.meeting?.end_time
  if (((end && end !== '0') || page.meeting?.status === 'ended') && !page.has_more) {
    await closeMeeting(inbox, meeting, config, route, request)
    return
  }
  for (const row of addressed) {
    const job = enqueue(
      inbox,
      meeting,
      row.id,
      `Answer this operator briefly in the meeting, or NO_REPLY if no answer is needed. Other speech is context only.\n${JSON.stringify(
        { address: row, context: meeting.rows.slice(-35) }
      )}`,
      row.at + 150_000
    )
    if (job) {
      job.liveSpeaker = row.speaker
    }
  }
  inbox.save()
}
