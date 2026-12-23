import { useState } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { BotChatSearchState } from '../../../../shared/bots/bot-chat-tree-view'
import { useFeishuMatterActivity } from './use-feishu-matter-activity'

export function useFeishuMatterFilter(
  hostId: ExecutionHostId,
  chats: readonly BotChatTreeChat[],
  search: BotChatSearchState | null,
  setSteps: (n: number) => void
) {
  const t = useTranslate()
  const [filter, setFilter] = useState<'all' | 'active' | 'cold'>('all')
  const activity = useFeishuMatterActivity(hostId, [
    ...chats.map((chat) => chat.chatId),
    ...(search?.hits.map(({ chat }) => chat.chatId) ?? [])
  ])
  const shownChats =
    filter === 'all' ? chats : chats.filter((chat) => activity.get(chat.chatId) === filter)
  const shownSearch =
    filter === 'all' || !search
      ? search
      : {
          ...search,
          hits: search.hits.filter(({ chat }) => activity.get(chat.chatId) === filter)
        }
  const control =
    activity.size > 0 || filter !== 'all' ? (
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        size="xs"
        className="mb-2 ml-0.5"
        value={filter}
        aria-label={t('bots.chats.matterFilter', 'Filter chats by matter status')}
        onValueChange={(value) => {
          if (value === 'all' || value === 'active' || value === 'cold') {
            setFilter(value)
            setSteps(0)
          }
        }}
      >
        <ToggleGroupItem value="all">{t('bots.chats.all', 'All')}</ToggleGroupItem>
        <ToggleGroupItem value="active">
          {t('bots.chats.activeMatters', 'Active matters')}
        </ToggleGroupItem>
        <ToggleGroupItem value="cold">
          {t('bots.chats.coldMatters', 'Cold matters')}
        </ToggleGroupItem>
      </ToggleGroup>
    ) : null
  return { filter, activity, shownChats, shownSearch, control }
}
