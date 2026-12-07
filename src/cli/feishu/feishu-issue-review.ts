import { feishuMembers } from './feishu-members'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { FeishuInbox } from './feishu-inbox'
import { routeFingerprint, type FeishuConfig, type FeishuRoute } from './feishu-routing'
import { larkRequest } from './feishu-transport'
import { workingTime } from './feishu-tracking'

export type IssueReview = {
  preview?: Record<string, { anchor: string; mentions: string[]; reason: string }>
  day: string
  policy: string
  cursor?: string
  done?: boolean
}

const records = z.object({
  items: z.array(z.object({ record_id: z.string(), fields: z.record(z.string(), z.unknown()) })),
  has_more: z.boolean(),
  page_token: z.string().optional()
})
const members = z.array(z.object({ id: z.string().regex(/^ou_[\w-]+$/) }))
const anchors = z.object({
  items: z.array(
    z.object({ chat_id: z.string(), message_id: z.string(), deleted: z.boolean().optional() })
  )
})

function apiData<T>(response: unknown, schema: z.ZodType<T>): T {
  const wrapped = z.object({ data: schema }).safeParse(response)
  return wrapped.success
    ? wrapped.data.data
    : z.object({ data: z.object({ data: schema }) }).parse(response).data.data
}

export async function reviewFeishuIssues(
  config: FeishuConfig,
  route: FeishuRoute,
  inbox: FeishuInbox,
  now: number
) {
  const tracking = route.tracking,
    table = tracking?.register,
    review = table?.review
  if (
    !tracking ||
    !table ||
    !review ||
    route.kind !== 'group' ||
    route.thread ||
    !route.operators.includes(review.operator) ||
    !workingTime(tracking, now)
  ) {
    return
  }
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tracking.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now)
  const part = (kind: string) => local.find((p) => p.type === kind)?.value
  const day = [part('year'), part('month'), part('day')].join('-')
  if (Number(part('hour')) < review.hour) {
    return
  }
  const policy = routeFingerprint(route)
  const reviews = (inbox.state.issueReviews ??= {})
  let scan = reviews[route.session]
  if (!scan || scan.day !== day || scan.policy !== policy) {
    scan = reviews[route.session] = { day, policy }
  }
  if (scan.done) {
    return
  }
  const raw = await larkRequest(config.profile, [
    'api',
    'GET',
    `/open-apis/bitable/v1/apps/${table.base}/tables/${table.table}/records`,
    '--params',
    JSON.stringify({ page_size: 50, ...(scan.cursor ? { page_token: scan.cursor } : {}) })
  ])
  const page = apiData(raw, records)
  const audience = await feishuMembers(config.profile, route.chat)
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: tracking.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  for (const row of page.items) {
    const status = row.fields[review.statusField],
      due = row.fields[review.dueField],
      owners = members.safeParse(row.fields[review.ownerField])
    if (typeof status !== 'string' || review.resolvedValues.includes(status)) {
      continue
    }
    const assignees = owners.success
      ? owners.data.map((p) => p.id).filter((id) => audience.has(id))
      : []
    const reason = !assignees.length
      ? 'Assign an owner.'
      : due == null
        ? 'Set an expected resolution date.'
        : typeof due === 'number' &&
            Number.isFinite(new Date(due).getTime()) &&
            date.format(due) <= day
          ? 'Update progress on the due issue.'
          : null
    if (!reason || (!assignees.length && !audience.has(review.operator))) {
      continue
    }
    const source = row.fields[table.sourceField]
    const anchor =
      typeof source === 'string'
        ? source
        : z
            .array(z.object({ text: z.string() }))
            .safeParse(source)
            .data?.map((r) => r.text)
            .join('')
    if (!anchor || !/^om_[\w-]+$/.test(anchor)) {
      continue
    }
    const eventKey = createHash('sha256')
      .update(JSON.stringify([route.session, table.base, table.table, row.record_id, day]))
      .digest('hex')
    if (inbox.state.receipts[eventKey] || inbox.state.jobs.some((j) => j.eventKey === eventKey)) {
      continue
    }
    const checked = apiData(
      await larkRequest(config.profile, ['api', 'GET', `/open-apis/im/v1/messages/${anchor}`]),
      anchors
    )
    if (
      !checked.items.some((m) => m.chat_id === route.chat && m.message_id === anchor && !m.deleted)
    ) {
      continue
    }
    const text = `${reason}\nhttps://${config.brand === 'lark' ? 'www.larksuite.com' : 'www.feishu.cn'}/base/${table.base}?table=${table.table}&record=${encodeURIComponent(row.record_id)}`
    if (table.preview) {
      ;(scan.preview ??= {})[row.record_id] = {
        anchor,
        mentions: assignees.length ? assignees : [review.operator],
        reason
      }
      continue
    }
    inbox.state.jobs.push({
      message: {
        type: 'im.message.receive_v1',
        message_type: 'issue_review',
        chat_type: 'group',
        chat_id: route.chat,
        message_id: anchor,
        sender_type: 'user',
        sender_id: review.operator,
        content: text
      },
      session: route.session,
      eventKey,
      policy,
      requestId: randomUUID(),
      received: now,
      phase: 'replying',
      replies: [text],
      mentions: assignees.length ? assignees : [review.operator]
    })
    inbox.save()
  }
  if (page.has_more && (!page.page_token || page.page_token === scan.cursor)) {
    throw new Error('Feishu issue review cursor did not advance.')
  }
  scan.cursor = page.page_token
  scan.done = !page.has_more
  inbox.save()
}
