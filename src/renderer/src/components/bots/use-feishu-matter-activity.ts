import { useEffect, useState } from 'react'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useAppStore } from '@/store'

type Activity = 'cold' | 'active'
const empty: ReadonlyMap<string, Activity> = new Map()

export function useFeishuMatterActivity(hostId: ExecutionHostId, sessionIds: string[]) {
  const host = parseExecutionHostId(hostId)
  const selector =
    host?.kind === 'runtime' ? host.environmentId : host?.kind === 'local' ? 'local' : null
  const name = useAppStore((s) => {
    if (host?.kind !== 'runtime') {
      return undefined
    }
    const environments = s.runtimeEnvironments ?? []
    const alias = environments.find((e) => e.id === selector)?.name
    return alias &&
      !environments.some((e) => e.id !== selector && (e.name === alias || e.id === alias))
      ? alias
      : undefined
  })
  const scope = JSON.stringify([...new Set(sessionIds)].sort())
  const [activity, setActivity] = useState(empty)

  useEffect(() => {
    const ids: string[] = JSON.parse(scope)
    if (
      !ids.length ||
      !selector ||
      isPairedWebClientWindow() ||
      !window.api.feishu?.listMatterActivity
    ) {
      setActivity(empty)
      return
    }
    const hosts = name && name !== 'local' && name !== selector ? [selector, name] : [selector]
    let active = true
    let pending = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      clearTimeout(timer)
      if (!active || pending || document.hidden) {
        return
      }
      pending = true
      const rows = await window.api.feishu.listMatterActivity(hosts, ids).catch(() => [])
      pending = false
      if (!active || document.hidden) {
        return
      }
      const now = Date.now()
      const next = new Map<string, Activity>()
      let delay = 5_000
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
      timer = setTimeout(refresh, delay)
    }
    void refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [scope, selector, name])
  return activity
}
