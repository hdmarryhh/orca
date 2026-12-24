import { runProcess } from '@orca/process-host'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { FEISHU_ROUTING_BYTES, FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import type { RuntimeClient } from '../runtime/client'
import type { FeishuRoute } from './feishu-routing'

type Request = {
  selection?: Omit<NonNullable<FeishuRoute['classifier']>, 'session'>
  legacySession?: string
  inputBudget?: number
  prompt?: string
}
type Decision = { reply?: string; inputTokens?: number; rebindRequired?: boolean }

// Only the listener environment can select an executable. Never derive its path from a route.
export async function classifyFeishu(
  client: Pick<RuntimeClient, 'call'>,
  request: Request
): Promise<{ result: Decision }> {
  if (request.selection?.connection !== 'local-responses') {
    return client.call<Decision>('feishu.classify', request, { timeoutMs: 120000 })
  }
  const program = process.env.ORCA_FEISHU_LOCAL_PROVIDER
  if (!program || !isAbsolute(program) || request.selection.agent !== 'codex') {
    throw new Error('Local Feishu routing provider unavailable.')
  }
  const prompt = request.prompt ?? 'Return only READY'
  if (Buffer.byteLength(prompt) > FEISHU_ROUTING_BYTES) {
    throw new Error('Feishu routing prompt too long.')
  }
  const response = await runProcess({
    program,
    args: [],
    input: JSON.stringify({ prompt, model: request.selection.model }),
    timeoutMs: 100000,
    maxOutputBytes: 32768
  })
  if (response.code !== 0) {
    throw new Error('Feishu routing provider failed.')
  }
  const result = z
    .object({
      reply: z.string().trim().min(1),
      inputTokens: z.number().int().positive().max(FEISHU_ROUTING_TOKENS)
    })
    .parse(JSON.parse(response.stdout))
  if (!request.prompt && result.reply !== 'READY') {
    throw new Error('Feishu routing probe failed.')
  }
  return { result }
}

export function namedLocalRequest(route: FeishuRoute, content: string) {
  const name = process.env.ORCA_FEISHU_LOCAL_NAME?.trim().toLowerCase()
  if (!name || route.classifier?.connection !== 'local-responses') {
    return false
  }
  const text = content
    .trimStart()
    .toLowerCase()
    .replace(/^[@＠]/u, '')
  return text.startsWith(name) && !/^[a-z0-9_]/u.test(text.slice(name.length))
}
