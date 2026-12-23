import { FEISHU_ROUTING_BYTES, FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getMainHttpClient } from '../network/http-client'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { readAntigravityChatAuthConfig } from '../antigravity/antigravity-chat-auth-settings'
import {
  readAntigravityChatApiKey,
  hasAntigravityChatApiKey
} from '../antigravity/antigravity-chat-api-key-store'
import { envValue } from '../antigravity/antigravity-chat-credential'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/agent-session/launch/structured-agent-launch-support'

export async function routingGeminiKey(runtime: OrcaRuntimeService) {
  const store = runtime.requireStore()
  if (readAntigravityChatAuthConfig(store)?.method !== 'gemini-api-key') {
    return null
  }
  const saved = await hasAntigravityChatApiKey()
  const key = saved
    ? await readAntigravityChatApiKey()
    : envValue(
        await resolveHostStructuredAgentLaunchEnvironment('antigravity', store.getSettings()),
        'GEMINI_API_KEY'
      )?.trim()
  if (!key) {
    return null
  }
  const id = `gemini:${saved ? 'saved:' : 'environment:'}${createHash('sha256').update(key).digest('hex')}`
  return { id, key }
}

const root = 'https://generativelanguage.googleapis.com/v1beta/'
export async function geminiProviderRequest(key: string, turn?: { model: string; prompt: string }) {
  const signal = AbortSignal.timeout(45000)
  const request = async (path: string, body?: unknown) => {
    const res = await getMainHttpClient().fetch(root + path, {
      signal,
      redirect: 'error',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
    })
    if (!res.ok) {
      await cancelUnreadResponseBody(res)
      throw new Error('Google rejected the request')
    }
    return res.json()
  }
  const models: { id: string; label: string }[] = []
  let token: string | undefined
  const seen = new Set<string>()
  do {
    const query = new URLSearchParams({ pageSize: '1000' })
    if (token) {
      query.set('pageToken', token)
    }
    const page = z
      .object({
        models: z.array(
          z.object({
            name: z.string(),
            displayName: z.string().optional(),
            supportedGenerationMethods: z.array(z.string()).optional()
          })
        ),
        nextPageToken: z.string().optional()
      })
      .parse(await request(`models?${query}`))
    for (const m of page.models) {
      if (
        /^models\/[\w.-]+$/.test(m.name) &&
        m.supportedGenerationMethods?.includes('generateContent')
      ) {
        models.push({ id: m.name, label: m.displayName ?? m.name })
      }
    }
    token = page.nextPageToken
    if (token && (seen.has(token) || seen.size >= 20)) {
      throw new Error('Invalid Gemini catalog pagination')
    }
    if (token) {
      seen.add(token)
    }
  } while (token)
  if (!turn) {
    return { models }
  }
  if (!models.some((m) => m.id === turn.model)) {
    throw new Error('Model disconnected')
  }
  if (Buffer.byteLength(turn.prompt) > FEISHU_ROUTING_BYTES) {
    throw new Error('Feishu routing input exceeds budget')
  }
  const { candidates, usageMetadata } = z
    .object({
      usageMetadata: z.object({
        promptTokenCount: z.number().int().positive().max(FEISHU_ROUTING_TOKENS)
      }),
      candidates: z
        .array(
          z.object({
            finishReason: z.string(),
            content: z.object({
              parts: z.array(
                z.object({ text: z.string().optional(), thought: z.boolean().optional() })
              )
            })
          })
        )
        .nonempty()
    })
    .parse(
      await request(`${turn.model}:generateContent`, {
        contents: [{ role: 'user', parts: [{ text: turn.prompt }] }]
      })
    )
  const reply = candidates[0].content.parts
    .filter((p) => !p.thought)
    .map((p) => p.text)
    .join('')
    .trim()
  if (candidates[0].finishReason !== 'STOP' || !reply) {
    throw new Error('Gemini turn failed')
  }
  return { models, reply, inputTokens: usageMetadata.promptTokenCount }
}
