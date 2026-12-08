import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const FEISHU_CLASSIFIER_PREFIX = 'feishu-router-'
export const feishuModel = lazyZodSchema(() =>
  z
    .object({
      agent: z.string().min(1).max(128),
      model: z.string().min(1).max(1024),
      connection: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .strict()
)
export const feishuClassifier = lazyZodSchema(() =>
  feishuModel.extend({
    session: z.string().regex(/^orca_session_id:feishu-router-[a-f0-9]{32}-[a-f0-9]{32}$/)
  })
)
