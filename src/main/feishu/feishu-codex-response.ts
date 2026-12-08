import { z } from 'zod'
import { readFetchResponseTextWithinLimit } from '../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { FEISHU_ROUTING_BYTES, FEISHU_ROUTING_TOKENS } from '../../shared/feishu-message-text'

export async function boundedCodexResponse(
  workspace: string,
  token: string,
  turn: { model: string; prompt: string }
) {
  if (Buffer.byteLength(turn.prompt) > FEISHU_ROUTING_BYTES) {
    throw new Error('Feishu routing input exceeds budget')
  }
  const res = await getMainHttpClient().fetch('https://chatgpt.com/backend-api/codex/responses', {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(45000),
    headers: {
      Authorization: `Bearer ${token}`,
      'ChatGPT-Account-Id': workspace,
      originator: 'orca_feishu',
      Accept: 'text/event-stream',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: turn.model,
      instructions: 'Classify the supplied text. Reply only with the requested decision.',
      input: [{ role: 'user', content: turn.prompt }],
      tools: [],
      store: false,
      stream: true
    })
  })
  if (!res.ok) {
    await cancelUnreadResponseBody(res)
    throw new Error('Codex routing request failed')
  }
  const text = await readFetchResponseTextWithinLimit(res, 256 * 1024)
  for (const line of text.split(/\r?\n/u)) {
    if (!line.startsWith('data: {')) {
      continue
    }
    const event = z
      .object({ type: z.string(), response: z.unknown().optional() })
      .parse(JSON.parse(line.slice(6)))
    if (event.type !== 'response.completed') {
      continue
    }
    const response = z
      .object({
        status: z.literal('completed'),
        model: z.literal(turn.model),
        usage: z.object({ input_tokens: z.number().int().positive().max(FEISHU_ROUTING_TOKENS) }),
        output: z.array(
          z.union([
            z.object({ type: z.literal('reasoning') }),
            z.object({
              type: z.literal('message'),
              role: z.literal('assistant'),
              content: z.array(z.object({ type: z.literal('output_text'), text: z.string() }))
            })
          ])
        )
      })
      .parse(event.response)
    const reply = response.output
      .flatMap((o) => (o.type === 'message' ? o.content.map((c) => c.text) : []))
      .join('')
      .trim()
    if (reply) {
      return { reply, inputTokens: response.usage.input_tokens }
    }
  }
  throw new Error('Incomplete Codex routing response')
}
