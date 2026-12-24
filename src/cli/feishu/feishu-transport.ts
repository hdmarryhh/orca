import { AsyncLocalStorage } from 'node:async_hooks'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { spawnProcess, runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { FeishuConfig } from './feishu-routing'

import { feishuBotIdentity } from '../../shared/feishu-bot-identity'

export class FeishuApiError extends Error {
  constructor(
    readonly apiCode: number | undefined,
    operation: string
  ) {
    super(`Feishu rejected ${operation}${apiCode ? ` (code ${apiCode})` : ''}`)
  }
}

const application = new AsyncLocalStorage<FeishuConfig>()

export function withApplication<T>(config: FeishuConfig, operation: () => T) {
  return application.run(config, operation)
}

export async function larkRequest(
  profile: string,
  args: string[],
  input?: string,
  identity: 'user' | 'bot' = 'bot',
  cwd?: string
): Promise<unknown> {
  const expected = application.getStore()
  if (expected) {
    if (identity === 'bot' && profile !== expected.profile) {
      throw new Error('Unexpected Feishu profile.')
    }
    await checkFeishuBot({ ...expected, profile })
  }
  return request(profile, args, input, identity, cwd)
}

async function request(
  profile: string,
  args: string[],
  input?: string,
  identity: 'user' | 'bot' = 'bot',
  cwd?: string
): Promise<unknown> {
  const result = await runProcess({
    program: process.env.ORCA_FEISHU_DESKTOP_CLI ?? 'lark-cli',
    args: ['--profile', profile, ...args, '--as', identity],
    input,
    cwd,
    timeoutMs: 30_000,
    maxOutputBytes: 4 * 1024 * 1024
  })
  if (result.code !== 0) {
    try {
      const failure = JSON.parse(result.stdout.trim() || result.stderr.trim())
      throw new FeishuApiError(failure.error?.code ?? failure.code, args.slice(0, 2).join(' '))
    } catch (error) {
      if (error instanceof FeishuApiError) {
        throw error
      }
    }
  }
  if (result.code !== 0 || result.outputTruncated) {
    throw new Error(
      `Feishu ${args.slice(0, 2).join(' ')} failed (exit ${result.code}). Check the app profile and its scopes.`
    )
  }
  const value: unknown = JSON.parse(result.stdout)
  const response = z
    .object({ ok: z.boolean().optional(), code: z.number().optional() })
    .parse(value)
  if (
    response.ok === false ||
    (response.code !== undefined && response.code !== 0) ||
    (response.ok !== true && response.code !== 0)
  ) {
    throw new FeishuApiError(response.code, args.slice(0, 2).join(' '))
  }
  if (args[0] === 'api') {
    const nested = z.object({ data: z.object({ code: z.number() }) }).safeParse(value)
    if (nested.success && nested.data.data.code !== 0) {
      throw new FeishuApiError(nested.data.data.code, args.slice(0, 2).join(' '))
    }
  }
  return value
}

export async function checkFeishuBot(config: FeishuConfig) {
  const result = await request(config.profile, ['api', 'GET', '/open-apis/bot/v3/info/'])
  const bot = feishuBotIdentity(result)
  if (bot?.open_id !== config.botOpenId) {
    throw new Error('The profile returned a different Feishu bot. Check botOpenId.')
  }
  return bot.app_name
}

export async function listenFeishu(
  profile: string,
  receive: (event: unknown) => void | Promise<void>,
  signal: AbortSignal,
  onReady?: () => void
): Promise<void> {
  const child = spawnProcess({
    program: process.env.ORCA_FEISHU_DESKTOP_CLI ?? 'lark-cli',
    args: ['--profile', profile, 'event', 'consume', 'im.message.receive_v1', '--as', 'bot'],
    stdio: ['pipe', 'pipe', onReady ? 'pipe' : 'inherit']
  })
  const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity })
  const diagnostics = child.stderr && createInterface({ input: child.stderr })
  const deadline = onReady ? setTimeout(() => child.kill(), 60_000) : undefined
  diagnostics?.on('line', (line) => {
    if (line === '[event] ready event_key=im.message.receive_v1') {
      clearTimeout(deadline)
      onReady?.()
    }
  })
  const stop = () => child.stdin?.end()
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) {
    stop()
  }
  // Keep the consumer's stdin open until shutdown, which is its graceful-stop protocol.
  try {
    const exited = once(child, 'close')
    await Promise.all([
      exited,
      (async () => {
        for await (const line of lines) {
          if (line.trim()) {
            await receive(JSON.parse(line))
          }
        }
      })()
    ])
    if (!signal.aborted) {
      throw new Error('Feishu event consumer disconnected.')
    }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', stop)
    diagnostics?.close()
    lines.close()
    child.kill()
  }
}

export function sendFeishuReply(
  profile: string,
  anchor: string,
  threaded: boolean,
  text: string,
  key: string
): Promise<unknown> {
  return larkRequest(
    profile,
    [
      'im',
      '+messages-reply',
      '--message-id',
      anchor,
      '--idempotency-key',
      key,
      ...(threaded ? ['--reply-in-thread'] : []),
      '--text',
      '-'
    ],
    text
  )
}

export function sendFeishuTopicReply(
  profile: string,
  anchor: string,
  threaded: boolean,
  text: string,
  key: string
) {
  return larkRequest(
    profile,
    ['api', 'POST', `/open-apis/im/v1/messages/${anchor}/reply`, '--data', '-'],
    JSON.stringify({
      msg_type: 'text',
      content: JSON.stringify({ text }),
      reply_in_thread: threaded,
      uuid: key
    })
  )
}
