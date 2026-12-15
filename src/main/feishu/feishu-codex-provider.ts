import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { resolveCodexCommandAsync } from '../codex-cli/command'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../codex-cli/codex-read-only-app-server-args'
import { openCodexAppServerConnection } from '../codex/app-server/codex-app-server-connection'
import type { CodexAppServerConnection } from '../codex/app-server/codex-app-server-connection-types'
import { listCodexModelPages } from '../codex/structured/catalog/codex-structured-model-catalog'
import { boundedCodexResponse } from './feishu-codex-response'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/agent-session/launch/structured-agent-launch-support'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type CodexRoutingAccount = { home: string; email: string; workspace: string }

async function verifyAccount(rpc: CodexAppServerConnection, account: CodexRoutingAccount) {
  const info = z
    .object({ account: z.object({ type: z.literal('chatgpt'), email: z.string() }) })
    .parse(await rpc.request('account/read', {})).account
  const { sessions } = z
    .object({
      sessions: z.array(
        z.object({
          isActive: z.boolean(),
          selectedWorkspaceAccountId: z.string().nullable(),
          email: z.string().nullable()
        })
      )
    })
    .parse(await rpc.request('accountSession/list', {}))
  const active = sessions.filter((s) => s.isActive)
  if (
    active.length !== 1 ||
    active[0].selectedWorkspaceAccountId !== account.workspace ||
    active[0].email?.toLowerCase() !== account.email.toLowerCase() ||
    info.email.toLowerCase() !== account.email.toLowerCase()
  ) {
    throw new Error('Codex account changed')
  }
}

export async function codexProviderRequest(
  runtime: OrcaRuntimeService,
  account: CodexRoutingAccount,
  turn?: { model: string; prompt: string },
  legacyDirectory?: string
): Promise<{ models: { id: string; label: string }[]; reply?: string; inputTokens?: number }> {
  const env = await resolveHostStructuredAgentLaunchEnvironment(
    'codex',
    runtime.requireStore().getSettings()
  )
  if (
    legacyDirectory &&
    [
      'OPENAI_API_KEY',
      'CODEX_API_KEY',
      'OPENAI_BASE_URL',
      'CODEX_OPENAI_BASE_URL',
      'CHATGPT_BASE_URL'
    ].some((key) => env[key])
  ) {
    throw new Error('Unverified legacy Codex environment')
  }
  const command = await resolveCodexCommandAsync({ pathEnv: env.PATH ?? env.Path })
  const cwd = await mkdtemp(join(tmpdir(), 'orca-feishu-'))
  let rpc: CodexAppServerConnection | undefined
  try {
    rpc = await openCodexAppServerConnection({
      command,
      cwd,
      args: [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
      env: { ...env, CODEX_HOME: account.home },
      envToDelete: [
        'OPENAI_API_KEY',
        'CODEX_API_KEY',
        'OPENAI_BASE_URL',
        'CODEX_OPENAI_BASE_URL',
        'CHATGPT_BASE_URL'
      ]
    })
    const config = z
      .object({
        config: z.object({
          model_provider: z.string().nullish(),
          chatgpt_base_url: z.string().nullish(),
          openai_base_url: z.string().nullish(),
          model_catalog_json: z.string().nullish(),
          model_providers: z.record(z.string(), z.unknown()).nullish()
        })
      })
      .parse(await rpc.request('config/read', { cwd: legacyDirectory ?? cwd })).config
    if (
      (config.model_provider && config.model_provider !== 'openai') ||
      config.model_providers?.openai ||
      config.openai_base_url ||
      config.model_catalog_json ||
      (config.chatgpt_base_url && new URL(config.chatgpt_base_url).origin !== 'https://chatgpt.com')
    ) {
      throw new Error('Custom Codex endpoint')
    }
    await verifyAccount(rpc, account)
    const connection = rpc
    const { models, complete } = await listCodexModelPages((params) =>
      connection.request('model/list', params)
    )
    if (!complete) {
      throw new Error('Incomplete Codex catalog')
    }
    const rows = models.map(({ id, label }) => ({ id, label }))
    if (!turn) {
      return { models: rows }
    }
    if (!rows.some((row) => row.id === turn.model)) {
      throw new Error('Model disconnected')
    }
    const { authToken } = z
      .object({ authMethod: z.literal('chatgpt'), authToken: z.string().min(1) })
      .parse(await rpc.request('getAuthStatus', { includeToken: true, refreshToken: false }))
    await verifyAccount(rpc, account)
    const answer = await boundedCodexResponse(account.workspace, authToken, turn)
    await verifyAccount(rpc, account)
    return { models: rows, ...answer }
  } finally {
    await rpc?.close()
    await rm(cwd, { recursive: true, force: true })
  }
}
