import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

// Use the host's opener key as well as the request nonce. Never mark agent.send as a cloud connector.
export function feishuWorkerStamp(opener?: AgentJournalRenderItem | null) {
  const body = opener?.body
  if (!opener || body?.kind !== 'message' || body.role !== 'user' || body.from || body.origin) {
    return {}
  }
  const first = body.blocks[0]
  const request =
    first?.type === 'text' && /\nFeishu worker reply key ([a-f0-9]{64})$/.exec(first.text)
  return request ? { answerDeliveryId: `feishu:${request[1]}:${opener.itemId}` } : {}
}
