import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import { classifierProviderScope } from './feishu-classifier-connection'
import { createHash, randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { FeishuModel } from '../../../shared/feishu-desktop'
import { FEISHU_CLASSIFIER_PREFIX } from '../../../shared/feishu-classifier'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function classifierConnection(runtime: OrcaRuntimeService, agent: string, workspace: string) {
  const settings = runtime.requireStore().getSettings()
  const home = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
  const selected =
    agent === 'codex'
      ? normalizeCodexRuntimeSelection(settings).host
      : agent === 'claude'
        ? normalizeClaudeRuntimeSelection(settings).host
        : null
  const env = runtime.structuredAgentLaunchEnv(agent, settings)
  const configured = await classifierProviderScope(agent, home, workspace)
  const base = hash([
    agent,
    home,
    selected,
    Object.entries(env).sort(),
    isTuiAgent(agent) ? settings.agentCmdOverrides?.[agent] : null
  ])
  return (model: string) => hash([base, configured(model)])
}

const prefix = ({ agent, model, connection }: FeishuModel) =>
  `${FEISHU_CLASSIFIER_PREFIX + hash([agent, model, connection]).slice(0, 32)}-`

export const newClassifierSessionId = (selection: FeishuModel) =>
  prefix(selection) + randomUUID().replaceAll('-', '')

export async function classifierModels(
  runtime: OrcaRuntimeService,
  agent: string,
  workspace: string
) {
  if (
    isTuiAgent(agent) &&
    !isTuiAgentEnabled(agent, runtime.requireStore().getSettings().disabledTuiAgents)
  ) {
    return []
  }
  const catalog = await runtime.structuredAgentModelCatalog()
  const workspacePath = await runtime.resolveStructuredAgentCatalogWorkspacePath(workspace)
  if (!workspacePath || !catalog) {
    return []
  }
  const connection = await classifierConnection(runtime, agent, workspacePath)
  const listing = await catalog.read({
    agent,
    workspacePath,
    waitForListing: true,
    progress: false,
    relist: true
  })
  if (
    listing.origin === 'unknown' ||
    listing.unavailable ||
    listing.listingInProgress ||
    listing.waitExpired
  ) {
    return []
  }
  const current = await classifierConnection(runtime, agent, workspacePath)
  return listing.models
    .filter(({ id }) => id && connection(id) === current(id))
    .map(({ id, label }) => ({ agent, model: id, label, connection: current(id) }))
}

export async function classifierReady(runtime: OrcaRuntimeService, sessionId: string) {
  const record = (await runtime.openAgentSessionRecordStore()).getConversation(sessionId)
  const model = record?.options?.model
  if (!record || !model) {
    return false
  }
  const agent = record.provider
  const rows = await classifierModels(runtime, agent, `id:${record.location.workspaceId}`)
  return rows.some((row) => row.model === model && sessionId.startsWith(prefix(row)))
}
