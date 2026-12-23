import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  applyMatterSends,
  busyMatterIds,
  matterColdAt,
  MATTER_IDLE_MS,
  MATTER_SENDS_FILE,
  parseMatterSends
} from '../../shared/feishu-matter-activity'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { broadcastToFullWindowsOrFallback } from '../host/full-window-broadcast-port'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const journal = lazyZodSchema(() => {
  const job = z.object({ session: z.string(), topic: z.string().optional() })
  return z.object({
    version: z.literal(1),
    host: z.string().default('local'),
    jobs: z.array(
      job.extend({
        received: z.number().optional(),
        deliveryNotice: z.boolean().optional(),
        phase: z.string().optional()
      })
    ),
    followUps: z.array(
      job.extend({
        chat: z.string(),
        kind: z.string(),
        closed: z.boolean().optional(),
        sentAt: z.number().optional()
      })
    ),
    threadBindings: z
      .array(
        z.object({
          id: z.string(),
          route: z.string(),
          chat: z.string().optional(),
          session: z.string().optional(),
          meeting: z.string().optional(),
          updated: z.number(),
          answered: z.boolean().optional()
        })
      )
      .default([])
  })
})

async function readJournal(file: string, sendsFile: string) {
  const state = journal.parse(JSON.parse(await readFile(file, 'utf8')))
  if (state.host === 'local') {
    const sends = await readSends(sendsFile).catch(() => null)
    if (sends?.size) {
      applyMatterSends(state.threadBindings, sends)
    }
  }
  const updates = new Map(state.threadBindings.map((t) => [t.id, t.updated]))
  // Reserving an anchor for a retry does not prove the agent took the message.
  state.jobs = state.jobs.filter((job) => {
    const updated = job.topic ? updates.get(job.topic) : undefined
    return (
      job.received === undefined || updated === undefined || updated + MATTER_IDLE_MS > job.received
    )
  })
  const deadlines = new Map<string, number | null>()
  const busyByRoute = new Map<string, Set<string>>()
  for (const topic of state.threadBindings) {
    if (topic.meeting || !topic.session?.startsWith('orca_session_id:')) {
      continue
    }
    // Old bindings omit chat. A route session belongs to a single destination.
    const routeKey = JSON.stringify([topic.route, topic.chat])
    let busy = busyByRoute.get(routeKey)
    if (!busy) {
      busy = busyMatterIds(state, topic.route, topic.chat)
      busyByRoute.set(routeKey, busy)
    }
    deadlines.set(
      topic.session.slice('orca_session_id:'.length),
      matterColdAt(topic.updated, !topic.answered || busy.has(topic.id))
    )
  }
  return { host: state.host, deadlines, sendsFile }
}

async function revisionOf(file: string) {
  const { ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true })
  return [ino, size, mtimeNs, ctimeNs].join(':')
}

async function readSends(file: string) {
  try {
    return parseMatterSends(await readFile(file, 'utf8'))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return new Map<string, number>()
    }
    throw error
  }
}

export class FeishuMatterJournals {
  private cache = new Map<
    string,
    { revision: string; projection: ReturnType<typeof readJournal> }
  >()

  constructor(private directory: string) {}

  private async read(file: string) {
    try {
      const sendsFile = join(dirname(file), MATTER_SENDS_FILE)
      const revision = (
        await Promise.all([revisionOf(file), revisionOf(sendsFile).catch(() => '')])
      ).join('/')
      let entry = this.cache.get(file)
      if (entry?.revision !== revision) {
        entry = { revision, projection: readJournal(file, sendsFile) }
        this.cache.set(file, entry)
      }
      return await entry.projection
    } catch {
      this.cache.delete(file)
      return null
    }
  }

  private async projections() {
    const entries = await readdir(this.directory, { withFileTypes: true }).catch(() => [])
    const files = new Set(
      entries
        .filter((e) => e.isDirectory() && /^ou_[\w-]+$/.test(e.name))
        .map((e) => join(this.directory, e.name, 'inbox.json'))
    )
    for (const file of this.cache.keys()) {
      if (!files.has(file)) {
        this.cache.delete(file)
      }
    }
    const projections = await Promise.all(Array.from(files, (file) => this.read(file)))
    return projections.filter((p) => p !== null)
  }

  private writing = Promise.resolve()
  drainPendingWrites = () => this.writing

  // The listener owns inbox.json and replaces it from memory. Only the host writes this projection.
  recordSend(sessionId: string, reads: Pick<JournalSqlReads, 'latestPersonAcceptedAt'>) {
    const write = this.writing.then(async () => {
      const matches = (await this.projections()).filter(
        (p) => p.host === 'local' && p.deadlines.has(sessionId)
      )
      if (!matches.length) {
        return
      }
      const at = await reads.latestPersonAcceptedAt()
      if (at === null) {
        return
      }
      const address = `orca_session_id:${sessionId}`
      for (const match of matches) {
        const sends = await readSends(match.sendsFile)
        if ((sends.get(address) ?? 0) >= at) {
          continue
        }
        sends.set(address, at)
        await stageCredentialFile(match.sendsFile, JSON.stringify([...sends]), {
          createDirectory: true,
          durable: true,
          requirePrivateWindowsFile: true
        })
        broadcastToFullWindowsOrFallback(null, 'feishu:matterChanged', sessionId)
      }
    })
    this.writing = write.catch(() => {})
    return write
  }

  async lookup(hosts: readonly string[], sessionIds: readonly string[]) {
    const result = new Map<string, number | null>()
    for (const projection of await this.projections()) {
      if (!hosts.includes(projection.host)) {
        continue
      }
      for (const id of sessionIds) {
        const deadline = projection.deadlines.get(id)
        if (deadline !== undefined) {
          const prior = result.get(id)
          result.set(
            id,
            prior === null || deadline === null ? null : Math.max(prior ?? deadline, deadline)
          )
        }
      }
    }
    return Array.from(result, ([sessionId, coldAt]) => ({ sessionId, coldAt }))
  }
}
