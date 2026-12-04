import { z } from 'zod'

const identity = z.object({
  id: z.union([z.string(), z.object({ open_id: z.string().optional() })]).optional(),
  user_type: z.number().optional()
})
const item = z.object({
  sentence_id: z.union([z.number(), z.string()]).optional(),
  message_id: z.string().optional(),
  speaker: identity.optional(),
  operator: identity.optional(),
  text: z.string().optional(),
  end_time_ms: z.coerce.number().optional(),
  send_time: z.union([z.number(), z.string()]).optional(),
  content: z.string().optional()
})
export const meetingEventsPage = z.object({
  data: z.object({
    meeting: z
      .object({
        status: z.string().optional(),
        end_time: z.union([z.string(), z.number()]).optional()
      })
      .optional(),
    events: z
      .array(
        z.object({
          actors: z.array(z.object({ participant_type: z.string().optional() })).optional(),
          event_id: z.string().optional(),
          event_time: z.union([z.number(), z.string()]).optional(),
          payload: z
            .object({
              transcript_received_items: z.array(item).optional(),
              chat_received_items: z.array(item).optional()
            })
            .passthrough()
            .optional()
        })
      )
      .nullable(),
    page_token: z.string().optional(),
    has_more: z.boolean().optional()
  })
})
