import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { providerSelection } from '../feishu-classifier'
export const FeishuClassifyParams = lazyZodSchema(() =>
  z
    .object({
      selection: providerSelection,
      prompt: z.string().min(1).max(128000).optional()
    })
    .strict()
)
