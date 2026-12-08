export type FeishuModel = { agent: string; model: string; connection: string }
export type FeishuClassifier = FeishuModel & { session: string }
export type FeishuClassifierRoute = {
  index: number
  chat: string
  businessSession: string
  workspace?: string
  current?: string
  modelUnreported?: true
  session?: string
  selection?: FeishuModel
}
export type FeishuListenerOwner = 'desktop' | 'external' | 'incompatible'

export type FeishuRouteFields = {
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
  | 'check'
  | 'listener'
  | 'timeout'
  | 'storage'
  | 'modelError'
  | 'updateListener'
export type FeishuStatus = { phase: FeishuPhase; problem?: FeishuProblem }
export type FeishuSaved = {
  fields: FeishuRouteFields
  revision: string
  routes: number
  classifiers: FeishuClassifierRoute[]
}

export type FeishuRequest =
  | { action: 'read' | 'status' | 'choices' | 'check' | 'start' | 'stop' }
  | { action: 'models'; route: number; revision: string }
  | { action: 'applyModel'; route: number; revision: string; selection: FeishuModel }
  | { action: 'identity'; profile: string }
  | { action: 'profile'; profile: string; appId: string; secret: string; brand: 'feishu' | 'lark' }
  | { action: 'save'; fields: FeishuRouteFields; revision: string | null }
  | { action: 'import'; contents: string; revision: string | null }

export type FeishuResponse = {
  status: FeishuStatus
  owner?: FeishuListenerOwner
  models?: (FeishuModel & { label: string })[]
  verified?: boolean
  saved?: FeishuSaved | null
  profiles?: string[]
  sessions?: { id: string; label: string }[]
  botOpenId?: string
  problem?: FeishuProblem
}

export type FeishuDesktopApi = {
  onStatus: (callback: (status: FeishuStatus) => void) => () => void
  request: (request: FeishuRequest) => Promise<FeishuResponse>
}
