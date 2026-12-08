import { readFileSync, statSync } from 'node:fs'
import { feishuConfig, routeFingerprint, type FeishuConfig } from './feishu-routing'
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
      const updated = feishuConfig.parse(JSON.parse(readFileSync(file, 'utf8')))
      if (config.botOpenId === updated.botOpenId && config.profile === updated.profile) {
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
