import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { BotChatsTab } from './BotChatsPanel'
import { chat, fixtureFor, NOW, HOUR, worker } from './bot-sidebar-entry-fixture'
import { fixtureCos } from '../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { useAppStore } from '@/store'

const hal = { ...fixtureCos, id: 'builder', folder: 'builder', folderWorkspaceId: 'fw-builder', name: 'HAL', chatSessionId: 'home' }
const tasks = ['assemble-samples', 'check-layout', 'draft-invite', 'verify-count', 'sample-list', 'color-check', 'room-layout', 'archive-note', 'revise-copy']
const home = chat('home', '主聊天', 'home', {finished: tasks.map(x => worker(x, 'done'))}, {tab: true, lastActiveAt: NOW})
const side = (id: string, title: string, hours: number) => chat(id, title, 'side', {}, { tab: true, lastActiveAt: NOW - hours * HOUR })
const chats = [home, side('draft','确认蓝色展台样品',1),side('slack','安排样品运输',2),side('archived','整理秋季展位清单',3),side('ordinary','周五午餐安排',4)]
const scene = fixtureFor(chats, { home: 'open' })
export const expanded = {
  ...scene,
  width: 790,
  setup: () => {
    scene.setup?.()
    stubBots([hal], undefined, {results: {'bots.chatTree': {chats, workspaceChats: Object.fromEntries(home.finished.map(w => [w.worktreeId, 'home']))}}})
    const store = useAppStore.getState()
    const worktreeId = folderWorkspaceKey(hal.folderWorkspaceId)
    const paneKey = chatPaneKey('home')
    useAppStore.setState({
      activeView: 'terminal',
      activeWorkspaceKey: worktreeId,
      activeWorktreeId: worktreeId,
      agentStatusByPaneKey: acceptedAgentStatuses([[paneKey, {
        paneKey, worktreeId, agentType: 'claude', state: 'done', updatedAt: NOW,
        stateStartedAt: NOW, stateHistory: [], prompt: '', lastAssistantMessage: '展会样品清单已整理，可以安排运输。'
      }]]),
      settings: {...store.settings!, uiLanguage: 'zh'}
    })
  },
  render: () => (
    <div className="flex items-start gap-5 bg-background p-2">
      <div id="left" className="w-[395px] shrink-0">{scene.render()}</div>
      <div id="right" className="flex w-[355px] shrink-0 flex-col border-l border-border bg-sidebar">
        <ConfirmationDialogProvider><BotChatsTab bot={hal}/></ConfirmationDialogProvider>
      </div>
    </div>
  )
}
