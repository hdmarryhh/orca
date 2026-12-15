import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parsePiModelOptionId } from '../../pi/rpc/options/rpc-model-options'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import { MAX_HASHED_CONFIG_BYTES } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'

async function optionalConfig(path: string) {
  try {
    const { buffer } = await readNodeFileWithinLimit(path, MAX_HASHED_CONFIG_BYTES, {
      regularFileOnly: true
    })
    return buffer.toString('utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Identity inputs only. The selected provider may change behind a stable CLI, account home and model name. */
export async function classifierProviderScope(
  agent: string,
  home: AgentSessionAccountHome,
  workspace: string
) {
  const constant = (value: unknown) => (_model: string) => value
  if (!('path' in home)) {
    return constant(null)
  }
  if (agent === 'pi') {
    const providers =
      JSON.parse((await optionalConfig(join(home.path, 'models.json'))) ?? '{}').providers ?? {}
    return (model: string) => {
      const { provider, modelId } = parsePiModelOptionId(model)
      const entry = providers[provider]
      return (
        entry && [
          entry.baseUrl,
          entry.api,
          entry.apiKey,
          entry.headers,
          entry.authHeader,
          entry.models?.find((row: { id: string }) => row.id === modelId),
          entry.modelOverrides?.[modelId]
        ]
      )
    }
  }
  if (agent === 'codex') {
    const [config, project, auth] = await Promise.all([
      optionalConfig(join(home.path, 'config.toml')),
      optionalConfig(join(workspace, '.codex', 'config.toml')),
      optionalConfig(join(home.path, 'auth.json'))
    ])
    const providers = [config, project].map((data) => {
      const value = parseToml(data ?? '')
      return [value.model_provider, value.model_providers, value.profile, value.profiles]
    })
    return constant([
      providers,
      auth && readCodexAuthIdentity(auth),
      auth && JSON.parse(auth).OPENAI_API_KEY
    ])
  }
  if (agent === 'claude') {
    const files = [
      join(home.path, 'settings.json'),
      join(workspace, '.claude', 'settings.json'),
      join(workspace, '.claude', 'settings.local.json')
    ]
    return constant(
      await Promise.all(
        files.map(async (file) => JSON.parse((await optionalConfig(file)) ?? '{}').env)
      )
    )
  }
  return constant(null)
}
