import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { acceptsBotChat } from '../../shared/feishu-bot-identity'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import { classifyFeishu } from './feishu-local-provider'
import { isProviderBinding } from '../../shared/feishu-classifier'
import { FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import type { RuntimeClient } from '../runtime/client'
import { classifierSession, type FeishuConfig, type FeishuRoute } from './feishu-routing'

export async function verifyBotChat(
  client: Pick<RuntimeClient, 'call'>,
  route: FeishuRoute,
  session: string
) {
  const botId = route.orcaBotId
  if (!botId) {
    return
  }
  const { result } = await client.call<{ chats: BotChatRow[] }>('bots.chats', {
    botId,
    excludeWorkers: true
  })
  if (!result.chats.some((chat) => acceptsBotChat(chat, session))) {
    throw new Error('The Orca chat does not belong to the selected Bot or is unavailable.')
  }
}

export async function checkFeishuRoutes(
  config: FeishuConfig,
  client: RuntimeClient,
  canonical = false
) {
  const paused: string[] = []
  for (const route of config.routes) {
    if (route.orcaBotId) {
      await verifyBotChat(client, route, route.session)
      if (route.autoTopics || route.meetingWorkspace) {
        const { result } = await client.call<{ bots: { id: string; folderWorkspaceId: string }[] }>(
          'bots.list'
        )
        const bot = result.bots.find((b) => b.id === route.orcaBotId)
        if (
          !bot ||
          [route.autoTopics, route.meetingWorkspace].some(
            (w) => w && w.workspace !== `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
          )
        ) {
          throw new Error('Automatic chats must use the selected Bot home workspace ID.')
        }
      }
    }
    const session = classifierSession(route)
    if (session && !isProviderBinding(session)) {
      const probe = await client
        .call<{ rebindRequired?: boolean }>('feishu.classify', {
          legacySession: session,
          inputBudget: FEISHU_ROUTING_TOKENS
        })
        .catch(() => null)
      if (!probe || probe.result.rebindRequired) {
        paused.push(route.chat)
      }
    }
    if (route.classifier && isProviderBinding(route.classifier.session)) {
      const { agent, model, connection } = route.classifier
      await classifyFeishu(client, { selection: { agent, model, connection } })
    }
  }
  for (const id of config.routes.flatMap((r) => [
    r.session,
    ...(classifierSession(r) && !paused.includes(r.chat) && !isProviderBinding(classifierSession(r))
      ? [classifierSession(r)!]
      : [])
  ])) {
    const { result } = await client.call<{ kind: string; orcaSessionId: string }>('agent.show', {
      id
    })
    if (result.kind !== 'chat' || (canonical && id !== `orca_session_id:${result.orcaSessionId}`)) {
      throw new Error('Feishu delivery requires a dedicated Orca chat.')
    }
  }
  const rebindEntry =
    'Settings → Integrations → Feishu connector → Configure → Provider account → Apply model'
  return {
    ok: true,
    routes: config.routes.length,
    ...(paused.length ? { paused, rebindEntry, reason: 'legacyBindingUnverified' } : {})
  }
}
