import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { FEISHU_ROUTING_BYTES, FEISHU_ROUTING_TOKENS } from '../feishu-message-text'
import { providerSelection } from '../feishu-classifier'
export const FeishuClassifyParams = lazyZodSchema(() => {
  const base = z
    .object({
      inputBudget: z.literal(FEISHU_ROUTING_TOKENS).optional(),
      prompt: z
        .string()
        .min(1)
        .refine(
          (s) => new TextEncoder().encode(s).length <= FEISHU_ROUTING_BYTES,
          'Feishu routing prompt exceeds its UTF-8 budget'
        )
        .optional()
    })
    .strict()
  return z.union([
    base.extend({ selection: providerSelection }),
    base.extend({
      legacySession: z.string().regex(/^orca_session_id:[a-zA-Z0-9_-]{1,256}$/),
      inputBudget: z.literal(FEISHU_ROUTING_TOKENS)
    })
  ])
})
