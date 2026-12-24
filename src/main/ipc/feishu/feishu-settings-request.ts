import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { providerSelection } from '../../../shared/feishu-classifier'
import { editable, profileName } from './feishu-configuration'
const revision = lazyZodSchema(() => z.string().length(64).nullable())
export const feishuSettingsRequest = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.enum(['read', 'status', 'choices', 'check', 'start', 'stop']) }).strict(),
    z
      .object({
        action: z.literal('providers'),
        route: z.number().int().nonnegative(),
        revision: z.string().length(64)
      })
      .strict(),
    z
      .object({
        action: z.literal('models'),
        agent: z.string().max(128),
        connection: z.string().max(256),
        route: z.number().int().nonnegative(),
        revision: z.string().length(64)
      })
      .strict(),
    z
      .object({
        action: z.literal('applyModel'),
        route: z.number().int().nonnegative(),
        revision: z.string().length(64),
        selection: providerSelection
      })
      .strict(),
    z.object({ action: z.literal('identity'), profile: profileName }).strict(),
    z
      .object({
        action: z.literal('profile'),
        profile: profileName,
        appId: z.string().regex(/^cli_[\w-]+$/),
        secret: z
          .string()
          .min(1)
          .max(4096)
          .regex(/^[^\r\n\0]+$/),
        brand: z.enum(['feishu', 'lark'])
      })
      .strict(),
    z
      .object({
        action: z.literal('save'),
        bot: z.number().int().nonnegative().optional(),
        rebuild: z.boolean().optional(),
        fields: editable,
        revision
      })
      .strict(),
    z
      .object({
        action: z.literal('import'),
        contents: z
          .string()
          .min(1)
          .max(1024 * 1024),
        revision
      })
      .strict()
  ])
)
