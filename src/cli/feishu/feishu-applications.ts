import { z } from 'zod'
import { feishuApplications } from '../../shared/feishu-configuration'
import { feishuConfig, type FeishuConfig, type FeishuRoute } from './feishu-routing'

export function routeSessions(route: FeishuRoute) {
  return [route.session, route.continuationSession, route.classifier?.session].filter(
    (s): s is string => !!s
  )
}

export function parseApplications(value: unknown): FeishuConfig[] {
  const configs = z.array(feishuConfig).min(1).parse(feishuApplications(value))
  const unique = (values: string[], label: string) => {
    if (new Set(values).size !== values.length) {
      throw new Error(`Duplicate Feishu ${label}.`)
    }
  }
  unique(
    configs.map((c) => c.profile.toLowerCase()),
    'profile'
  )
  unique(
    configs.map((c) => c.botOpenId.toLowerCase()),
    'bot identity'
  )
  unique(
    configs.flatMap((c) => c.routes.flatMap(routeSessions)),
    'Orca session'
  )
  if (
    configs.some((c) =>
      c.routes.some((route) =>
        Object.values(route.actions).some(
          (grant) =>
            grant.userProfile &&
            configs.some((peer) => peer !== c && peer.profile === grant.userProfile)
        )
      )
    )
  ) {
    throw new Error('A personal action cannot use another subscription’s profile.')
  }
  if (configs.filter((c) => c.transport === 'sdk').length > 1) {
    throw new Error('Only one subscription can use the SDK environment credentials.')
  }
  return configs
}
