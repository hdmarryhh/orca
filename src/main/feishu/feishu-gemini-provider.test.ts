import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { geminiProviderRequest } from './feishu-gemini-provider'

afterEach(() => setMainHttpClient(null))

it('lists and dispatches a shared model under the same credential and fails closed on revocation', async () => {
  const keys = new Set(['first', 'second'])
  const admitted: string[] = []
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url, init) => {
      const key = new Headers(init?.headers).get('x-goog-api-key') ?? ''
      if (!keys.has(key)) {
        return new Response(null, { status: 403 })
      }
      if (url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000') {
        return Response.json({
          models: [
            { name: 'models/shared', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }
          ]
        })
      }
      if (
        url !== 'https://generativelanguage.googleapis.com/v1beta/models/shared:generateContent' ||
        init?.method !== 'POST' ||
        init.redirect !== 'error' ||
        init.body !==
          JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Classify' }] }] })
      ) {
        throw new Error('Unexpected routing request')
      }
      admitted.push(key)
      return Response.json({
        usageMetadata: { promptTokenCount: 6 },
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: key }] } }]
      })
    }
  })
  const turn = { model: 'models/shared', prompt: 'Classify' }
  expect((await geminiProviderRequest('first', turn)).reply).toBe('first')
  expect((await geminiProviderRequest('second', turn)).reply).toBe('second')
  keys.delete('first')
  await expect(geminiProviderRequest('first', turn)).rejects.toThrow()
  await expect(
    geminiProviderRequest('second', { ...turn, model: 'models/embed' })
  ).rejects.toThrow()
  expect(admitted).toEqual(['first', 'second'])
})
