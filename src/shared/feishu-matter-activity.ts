type MatterJob = { session: string; topic?: string }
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
    if (job.session === session && job.topic) {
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
  return busy ? null : updated + 86_400_000
}
