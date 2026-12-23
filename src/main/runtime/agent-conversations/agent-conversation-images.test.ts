import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { requireConversationImages } from './agent-conversation-images'

it('admits a committed image only to the chat holding its upload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'send-images-'))
  const store = new AgentSessionAttachmentStore(root, { hasSession: () => true })
  setAgentSessionAttachmentStore(store)
  try {
    const callerKey = 'fixture'
    const { uploadId } = await store.startUpload({
      callerKey,
      sessionId: 'source',
      name: 'image.png',
      byteLength: 1
    })
    await store.appendChunk({ callerKey, uploadId, contentBase64: 'AA==', offset: 0 })
    const { path } = await store.commitUpload({ callerKey, uploadId })
    await expect(requireConversationImages([path], 'source', 'source')).resolves.toBeUndefined()
    await expect(requireConversationImages([path], 'other', 'other')).rejects.toThrow('unavailable')
    await expect(
      requireConversationImages([join(root, 'outside.png')], 'source', 'source')
    ).rejects.toThrow('unavailable')
  } finally {
    setAgentSessionAttachmentStore(null)
    await rm(root, { recursive: true, force: true })
  }
})
