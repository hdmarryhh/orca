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

export async function codexAccounts(runtime: OrcaRuntimeService) {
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
  const [codex, agy, gemini] = await Promise.allSettled([
    codexAccounts(runtime),
    getAntigravityAccountService({ runtime: 'host' }).then((service) => service.listAccounts()),
    routingGeminiKey(runtime)
  ])
  const providers: FeishuProvider[] = []
  const unavailable = (
    id: string,
    label: string,
    reason: FeishuProvider['reason'] = 'unsupported'
  ) => providers.push({ id, agent: id.split(':')[0], label, reason })
  if (codex.status === 'fulfilled') {
    for (const a of codex.value) {
      providers.push({
        id: a.id,
        agent: 'codex',
        label: a.label,
        reason: !a.host || !a.workspace || !a.email ? 'unsupported' : undefined
      })
    }
  } else {
    unavailable('codex:unavailable', 'Codex', 'disconnected')
  }
  if (gemini.status === 'fulfilled' && gemini.value) {
    providers.push({ id: gemini.value.id, agent: 'gemini', label: 'Gemini API · Antigravity' })
  } else if (settings.antigravityChatAuth?.method === 'gemini-api-key') {
    unavailable('gemini:unavailable', 'Gemini API · Antigravity', 'disconnected')
  } else if (settings.antigravityChatAuth?.method === 'agent-platform') {
    unavailable('antigravity:agent-platform', 'Google Agent Platform · Antigravity')
  }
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
  if (agy.status === 'rejected') {
    unavailable('antigravity:unavailable', 'Antigravity', 'disconnected')
  }
  for (const a of agy.status === 'fulfilled' ? agy.value.accounts : []) {
    unavailable(
      `antigravity:${a.id}`,
      `Antigravity · ${a.displayName || a.email || a.id}`,
      'globalLogin'
    )
  }
  if (agy.status === 'fulfilled' && agy.value.currentAccount && !agy.value.activeAccountId) {
    unavailable('antigravity:system', 'Antigravity · System default', 'globalLogin')
  }
  const data = runtime.getDataAccountsSnapshot()
  for (const p of ['opencode', 'devin'] as const) {
    for (const a of data[p]?.accounts ?? []) {
      unavailable(`${p}:${a.id}`, `${p} · ${a.label}`)
    }
  }
  const usage = await runtime
    .getUsageRateLimits()
    ?.getState()
    .catch(() => undefined)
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
): Promise<{ models: { id: string; label: string }[]; reply?: string; inputTokens?: number }> {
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
