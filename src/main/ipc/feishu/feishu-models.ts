import { legacyRoutingRequest } from '../../feishu/feishu-legacy-provider'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { FeishuClassifierRoute, FeishuModel } from '../../../shared/feishu-desktop'
import { isProviderBinding } from '../../../shared/feishu-classifier'
import { requireStructuredHost } from '../../bots/bot-structured-host'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { routingProviderRequest } from '../../feishu/feishu-provider-accounts'
import { FeishuFailure } from './feishu-process'
async function classifierRecord(runtime: OrcaRuntimeService, session?: string) {
  if (!session || isProviderBinding(session)) {
    return
  }
  const target = await resolveAgentConversation(runtime, session).catch(() => null)
  return target?.kind === 'chat' ? target.record : undefined
}

export async function describeRoute(runtime: OrcaRuntimeService, route: FeishuClassifierRoute) {
  const record = await classifierRecord(runtime, route.session)
  if (route.session && !isProviderBinding(route.session)) {
    route.rebindRequired = !(await legacyRoutingRequest(runtime, route.session).catch(
      () => undefined
    ))
  }
  if (record) {
    route.workspace = `id:${record.location.workspaceId}`
    if (!route.selection) {
      const model =
        record.options?.model ??
        (
          await (
            await requireStructuredHost(runtime)
          )
            .readOptions(record.sessionId)
            .catch(() => null)
        )?.current.model
      route.current = [record.provider, model].filter(Boolean).join(' · ')
      if (!model) {
        route.modelUnreported = true
      }
    }
  }
  if (!route.workspace) {
    const business = await classifierRecord(runtime, route.businessSession)
    if (business) {
      route.workspace = `id:${business.location.workspaceId}`
    }
  }
  return route
}

export async function prepareClassifier(runtime: OrcaRuntimeService, selection: FeishuModel) {
  try {
    const { reply } = await routingProviderRequest(runtime, selection, {
      model: selection.model,
      prompt: 'Reply only READY.'
    })
    if (reply !== 'READY') {
      throw new Error('Verification failed')
    }
    return { ...selection, session: `feishu-provider-${randomUUID()}` }
  } catch {
    throw new FeishuFailure('modelError')
  }
}
