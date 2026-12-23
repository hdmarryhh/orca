import { app } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRendererMainFrame } from '../ui'
import { FeishuMatterJournals } from '../../feishu/feishu-matter-journals'

export function registerFeishuMatterActivity(ipc: IpcHandleRegistrar) {
  const journals = new FeishuMatterJournals(join(app.getPath('userData'), 'feishu'))
  const ids = z.array(z.string().min(1).max(512))
  ipc.handle('feishu:matterActivity', (event, hosts: unknown, sessions: unknown) => {
    if (!isFullTrustUIRendererMainFrame(event)) {
      throw new Error('Desktop window required.')
    }
    return journals.lookup(ids.max(2).parse(hosts), ids.parse(sessions))
  })
}
