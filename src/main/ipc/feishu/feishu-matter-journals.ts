import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { busyMatterIds, matterColdAt } from '../../../shared/feishu-matter-activity'

import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const journal = lazyZodSchema(() => {
  const job = z.object({ session: z.string(), topic: z.string().optional() })
  return z.object({
    version: z.literal(1),
    host: z.string().default('local'),
    jobs: z.array(job),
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

async function readJournal(file: string) {
  const state = journal.parse(JSON.parse(await readFile(file, 'utf8')))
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
  return { host: state.host, deadlines }
}

export class FeishuMatterJournals {
  private cache = new Map<
    string,
    { revision: string; projection: ReturnType<typeof readJournal> }
  >()

  constructor(private directory: string) {}

  private async read(file: string) {
    try {
      const { ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true })
      const revision = [ino, size, mtimeNs, ctimeNs].join(':')
      let entry = this.cache.get(file)
      if (entry?.revision !== revision) {
        entry = { revision, projection: readJournal(file) }
        this.cache.set(file, entry)
      }
      return await entry.projection
    } catch {
      this.cache.delete(file)
      return null
    }
  }

  async lookup(hosts: readonly string[], sessionIds: readonly string[]) {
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
    const result = new Map<string, number | null>()
    for (const projection of await Promise.all(Array.from(files, (file) => this.read(file)))) {
      if (!projection || !hosts.includes(projection.host)) {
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
