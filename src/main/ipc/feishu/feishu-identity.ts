import { z } from 'zod'
import { acceptsBotChat, feishuBotOpenId } from '../../../shared/feishu-bot-identity'
import { FeishuFailure, runLark, runOrca } from './feishu-process'
import type { FeishuApplication } from '../../../shared/feishu-desktop'

export async function readBotIdentity(profile: string) {
  const data = JSON.parse(
    await runLark(
      ['--profile', profile, 'api', 'GET', '/open-apis/bot/v3/info/', '--as', 'bot'],
      'identity'
    )
  )
  const botOpenId = feishuBotOpenId(data)
  if (
    !botOpenId ||
    data.ok === false ||
    (data.code !== undefined && data.code !== 0) ||
    (data.data?.code !== undefined && data.data.code !== 0)
  ) {
    throw new FeishuFailure('identity')
  }

  return botOpenId
}

export async function verifyApplications(applications: FeishuApplication[], botIds: Set<string>) {
  await Promise.all(
    applications.map(async ({ fields }) => {
      if ((await readBotIdentity(fields.profile)) !== fields.botOpenId) {
        throw new FeishuFailure('identityMismatch')
      }
    })
  )
  const bindings = applications.flatMap((app) => app.bindings)
  for (const bot of new Set(bindings.map((b) => b.botId))) {
    if (!botIds.has(bot)) {
      throw new FeishuFailure('botMismatch')
    }
    const data = await runOrca(['bot', 'chats', '--bot', bot], 'botMismatch')
    const chat = z.object({
      id: z.string(),
      closed: z.boolean(),
      homeOf: z.union([z.literal('owner'), z.object({ accountId: z.string() })]).optional()
    })
    const parsed = z.object({ result: z.object({ chats: z.array(chat) }) }).safeParse(data)
    if (
      !parsed.success ||
      bindings.some(
        (b) =>
          b.botId === bot && !parsed.data.result.chats.some((c) => acceptsBotChat(c, b.session))
      )
    ) {
      throw new FeishuFailure('botMismatch')
    }
  }
}
