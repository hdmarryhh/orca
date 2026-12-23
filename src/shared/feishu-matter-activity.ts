import { z } from 'zod'

export const MATTER_SENDS_FILE = 'matter-sends.json'
export const MATTER_IDLE_MS = 86_400_000

export function parseMatterSends(text: string): Map<string, number> {
  return new Map(
    z.array(z.tuple([z.string(), z.number().int().nonnegative()])).parse(JSON.parse(text))
  )
}

export function applyMatterSends(
  topics: { session?: string; meeting?: string; updated: number }[],
  sends: ReadonlyMap<string, number>
) {
  for (const topic of topics) {
    if (!topic.meeting && topic.session) {
      topic.updated = Math.max(topic.updated, sends.get(topic.session) ?? 0)
    }
  }
}

type MatterJob = { session: string; topic?: string; phase?: string; deliveryNotice?: boolean }
type MatterFollowUp = MatterJob & {
  chat: string
  closed?: boolean
  kind: string
  sentAt?: number
}

export function busyMatterIds(
  state: { jobs: MatterJob[]; followUps: MatterFollowUp[] },
  session: string,
  chat: string | undefined
) {
  const ids = new Set<string>()
  for (const job of state.jobs) {
    if (job.session === session && job.topic && !job.deliveryNotice && job.phase !== 'held') {
      ids.add(job.topic)
    }
  }
  for (const followUp of state.followUps) {
    if (
      followUp.session === session &&
      (chat === undefined || followUp.chat === chat) &&
      followUp.topic &&
      !followUp.closed &&
      (followUp.kind === 'task' || !followUp.sentAt)
    ) {
      ids.add(followUp.topic)
    }
  }
  return ids
}

/** A busy matter has no cold deadline until the listener settles its work. */
export function matterColdAt(updated: number, busy: boolean): number | null {
  return busy ? null : updated + MATTER_IDLE_MS
}
