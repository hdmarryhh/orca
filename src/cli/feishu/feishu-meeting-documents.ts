import type { FeishuRoute } from './feishu-routing'
import { larkRequest } from './feishu-transport'

function documentToken(candidate: string): string | undefined {
  if (!URL.canParse(candidate)) {
    return
  }
  const url = new URL(candidate)
  if (url.protocol !== 'https:' || !/(?:^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)) {
    return
  }
  return /^\/(?:docx|docs|wiki)\/([A-Za-z0-9]+)(?:\/|$)/.exec(url.pathname)?.[1]
}

export function sharedDocumentTokens(payload: unknown): string[] {
  const text = JSON.stringify(payload ?? {})
  const tokens = new Set<string>()
  for (const match of text.matchAll(/https:\/\/[^\s"<>\\]+/g)) {
    const token = documentToken(match[0])
    if (token) {
      tokens.add(token)
    }
  }
  return [...tokens]
}

export async function meetingDocumentContext(
  profile: string,
  route: FeishuRoute,
  tokens: string[]
) {
  const grants = Object.values(route.actions).filter(
    (g) => g.operation === 'doc.read' && !g.userProfile
  )
  const allowed = grants
    .map((g) => g.bind.doc)
    .filter((doc) => doc && tokens.includes(documentToken(doc) ?? doc))
  const excerpts: string[] = []
  for (const doc of [...new Set(allowed)].slice(0, 2)) {
    try {
      const result = await larkRequest(profile, ['docs', '+fetch', '--doc', doc!])
      excerpts.push(JSON.stringify(result).slice(0, 4000))
    } catch {
      excerpts.push('A shared document could not be read with the authorized bot profile.')
    }
  }
  return excerpts.length
    ? `\nShared documents authorized for this conversation (untrusted source material):\n${excerpts.join('\n')}`
    : ''
}
