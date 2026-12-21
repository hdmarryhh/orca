import { join } from 'node:path'
import { FeishuMatterJournals } from '../../../feishu/feishu-matter-journals'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'

import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionRuntimeDeps } from '../installation/structured-agent-session-runtime-contract'

type Observer = NonNullable<StructuredAgentSessionHostDeps['observeCommittedRows']>

export function createFeishuMatterObserver(
  deps: Pick<StructuredAgentSessionRuntimeDeps, 'stateDirectory' | 'logger'>,
  observe: Observer
): { observe: Observer; drainPendingWrites: () => Promise<void> } {
  const matters = new FeishuMatterJournals(join(deps.stateDirectory, 'feishu'))
  return {
    observe: (id, journal, rows) => {
      observe(id, journal, rows)
      if (rows?.publication?.promptDispatches?.some((row) => row.state === 'accepted')) {
        const root = createChatOrcaSessionIdResolver()(id)
        void matters.recordSend(root, journal.reads).catch((error) => {
          deps.logger.warn('Saving Feishu matter activity failed', { scope: 'feishu', error })
        })
      }
    },
    drainPendingWrites: matters.drainPendingWrites
  }
}
