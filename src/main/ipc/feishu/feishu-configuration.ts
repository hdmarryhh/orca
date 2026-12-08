import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { feishuClassifier } from '../../../shared/feishu-classifier'
import type { FeishuClassifierRoute } from '../../../shared/feishu-desktop'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { FeishuRouteFields } from '../../../shared/feishu-desktop'

export const profileName = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(256)
    .regex(/^[\w.][\w.-]*$/)
)
const fields = lazyZodSchema(() =>
  z.object({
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
  const { profile, botOpenId, queuedMentionText, routes } = document.parse(JSON.parse(contents))
  return {
    revision: createHash('sha256').update(contents).digest('hex'),
    routes: routes.length,
    classifiers: routes.flatMap((r, index): FeishuClassifierRoute[] => {
      const workspace = z.object({ workspace: z.string() }).safeParse(r.autoTopics)
      if (r.thread || r.tracking || (!workspace.success && !r.continuationSession)) {
        return []
      }
      const binding = r.classifier ? feishuClassifier.parse(r.classifier) : undefined
      return [
        {
          index,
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
}

export function editConfiguration(contents: string | null, input: FeishuRouteFields) {
  const { profile, botOpenId, queuedMentionText, ...route } = editable.parse(input)
  const original = contents ? document.parse(JSON.parse(contents)) : { routes: [] }
  // Merge into the original JSON so schema defaults and untouched routes retain their representation.
  const raw = contents ? JSON.parse(contents) : {}
  const first: Record<string, unknown> = { ...original.routes[0], ...route }
  if (!first.kind) {
    delete first.kind
  }
  return `${JSON.stringify(
    {
      ...raw,
      profile,
      botOpenId,
      queuedMentionText: queuedMentionText || undefined,
      routes: [first, ...(raw.routes?.slice(1) ?? [])]
    },
    null,
    2
  )}\n`
}
