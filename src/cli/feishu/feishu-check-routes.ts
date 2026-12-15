import { isProviderBinding } from '../../shared/feishu-classifier'
import { FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import type { RuntimeClient } from '../runtime/client'
import { classifierSession, type FeishuConfig } from './feishu-routing'

export async function checkFeishuRoutes(
  config: FeishuConfig,
  client: RuntimeClient,
  json: boolean
) {
  const paused: string[] = []
  for (const route of config.routes) {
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
      await client.call('feishu.classify', { selection: { agent, model, connection } })
    }
  }
  for (const id of config.routes.flatMap((r) => [
    r.session,
    ...(classifierSession(r) && !paused.includes(r.chat) && !isProviderBinding(classifierSession(r))
      ? [classifierSession(r)!]
      : [])
  ])) {
    const { result } = await client.call<{ kind: string }>('agent.show', { id })
    if (result.kind !== 'chat') {
      throw new Error('Feishu delivery requires a dedicated Orca chat.')
    }
  }
  const rebindEntry =
    'Settings → Integrations → Feishu connector → Configure → Provider account → Apply model'
  if (paused.length && !json) {
    console.warn(
      `Ordinary routing paused because the legacy account, model or input limit could not be verified. Rebind in ${rebindEntry}.`
    )
  }
  console.log(
    json
      ? JSON.stringify({
          ok: true,
          routes: config.routes.length,
          ...(paused.length ? { paused, rebindEntry, reason: 'legacyBindingUnverified' } : {})
        })
      : `Feishu bot verified. ${config.routes.length} Orca chat routes resolved.`
  )
}
