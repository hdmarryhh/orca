import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import type { FeishuPhase } from '../../shared/feishu-desktop'
import { boundDestinations } from './feishu-binding'
import { routeSessions } from './feishu-applications'
import type { Subscription } from './feishu-audience'
import { registerFeishuListener } from './feishu-classifier-reload'
import { FeishuInbox } from './feishu-inbox'
import type { Inbox } from './feishu-inbox-state'
import type { FeishuConfig } from './feishu-routing'
import { withApplication } from './feishu-transport'

type Registration = Awaited<ReturnType<typeof registerFeishuListener>>
type Channel = {
  config: FeishuConfig
  inbox: FeishuInbox
  signal: AbortSignal
  report: (phase: 'ready' | 'reconnecting' | 'error') => void
  acknowledge: Registration['acknowledge']
}

export function checkSessionOwners(
  root: string,
  configs: FeishuConfig[],
  host: string,
  validateBindings = false
) {
  if (!existsSync(root)) {
    return
  }
  const sessions = new Map(
    configs.flatMap((c) => c.routes.flatMap(routeSessions).map((s) => [s, c.botOpenId] as const))
  )
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^ou_[\w-]+$/.test(entry.name)) {
      continue
    }
    const file = join(root, entry.name, 'inbox.json')
    if (!existsSync(file)) {
      continue
    }
    const journal: Inbox = JSON.parse(readFileSync(file, 'utf8'))
    const application = configs.find((c) => c.botOpenId === entry.name)
    if (application && validateBindings) {
      boundDestinations(journal, application, host)
    }
    if ((journal.host ?? 'local') !== host) {
      continue
    }
    const reserved = [
      ...Object.keys(journal.destinations ?? {}),
      ...(journal.threadBindings ?? []).flatMap((t) => t.session ?? [])
    ]
    for (const id of reserved) {
      if (sessions.has(id) && sessions.get(id) !== entry.name) {
        throw new Error('This Orca chat already belongs to a different Feishu bot.')
      }
      sessions.set(id, entry.name)
    }
  }
}

export async function superviseApplications(
  configs: FeishuConfig[],
  root: string,
  file: string,
  host: string,
  run: (channel: Channel) => Promise<void>
) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const managed = process.env.ORCA_FEISHU_DESKTOP === '1' && !!process.send
  const multi = configs.length > 1
  const phases = new Map<string, FeishuPhase>()
  let last: FeishuPhase | undefined
  const releases: (() => Promise<void>)[] = []
  const registrations: Registration[] = []
  const subscriptions: Subscription[] = []
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  if (managed) {
    process.once('disconnect', stop)
    if (!process.connected) {
      stop()
    }
  }
  try {
    // Claim every identity before consuming any events, including during reconnects.
    for (const config of configs) {
      const dir = join(root, config.botOpenId)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      releases.push(await lock(dir))
      registrations.push(
        await registerFeishuListener(
          dir,
          file,
          config.routes.flatMap((r) => r.classifier?.session ?? [])
        )
      )
      const inbox = new FeishuInbox(dir)
      if (multi) {
        inbox.subscriptions = subscriptions
      }
      subscriptions.push({ config, inbox })
    }
    checkSessionOwners(root, configs, host)
    const tasks = subscriptions.map(async ({ config, inbox }, index) => {
      const registration = registrations[index]!
      const report = (phase: 'ready' | 'reconnecting' | 'error') => {
        if (controller.signal.aborted) {
          return
        }
        registration.report(phase)
        phases.set(config.botOpenId, phase)
        const aggregate = !multi
          ? phase
          : [...phases.values()].includes('ready')
            ? 'ready'
            : 'reconnecting'
        if (managed && process.connected && last !== aggregate) {
          process.send?.(aggregate, () => {})
        }
        last = aggregate
      }
      while (!controller.signal.aborted) {
        const channel = {
          config,
          inbox,
          report,
          signal: controller.signal,
          acknowledge: registration.acknowledge
        }
        try {
          await (multi ? withApplication(config, () => run(channel)) : run(channel))
          if (controller.signal.aborted) {
            return
          }
        } catch (error) {
          if (controller.signal.aborted) {
            return
          }
          if (!multi) {
            throw error
          }
          console.error(
            `Feishu subscription ${index + 1} unavailable. Verify the profile and chat bindings.`
          )
        }
        report(phases.get(config.botOpenId) === 'ready' ? 'reconnecting' : 'error')
        await delay(3000, undefined, { signal: controller.signal }).catch(() => {})
      }
    })
    try {
      await Promise.all(tasks)
    } finally {
      stop()
      await Promise.allSettled(tasks)
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    process.off('disconnect', stop)
    await Promise.allSettled(registrations.map((r) => r.unregister()))
    await Promise.allSettled(releases.map((release) => release()))
  }
}
