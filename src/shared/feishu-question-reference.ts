import { createHash } from 'node:crypto'
import type { FeishuSourceProof } from './rpc-contract/feishu-question-params'

// Only this public reference enters the agent's prompt and item event.
export function feishuQuestionReference({ secret, session, sender }: FeishuSourceProof): string {
  return createHash('sha256')
    .update(JSON.stringify([secret, session, sender]))
    .digest('hex')
}
