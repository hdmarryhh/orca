export type FeishuModel = { agent: string; model: string; connection: string }
export type FeishuProvider = {
  id: string
  agent: string
  label: string
  reason?: 'usage' | 'unsupported' | 'disconnected' | 'globalLogin'
}
export type FeishuClassifier = FeishuModel & { session: string }
export type FeishuClassifierRoute = {
  index: number
  routeIndex: number
  chat: string
  businessSession: string
  workspace?: string
  current?: string
  rebindRequired?: boolean
  modelUnreported?: true
  session?: string
  selection?: FeishuModel
}
export type FeishuListenerOwner = 'desktop' | 'external' | 'incompatible'

export type FeishuRouteFields = {
  orcaBotId?: string
  profile: string
  botOpenId: string
  queuedMentionText: string
  kind: 'group' | 'p2p' | ''
  chat: string
  operators: string[]
  session: string
}

export type FeishuPhase =
  | 'stopped'
  | 'checking'
  | 'starting'
  | 'ready'
  | 'reconnecting'
  | 'stopping'
  | 'error'
export type FeishuProblem =
  | 'config'
  | 'conflict'
  | 'busy'
  | 'cli'
  | 'profile'
  | 'identity'
  | 'identityMismatch'
  | 'botMismatch'
  | 'check'
  | 'listener'
  | 'timeout'
  | 'storage'
  | 'modelError'
  | 'updateListener'
export type FeishuStatus = { phase: FeishuPhase; problem?: FeishuProblem }
export type FeishuSaved = {
  revision: string
  bots: FeishuApplication[]
}
export type FeishuApplication = {
  fields: FeishuRouteFields
  routes: number
  bindings: { botId: string; session: string }[]
  classifiers: FeishuClassifierRoute[]
}

export type FeishuRequest =
  | { action: 'read' | 'status' | 'choices' | 'check' | 'start' | 'stop' }
  | { action: 'providers'; route: number; revision: string }
  | { action: 'models'; route: number; revision: string; agent: string; connection: string }
  | { action: 'applyModel'; route: number; revision: string; selection: FeishuModel }
  | { action: 'identity'; profile: string }
  | { action: 'profile'; profile: string; appId: string; secret: string; brand: 'feishu' | 'lark' }
  | {
      action: 'save'
      bot?: number
      rebuild?: boolean
      fields: FeishuRouteFields
      revision: string | null
    }
  | { action: 'import'; contents: string; revision: string | null }

export type FeishuResponse = {
  status: FeishuStatus
  owner?: FeishuListenerOwner
  providers?: FeishuProvider[]
  models?: (FeishuModel & { label: string })[]
  verified?: boolean
  saved?: FeishuSaved | null
  phases?: Record<string, FeishuPhase>
  bots?: { id: string; label: string }[]
  profiles?: string[]
  sessions?: { id: string; label: string }[]
  botOpenId?: string
  problem?: FeishuProblem
}

export type FeishuDesktopApi = {
  onMatterChanged: (callback: (sessionId: string) => void) => () => void
  listMatterActivity: (
    hosts: string[],
    sessionIds: string[]
  ) => Promise<{ sessionId: string; coldAt: number | null }[]>
  onStatus: (callback: (status: FeishuStatus) => void) => () => void
  request: (request: FeishuRequest) => Promise<FeishuResponse>
}
