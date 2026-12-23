import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const FEISHU_CLASSIFIER_PREFIX = 'feishu-router-'
export function withFeishuClassifierPolicy<T>(resolve?: (id: string) => T | null) {
  return (id: string): T | 'reply-only' | null =>
    id.startsWith(FEISHU_CLASSIFIER_PREFIX) ? 'reply-only' : (resolve?.(id) ?? null)
}

export const providerSelection = lazyZodSchema(() =>
  z
    .object({
      agent: z.enum(['codex', 'gemini']),
      connection: z.string().min(1).max(256),
      model: z.string().min(1).max(1024)
    })
    .strict()
)
export const providerBinding = lazyZodSchema(() =>
  providerSelection.extend({
    session: z.string().regex(/^feishu-provider-[0-9a-f-]{36}$/)
  })
)
export const feishuClassifier = lazyZodSchema(() =>
  z.union([
    providerBinding,
    z
      .object({
        agent: z.string().min(1).max(128),
        model: z.string().min(1).max(1024),
        connection: z.string().regex(/^[a-f0-9]{64}$/),
        session: z.string().regex(/^orca_session_id:feishu-router-[a-f0-9]{32}-[a-f0-9]{32}$/)
      })
      .strict()
  ])
)
export const isProviderBinding = (session?: string) =>
  session?.startsWith('feishu-provider-') === true
