import { useEffect, useState } from 'react'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import type { Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type Activity = 'cold' | 'active'
const empty: ReadonlyMap<string, Activity> = new Map()

export function feishuMatterLabel(
  t: Translate,
  activity: Activity | undefined
): string | undefined {
  if (activity === 'active') {
    return t('bots.chats.activeBadge', 'Active')
  }
  if (activity === 'cold') {
    return t('bots.chats.coldBadge', 'Cold')
  }
  return undefined
}

export function useFeishuMatterActivity(hostId: ExecutionHostId, sessionIds: string[]) {
  const host = parseExecutionHostId(hostId)
  const selector =
    host?.kind === 'runtime' ? host.environmentId : host?.kind === 'local' ? 'local' : null
  const name = useAppStoreKey('runtimeEnvironments', (environments) => {
    if (host?.kind !== 'runtime') {
      return undefined
    }
    const alias = environments.find((e) => e.id === selector)?.name
    return alias &&
      !environments.some((e) => e.id !== selector && (e.name === alias || e.id === alias))
      ? alias
      : undefined
  })
  const scope = JSON.stringify([...new Set(sessionIds)].sort())
  const [activity, setActivity] = useState(empty)
  const [revision, refresh] = useState(0)

  useEffect(() => {
    if (selector !== 'local' || isPairedWebClientWindow()) {
      return
    }
    const ids = new Set<string>(JSON.parse(scope))
    return window.api?.feishu?.onMatterChanged?.((id) => {
      if (ids.has(id)) {
        refresh((n) => n + 1)
      }
    })
  }, [scope, selector])

  useEffect(() => {
    const ids: string[] = JSON.parse(scope)
    if (
      !ids.length ||
      !selector ||
      isPairedWebClientWindow() ||
      !window.api?.feishu?.listMatterActivity
    ) {
      setActivity(empty)
      return
    }
    const hosts = name && name !== 'local' && name !== selector ? [selector, name] : [selector]
    let active = true
    let delay = 5_000
    const stop = installWindowVisibilityTimeoutPoller({
      getDelayMs: () => delay,
      run: async () => {
        const rows = await window.api.feishu.listMatterActivity(hosts, ids).catch(() => [])
        if (!active) {
          return
        }
        const now = Date.now()
        const next = new Map<string, Activity>()
        delay = 5_000
        for (const { sessionId, coldAt } of rows) {
          next.set(sessionId, coldAt !== null && coldAt <= now ? 'cold' : 'active')
          if (coldAt !== null && coldAt > now) {
            delay = Math.min(delay, coldAt - now)
          }
        }
        setActivity((old) =>
          old.size === next.size && [...next].every(([id, state]) => old.get(id) === state)
            ? old
            : next
        )
      }
    })
    return () => {
      active = false
      stop()
    }
  }, [scope, selector, name, revision])
  return activity
}
