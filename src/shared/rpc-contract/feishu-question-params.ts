import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FeishuQuestionSource = lazyZodSchema(() =>
  z
    .object({
      secret: z.string().uuid(),
      session: z.string().min(1).max(256),
      sender: z.string().regex(/^ou_[\w-]{1,256}$/)
    })
    .strict()
)

export const FeishuQuestionsParams = lazyZodSchema(() =>
  z
    .object({
      sources: z.array(FeishuQuestionSource).min(1).max(100)
    })
    .strict()
)

export const FeishuAnswerParams = lazyZodSchema(() =>
  z
    .object({
      source: FeishuQuestionSource,
      event: z.number().int().positive(),
      line: z.number().int().min(0).max(4),
      answer: z.string().trim().min(1).max(1000),
      message: z.string().regex(/^om_[\w-]{1,256}$/)
    })
    .strict()
)

export type FeishuSourceProof = z.infer<typeof FeishuQuestionSource>
export type FeishuQuestionLine = {
  request: string
  event: number
  line: number
  prompt: string
  options: string[]
  multi: boolean
}
