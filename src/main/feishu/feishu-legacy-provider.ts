import { resolve } from 'node:path'
import { FEISHU_CLASSIFIER_PREFIX } from '../../shared/feishu-classifier'
import { normalizeCodexRuntimeSelection } from '../codex-accounts/account-management/runtime-selection'
import { CodexManagedHomePath } from '../codex-accounts/managed-homes/codex-managed-home-path'
import { classifierReady } from '../runtime/agent-session/feishu-classifier-model'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { codexProviderRequest } from './feishu-codex-provider'
import { codexAccounts } from './feishu-provider-accounts'

export async function legacyRoutingRequest(
  runtime: OrcaRuntimeService,
  session: string,
  prompt?: string
) {
  const id = session.slice('orca_session_id:'.length)
  const record = (await runtime.openAgentSessionRecordStore()).getConversation(id)
  const settings = runtime.requireStore().getSettings()
  const model = record?.options?.model
  if (
    !record ||
    !model ||
    record.provider !== 'codex' ||
    record.location.wslDistro ||
    record.launchArgs?.length ||
    settings.agentCmdOverrides?.codex
  ) {
    return
  }
  const signed = id.startsWith(FEISHU_CLASSIFIER_PREFIX)
  if (signed && !(await classifierReady(runtime, id))) {
    return
  }
  const home = signed
    ? await runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
    : (record.launchedAccount?.accountHome ?? record.accountHome)
  if (!('path' in home) || home.variable !== 'CODEX_HOME') {
    return
  }
  const saved = settings.codexManagedAccounts?.find(
    (a) => resolve(a.managedHomePath) === resolve(home.path)
  )
  if (saved && !(await new CodexManagedHomePath().readHostOwnership(home.path, saved.id))) {
    return
  }
  // Unsigned shared homes cannot attest which account originally owned the classifier.
  if (!signed && !saved) {
    return
  }
  const expected = signed ? normalizeCodexRuntimeSelection(settings).host : saved?.id
  if (saved && saved.id !== expected) {
    return
  }
  const account = (await codexAccounts(runtime)).find(
    (a) => (a.managed || null) === (expected ?? null)
  )
  if (!account?.host || !account.email || !account.workspace) {
    return
  }
  const cwd =
    record.launchDirectory ??
    (await runtime.resolveStructuredAgentCatalogWorkspacePath(`id:${record.location.workspaceId}`))
  if (!cwd) {
    return
  }
  const result = await codexProviderRequest(
    runtime,
    { home: home.path, email: account.email, workspace: account.workspace },
    prompt ? { model, prompt } : undefined,
    cwd
  )
  if (
    !result.models.some((m) => m.id === model) ||
    (signed && !(await classifierReady(runtime, id)))
  ) {
    return
  }
  return result
}
