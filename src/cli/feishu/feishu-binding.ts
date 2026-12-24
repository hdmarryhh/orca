import { routeStarts } from './feishu-authorization-time'
import type { Inbox } from './feishu-inbox-state'
import { classifierSession, type FeishuConfig } from './feishu-routing'

export function assertIdentity(state: Inbox, config: FeishuConfig) {
  if (state.profile && state.profile !== config.profile) {
    throw new Error('This Feishu inbox belongs to a different CLI profile.')
  }
  if (
    (state.botOpenId && state.botOpenId !== config.botOpenId) ||
    (state.brand && state.brand !== config.brand)
  ) {
    throw new Error('This Feishu inbox belongs to a different bot.')
  }
}

export function boundDestinations(state: Inbox, config: FeishuConfig, host: string) {
  assertIdentity(state, config)
  if (state.host && state.host !== host) {
    throw new Error('This Feishu inbox belongs to a different Orca host.')
  }
  const saved = { ...state.destinations }
  for (const route of config.routes) {
    const audience = JSON.stringify([route.chat, route.thread ?? null])
    for (const session of [route.session, classifierSession(route)]) {
      if (!session) {
        continue
      }
      if (state.threadBindings?.some((t) => t.session === session)) {
        throw new Error('A topic chat cannot be reused as a route session.')
      }
      if (saved[session] && saved[session] !== audience) {
        throw new Error('Use a fresh Orca chat for a new Feishu audience.')
      }
      saved[session] = audience
    }
  }

  return saved
}

export function bindIdentity(
  state: Inbox,
  config: FeishuConfig,
  host: string,
  published = state.destinations ? Date.now() : 0
) {
  const saved = boundDestinations(state, config, host)
  state.routeStarts = routeStarts(state, config, published)
  state.botOpenId = config.botOpenId
  state.brand = config.brand
  state.profile = config.profile
  state.host = host
  state.destinations = saved
}
