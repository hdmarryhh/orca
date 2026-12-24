import { realpath, rm, stat } from 'node:fs/promises'
import { listenerOwnerFile } from '../../shared/feishu-listener-owner'
import { readFileSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { parseApplications } from './feishu-applications'
import type { FeishuPhase } from '../../shared/feishu-desktop'
import { routeFingerprint, type FeishuConfig } from './feishu-routing'
import type { FeishuInbox } from './feishu-inbox'

/** Other route edits still require a restart; a running subscription can adopt just its classifier. */
export function classifierReload(
  file: string,
  config: FeishuConfig,
  inbox: FeishuInbox,
  host: string,
  acknowledge: (sessions: string[]) => void
) {
  let stamp = ''
  return () => {
    try {
      const { ino, mtimeNs, size } = statSync(file, { bigint: true })
      const next = [ino, mtimeNs, size].join('/')
      if (next === stamp) {
        return
      }
      const updated = parseApplications(JSON.parse(readFileSync(file, 'utf8'))).find(
        (c) =>
          c.botOpenId === config.botOpenId &&
          c.profile === config.profile &&
          c.brand === config.brand
      )
      if (updated) {
        const routes = config.routes.map((route) => {
          const match = updated.routes.find(
            (r) => r.session === route.session && routeFingerprint(r) === routeFingerprint(route)
          )
          return match && match.classifier?.session !== route.classifier?.session
            ? { ...route, classifier: match.classifier }
            : route
        })
        if (routes.some((r, i) => r !== config.routes[i])) {
          inbox.bind({ ...config, routes }, host)
          acknowledge(routes.flatMap((r) => r.classifier?.session ?? []))
          config.routes = routes
        }
      }
      stamp = next
    } catch {
      // Keep the last admitted bindings while the file is missing, invalid or being replaced.
    }
  }
}

export async function registerFeishuListener(dir: string, file: string, sessions: string[]) {
  const lock = await stat(`${dir}.lock`)
  const identity = { version: 2, lock: lock.birthtimeMs, file: await realpath(file) }
  let phase: FeishuPhase = 'starting'
  let admitted = sessions
  const acknowledge = (sessions: string[]) => {
    admitted = sessions
    const path = listenerOwnerFile(dir)
    writeFileSync(`${path}.new`, JSON.stringify({ ...identity, sessions, phase }), { mode: 0o600 })
    renameSync(`${path}.new`, path)
  }
  acknowledge(sessions)
  return {
    acknowledge,
    report: (next: FeishuPhase) => {
      phase = next
      acknowledge(admitted)
    },
    unregister: () => rm(listenerOwnerFile(dir), { force: true })
  }
}
