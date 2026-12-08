import { createHash } from 'node:crypto'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { FeishuModel, FeishuProvider } from '../../shared/feishu-desktop'
import { getSystemCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import { CodexManagedHomePath } from '../codex-accounts/managed-homes/codex-managed-home-path'
import { codexProviderRequest } from './feishu-codex-provider'
import { geminiProviderRequest, routingGeminiKey } from './feishu-gemini-provider'
import { getAntigravityAccountService } from '../antigravity/native-account-host'

function accountIdentity(email: string | null, workspace?: string | null) {
  return createHash('sha256')
    .update(JSON.stringify([email?.toLowerCase(), workspace]))
    .digest('hex')
}

async function codexAccounts(runtime: OrcaRuntimeService) {
  const roster = await runtime.getCodexAccountsSnapshot()
  const system = roster.systemDefault
  const rows = roster.accounts.map((a) => ({
    id: `codex:account:${a.id}:${accountIdentity(a.email, a.providerAccountId)}`,
    label: `Codex · ${a.displayName || a.email}`,
    email: a.email,
    workspace: a.providerAccountId,
    managed: a.id,
    host: a.managedHomeRuntime !== 'wsl'
  }))
  if (system && (system.hasAuth || system.authKind === 'api-key')) {
    rows.push({
      id: `codex:system:${accountIdentity(system.email, system.providerAccountId)}`,
      label: `Codex · System default${system.email ? ` · ${system.email}` : ''}`,
      email: system.email ?? '',
      workspace: system.authKind === 'oauth' ? system.providerAccountId : null,
      managed: '',
      host: true
    })
  }
  return rows
}

export async function routingProviders(runtime: OrcaRuntimeService) {
  const settings = runtime.requireStore().getSettings()
  const [codex, agy, gemini] = await Promise.all([
    codexAccounts(runtime),
    getAntigravityAccountService({ runtime: 'host' }).then((service) => service.listAccounts()),
    routingGeminiKey(runtime)
  ])
  const providers: FeishuProvider[] = codex.map((a) => ({
    id: a.id,
    agent: 'codex',
    label: a.label,
    reason: !a.host || !a.workspace || !a.email ? 'unsupported' : undefined
  }))
  if (gemini) {
    providers.push({ id: gemini.id, agent: 'gemini', label: 'Gemini API · Antigravity' })
  }
  const unavailable = (
    id: string,
    label: string,
    reason: FeishuProvider['reason'] = 'unsupported'
  ) => providers.push({ id, agent: id.split(':')[0], label, reason })
  const claude = runtime.getClaudeAccountsSnapshot()
  for (const a of claude.accounts) {
    unavailable(
      `claude:${a.id}`,
      `Claude · ${a.displayName || a.email}`,
      a.needsSignIn ? 'disconnected' : 'unsupported'
    )
  }
  if (claude.systemDefaultEmail) {
    unavailable('claude:system', `Claude · ${claude.systemDefaultEmail}`)
  }
  for (const a of agy.accounts) {
    unavailable(
      `antigravity:${a.id}`,
      `Antigravity · ${a.displayName || a.email || a.id}`,
      'globalLogin'
    )
  }
  if (agy.currentAccount && !agy.activeAccountId) {
    unavailable('antigravity:system', 'Antigravity · System default', 'globalLogin')
  }
  const data = runtime.getDataAccountsSnapshot()
  for (const p of ['opencode', 'devin'] as const) {
    for (const a of data[p]?.accounts ?? []) {
      unavailable(`${p}:${a.id}`, `${p} · ${a.label}`)
    }
  }
  const usage = await runtime.getUsageRateLimits()?.getState()
  if (usage) {
    const configured: [string, boolean | undefined][] = [
      ['DeepSeek', usage.deepseekApiKeyConfigured],
      ['MiniMax', usage.minimaxApiKeyConfigured || usage.minimaxCookieConfigured],
      ['GLM Coding Plan', usage.zcodePlanApiKeyConfigured || usage.zcode?.status === 'ok'],
      ['OpenCode Go', usage.opencodeGoApiKeyConfigured || Boolean(settings.opencodeSessionCookie)],
      ['Copilot', usage.copilotAuthConfigured],
      ['Cursor', usage.cursorAuthConfigured],
      ['Grok', usage.grokAuthConfigured],
      ['Gemini CLI', settings.geminiCliOAuthEnabled && usage.gemini?.status === 'ok']
    ]
    for (const [label, present] of configured) {
      if (present) {
        unavailable(`usage:${label}`, label, 'usage')
      }
    }
  }
  return providers
}

export async function routingProviderRequest(
  runtime: OrcaRuntimeService,
  selection: Pick<FeishuModel, 'agent' | 'connection'>,
  turn?: { model: string; prompt: string }
) {
  if (selection.agent === 'codex') {
    const a = (await codexAccounts(runtime)).find((r) => r.id === selection.connection)
    if (a?.host && a.workspace && a.email) {
      const saved = runtime
        .requireStore()
        .getSettings()
        .codexManagedAccounts?.find((r) => r.id === a.managed)
      const home = a.managed
        ? saved &&
          (await new CodexManagedHomePath().readHostOwnership(saved.managedHomePath, saved.id))
        : getSystemCodexHomePath()
      if (home) {
        return codexProviderRequest(runtime, { home, email: a.email, workspace: a.workspace }, turn)
      }
    }
  }
  if (selection.agent === 'gemini') {
    const key = await routingGeminiKey(runtime)
    if (key && key.id === selection.connection) {
      return geminiProviderRequest(key.key, turn)
    }
  }
  throw new Error('Selected provider account is unavailable')
}
