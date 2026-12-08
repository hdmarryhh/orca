import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { resolveCodexCommandAsync } from '../codex-cli/command'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../codex-cli/codex-read-only-app-server-args'
import { openCodexAppServerConnection } from '../codex/app-server/codex-app-server-connection'
import type { CodexAppServerConnection } from '../codex/app-server/codex-app-server-connection-types'
import { listCodexModelPages } from '../codex/structured/catalog/codex-structured-model-catalog'
import {
  codexReadOnlyMcpOff,
  codexReadOnlyThreadConfig
} from '../codex/structured/prompts/codex-structured-read-only'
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
  turn?: { model: string; prompt: string }
) {
  const env = await resolveHostStructuredAgentLaunchEnvironment(
    'codex',
    runtime.requireStore().getSettings()
  )
  const command = await resolveCodexCommandAsync({ pathEnv: env.PATH ?? env.Path })
  const cwd = await mkdtemp(join(tmpdir(), 'orca-feishu-'))
  const done = Promise.withResolvers<string>()
  void done.promise.catch(() => {})
  let reply = ''
  let threadId = ''
  let rpc: CodexAppServerConnection | undefined
  try {
    rpc = await openCodexAppServerConnection(
      {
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
      },
      {
        onClose: () => done.reject(new Error('Codex disconnected')),
        onServerRequest: ({ id }) =>
          rpc?.respondWithError(id, -32601, 'Routing does not use tools'),
        onNotification: (method, params) => {
          const data = z
            .object({
              threadId: z.string(),
              item: z.unknown().optional(),
              turn: z.unknown().optional()
            })
            .safeParse(params).data
          if (!threadId || data?.threadId !== threadId) {
            return
          }
          if (method === 'model/rerouted') {
            done.reject(new Error('Codex changed model'))
          }
          if (method === 'item/completed') {
            const msg = z
              .object({ type: z.literal('agentMessage'), text: z.string() })
              .safeParse(data.item).data
            if (msg) {
              reply = msg.text
            }
          }
          if (method === 'turn/completed') {
            const success = z
              .object({ status: z.literal('completed') })
              .safeParse(data.turn).success
            if (success && reply.trim()) {
              done.resolve(reply.trim())
            } else {
              done.reject(new Error('Codex turn failed'))
            }
          }
        }
      }
    )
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
      .parse(await rpc.request('config/read', { cwd })).config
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
    const opened = z
      .object({
        model: z.literal(turn.model),
        modelProvider: z.literal('openai'),
        thread: z.object({ id: z.string() })
      })
      .parse(
        await rpc.request('thread/start', {
          cwd,
          model: turn.model,
          modelProvider: 'openai',
          allowProviderModelFallback: false,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          ephemeral: true,
          environments: [],
          dynamicTools: [],
          baseInstructions: 'Classify the supplied text. Reply only with the requested decision.',
          config: {
            ...codexReadOnlyThreadConfig('reply-only'),
            ...(await codexReadOnlyMcpOff(rpc, cwd))
          }
        })
      )
    threadId = opened.thread.id
    await verifyAccount(rpc, account)
    await rpc.request('turn/start', {
      threadId,
      model: turn.model,
      input: [{ type: 'text', text: turn.prompt }]
    })
    const timer = setTimeout(() => done.reject(new Error('Codex timed out')), 45000)
    try {
      const answer = await done.promise
      await verifyAccount(rpc, account)
      return { models: rows, reply: answer }
    } finally {
      clearTimeout(timer)
    }
  } finally {
    await rpc?.close()
    await rm(cwd, { recursive: true, force: true })
  }
}
