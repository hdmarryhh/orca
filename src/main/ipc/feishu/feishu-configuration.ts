import { feishuApplications } from '../../../shared/feishu-configuration'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { feishuClassifier } from '../../../shared/feishu-classifier'
import type { FeishuClassifierRoute, FeishuRouteFields } from '../../../shared/feishu-desktop'
import { createHash } from 'node:crypto'
import { z } from 'zod'

export const profileName = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .regex(/^[\w.][\w.-]*$/)
)
const fields = lazyZodSchema(() =>
  z.object({
    orcaBotId: z.string().trim().min(1).max(256).optional(),
    chat: z.string().regex(/^oc_[\w-]+$/),
    kind: z.enum(['group', 'p2p', '']).default(''),
    operators: z.array(z.string().regex(/^ou_[\w-]+$/)).min(1),
    session: z.string().regex(/^orca_session_id:[\w-]+$/)
  })
)
export const editable = lazyZodSchema(() =>
  fields
    .extend({
      profile: profileName,
      botOpenId: z.string().regex(/^ou_[\w-]+$/),
      queuedMentionText: z.string().trim().default('')
    })
    .strict()
)
const document = lazyZodSchema(() =>
  z
    .object({ profile: profileName, botOpenId: z.string(), routes: z.array(fields.loose()).min(1) })
    .loose()
)

export function projectConfiguration(contents: string) {
  let offset = 0
  const bots = feishuApplications(JSON.parse(contents)).map((value) => {
    const { profile, botOpenId, queuedMentionText, routes } = document.parse(value)
    const start = offset
    offset += routes.length
    return {
      routes: routes.length,
      bindings: routes.flatMap((r) =>
        r.orcaBotId ? [{ botId: r.orcaBotId, session: r.session }] : []
      ),
      classifiers: routes.flatMap((r, index): FeishuClassifierRoute[] => {
        const workspace = z.object({ workspace: z.string() }).safeParse(r.autoTopics)
        if (r.thread || r.tracking || (!workspace.success && !r.continuationSession)) {
          return []
        }
        const binding = r.classifier ? feishuClassifier.parse(r.classifier) : undefined
        return [
          {
            index: start + index,
            routeIndex: index,
            businessSession: r.session,
            chat: r.chat,
            workspace: workspace.data?.workspace,
            session:
              binding?.session ??
              (typeof r.continuationSession === 'string' ? r.continuationSession : undefined),
            ...(binding
              ? {
                  selection: {
                    agent: binding.agent,
                    model: binding.model,
                    connection: binding.connection
                  },
                  current: `${binding.agent} · ${binding.model}`
                }
              : {})
          }
        ]
      }),
      fields: editable.parse({ ...fields.parse(routes[0]), profile, botOpenId, queuedMentionText })
    }
  })
  return { revision: createHash('sha256').update(contents).digest('hex'), bots }
}

export function editConfiguration(
  contents: string | null,
  input: FeishuRouteFields,
  bot = 0,
  rebuild = false
) {
  const { profile, botOpenId, queuedMentionText, ...route } = editable.parse(input)
  const applications = contents
    ? z.array(z.record(z.string(), z.unknown())).parse(feishuApplications(JSON.parse(contents)))
    : []
  if (bot < 0 || !Number.isInteger(bot) || bot > applications.length) {
    throw new Error('Unknown Feishu application.')
  }
  const raw = rebuild ? undefined : applications[bot]
  const original = raw
    ? z
        .object({ routes: z.array(z.record(z.string(), z.unknown())), botOpenId: z.string() })
        .parse(raw)
    : undefined
  if (original && original.botOpenId !== botOpenId) {
    throw new Error('Do not transfer route grants to a different Feishu bot.')
  }
  const first: Record<string, unknown> = {
    ...original?.routes[0],
    ...route,
    orcaBotId: route.orcaBotId
  }
  if (!first.kind) {
    delete first.kind
  }
  applications[bot] = {
    ...raw,
    profile,
    botOpenId,
    queuedMentionText: queuedMentionText || undefined,
    routes: [first, ...(original?.routes.slice(1) ?? [])]
  }
  const [primary, ...others] = applications
  return `${JSON.stringify({ ...primary, additionalBots: others.length ? others : undefined }, null, 2)}\n`
}
