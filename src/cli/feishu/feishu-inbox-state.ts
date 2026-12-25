import type { FeishuAskSource } from './feishu-item-questions'
import type { MentionLine } from './feishu-mention-history'
import type { MatterQuestion, MatterJob } from './feishu-matter-recall'
import type { GroupContext } from './feishu-group-context'
import type { AlertIncident } from './feishu-alert-rules'
import type { MinutesPass } from './feishu-meeting-minutes'
import type { Processing, StatusCleanup } from './feishu-processing'
import type { TopicBinding } from './feishu-topics'
import type { IssueReview } from './feishu-issue-review'
import type { HistoryScan } from './feishu-history'
import type { FeishuMeeting } from './feishu-meetings'
import type { FollowUp } from './feishu-follow-up'
import type { FeishuMessage } from './feishu-routing'

export type FeishuJob = MatterJob & {
  itemChoice?: true
  memberMention?: true
  memberFeedbackTarget?: string
  memberClarification?: {
    invitation: string
    existingReply?: { type: string; text?: string }
  }
  mentionHistory?: MentionLine[]
  imagePaths?: string[]
  sharingDomain?: string
  mentionNotice?: string
  mentionReceipt?: string
  attemptedNotice?: string
  queuedBehind?: string
  queuedMentionText?: string
  alertStage?: { anchor: string; rule: string; stage: number }
  processing?: Processing
  topic?: string
  candidates?: string[]
  topicOptions?: string[] // Snapshot order defines T1, T2, … for this job.
  groupDecision?: 'topics' | 'continuation' | 'recipient'
  clarifying?: boolean
  newTopicAllowed?: boolean
  groupReply?: boolean
  mentions?: string[]
  published?: string
  classification?: {
    halSourceTurns?: string[]
    named?: string
    stateless?: boolean
    session?: string
    id: string
    prompt: string
    phase: 'new' | 'sending' | 'waiting' | 'accepted'
  }
  policy?: string
  inviter?: string
  callId?: string
  eventKey?: string
  prompt?: string
  meetingId?: string
  minutes?: MinutesPass
  liveSpeaker?: string
  liveUntil?: number
  message: FeishuMessage
  session: string
  requestId: string
  received: number
  phase: 'received' | 'sending' | 'waiting' | 'checking' | 'replying' | 'held'
  workerRequest?: { reference: string; session: string; topic?: string; bot: string }
  workerReply?: {
    item: string
    dispatches: string[]
    next: number
    expires: number
    settling?: boolean
    final?: boolean
    receipt?: string
  }
  replyCheck?: { after: number; reason: 'shared' | 'empty' | 'unconfirmed' }
  nativeReply?: string
  checkExistingReply?: boolean
  deliveryNotice?: boolean
  replies?: string[]
  part?: number
  replyAnchor?: string
  firstAttempt?: number
}
export type Receipt = {
  workerFinal?: string
  nativeReply?: string
  requestId?: string
  sentTo?: 'group' | 'p2p'
  thread?: string
  root?: string
  linked?: boolean
  chat: string
  session: string
  at: number
}
export type Inbox = {
  version: 1
  askSources?: Record<string, FeishuAskSource>
  questions?: Record<string, MatterQuestion>
  host?: string
  profile?: string
  botOpenId?: string
  brand?: string
  defaultGroups?: Record<string, string>
  routeStarts?: Record<string, number>
  destinations?: Record<string, string>
  statusCleanup?: StatusCleanup[]
  incidents?: AlertIncident[]
  issueReviews?: Record<string, IssueReview>
  scans: Record<string, HistoryScan>
  groupContext?: Record<string, GroupContext>
  threadBindings?: TopicBinding[]
  topics?: Record<string, { id: string; text: string; at: number; operator?: string }[]>
  alertMutes?: { session: string; phrase: string; until: number }[]
  alerts?: { session: string; id: string; text: string; at: number; ack: boolean }[]
  followUps: FollowUp[]
  meetings: FeishuMeeting[]
  jobs: FeishuJob[]
  receipts: Record<string, Receipt>
}
