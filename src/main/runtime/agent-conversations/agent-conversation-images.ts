import { join } from 'node:path'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { parseAgentSessionAttachmentStorePath } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { AgentConversationRefusal } from './agent-conversation-refusal'

export async function requireConversationImages(
  paths: string[],
  sessionId: string,
  address: string
) {
  const store = getAgentSessionAttachmentStore()
  for (const path of paths) {
    const stored = store && parseAgentSessionAttachmentStorePath(store.rootDir, path)
    if (
      !stored ||
      !/\.(png|jpe?g|gif|webp)$/i.test(stored.name) ||
      path !== join(store.rootDir, stored.uploadId, stored.name) ||
      !(await store.claimingSessions(path)).some((id) => id === sessionId || id === address)
    ) {
      throw new AgentConversationRefusal(
        AGENT_CONVERSATION_REFUSAL_CODES.unavailable,
        'An image is unavailable to this chat.'
      )
    }
  }
}
