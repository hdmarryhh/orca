import { z } from 'zod'

const phrase = z.string().min(1).max(256)
export const alertRule = z
  .object({
    name: phrase,
    match: phrase,
    recovery: z.array(phrase).min(1),
    burst: z
      .object({ count: z.number().int().positive(), minutes: z.number().positive() })
      .optional(),
    priority: z.array(phrase).optional(),
    countField: z.object({ name: phrase, threshold: z.number().positive() }).optional(),
    acknowledge: z.array(phrase).optional(),
    mute: z
      .object({ phrases: z.array(phrase).min(1), minutes: z.number().positive().max(43200) })
      .optional(),
    staleMinutes: z.number().positive().max(43200),
    stages: z
      .array(
        z
          .object({
            afterMinutes: z.number().positive(),
            mentions: z.array(z.string().regex(/^ou_[\w-]+$/)),
            text: phrase
          })
          .strict()
      )
      .max(10)
  })
  .strict()
  .refine(
    (r) =>
      r.stages.every(
        (s, i) =>
          s.afterMinutes < r.staleMinutes &&
          (i === 0 || s.afterMinutes > r.stages[i - 1]!.afterMinutes)
      ),
    'Stages must have increasing times before expiry.'
  )
