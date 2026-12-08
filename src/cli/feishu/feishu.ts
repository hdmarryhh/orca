import { isProviderBinding } from '../../shared/feishu-classifier'
import { classifierReload, registerFeishuListener } from './feishu-classifier-reload'
import { deliverQueuedMention, hasActiveFeishuTurn } from './feishu-queued-mention'
import { retryStatusCleanup, endProcessing } from './feishu-processing'
import { queueAlertReminders } from './feishu-alert-rules'
import { feishuOperations } from './feishu-actions'
import { reviewFeishuIssues } from './feishu-issue-review'
import { readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { lock } from 'proper-lockfile'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { classifierSession, feishuConfig, type FeishuConfig } from './feishu-routing'
import { checkFeishuBot, listenFeishu } from './feishu-transport'
import { FeishuInbox, type FeishuJob } from './feishu-inbox'
import { registerTrackedTasks } from './feishu-tracking'
import { recoverFeishuHistory } from './feishu-history'
import { pollFeishuMeeting } from './feishu-meetings'
import { sendDueFollowUps } from './feishu-follow-up'
import { deliverFeishuJob } from './feishu-delivery'

function configFrom(flags: Map<string, string | boolean>): FeishuConfig {
  return feishuConfig.parse(
    JSON.parse(readFileSync(getRequiredStringFlag(flags, 'config'), 'utf8'))
  )
}

async function drain(
  config: FeishuConfig,
  client: RuntimeClient,
  inbox: FeishuInbox,
  signal: AbortSignal,
  notices: Map<FeishuJob, Promise<void>>,
  refresh: () => void,
  resumeNotices: (job: FeishuJob) => void
): Promise<void> {
  const retries = new Map<string, { at: number; backoff: number }>()
  let nextScan = 0
  let nextFollowUp = 0
  while (!signal.aborted) {
    refresh()
    if (Date.now() >= nextScan) {
      await retryStatusCleanup(config, inbox)
      for (const route of config.routes) {
        await recoverFeishuHistory(config, route, inbox).catch((error) =>
          console.error('Feishu history:', error.message)
        )
      }
      for (const route of config.routes) {
        await reviewFeishuIssues(config, route, inbox, Date.now()).catch(() =>
          console.error('Feishu issue review could not read its bound table or source message.')
        )
        await registerTrackedTasks(config, route, inbox).catch((error) =>
          console.error('Feishu task register:', error.message)
        )
      }
      nextScan = Date.now() + 60_000
    }
    if (Date.now() >= nextFollowUp) {
      queueAlertReminders(config, inbox, Date.now())
      await sendDueFollowUps(config, inbox).catch((error) =>
        console.error('Feishu reminder delivery:', error.message)
      )
      for (const meeting of inbox.state.meetings) {
        await pollFeishuMeeting(config, inbox, meeting).catch((error) =>
          console.error('Feishu meeting poll:', error.message)
        )
      }
      nextFollowUp = Date.now() + 5000
    }
    const sessions = new Set<string>()
    const next = inbox.state.jobs.filter((job) => {
      if (job.phase === 'held' || sessions.has(job.session)) {
        return false
      }
      sessions.add(job.session)
      return (retries.get(job.requestId)?.at ?? 0) <= Date.now()
    })
    await Promise.all(
      next.map(async (job) => {
        try {
          await notices.get(job)
          await deliverFeishuJob(config, inbox, job, client)
          resumeNotices(job)
          retries.delete(job.requestId)
        } catch (error) {
          if (error instanceof RuntimeClientError && error.code === 'retry_not_replayable') {
            if (job.processing) {
              job.processing.failed = true
              await endProcessing(config.profile, inbox, job)
            }
            job.phase = 'held'
            inbox.save()
          }
          const backoff = Math.min(60_000, (retries.get(job.requestId)?.backoff ?? 1000) * 2)
          retries.set(job.requestId, { at: Date.now() + backoff, backoff })
          console.error(
            `Feishu request ${job.requestId} (${job.phase}): ${error instanceof Error ? error.message : 'delivery failed'}`
          )
        }
      })
    )
    await delay(500, undefined, { signal }).catch(() => {})
  }
}

async function serve(config: FeishuConfig, client: RuntimeClient, file: string): Promise<void> {
  const directory = join(client.userDataPath, 'feishu', config.botOpenId)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const controller = new AbortController()
  const stop = () => controller.abort()
  const managed = process.env.ORCA_FEISHU_DESKTOP === '1' && !!process.send
  const report = (state: 'ready' | 'reconnecting' | 'error') => {
    if (managed && process.connected) {
      process.send?.(state, () => {})
    }
  }
  if (managed) {
    process.once('disconnect', stop)
    if (!process.connected) {
      stop()
    }
  }
  let unregister: (() => Promise<void>) | undefined
  let release: (() => Promise<void>) | undefined
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await checkFeishuBot(config)
    if (controller.signal.aborted) {
      return
    }
    release = await lock(directory)
    if (controller.signal.aborted) {
      return
    }
    const inbox = new FeishuInbox(directory)
    if (client.isRemote && !client.environmentSelector) {
      throw new Error('Use a saved Orca environment to keep Feishu retries pinned to one host.')
    }
    inbox.bind(config, client.environmentSelector ?? 'local')
    const registration = await registerFeishuListener(
      directory,
      file,
      config.routes.flatMap((r) => r.classifier?.session ?? [])
    )
    unregister = registration.unregister
    const refresh = classifierReload(
      file,
      config,
      inbox,
      client.environmentSelector ?? 'local',
      registration.acknowledge
    )
    const notices = new Map<FeishuJob, Promise<void>>()
    // A restored turn may already have finished while the listener was offline.
    const unverified = new Set(
      inbox.state.jobs.filter(hasActiveFeishuTurn).map((job) => job.requestId)
    )
    const notify = (job?: FeishuJob) => {
      if (job?.queuedBehind && !unverified.has(job.queuedBehind)) {
        const task = deliverQueuedMention(config, inbox, job, controller.signal)
          .catch((error) => console.error('Feishu queue notice:', error.message))
          .finally(() => notices.delete(job))
        notices.set(job, task)
      }
    }
    const resumeNotices = (previous: FeishuJob) => {
      if (unverified.delete(previous.requestId) && hasActiveFeishuTurn(previous)) {
        for (const job of inbox.state.jobs) {
          if (job.queuedBehind === previous.requestId) {
            notify(job)
          }
        }
      }
    }
    const receive = (event: unknown) => {
      refresh()
      notify(inbox.receive(config, event))
    }
    const listen = async () => {
      if (config.transport === 'sdk') {
        return (await import('./feishu-socket.js')).listenFeishuSocket(
          config,
          inbox,
          controller.signal,
          receive,
          managed ? report : undefined
        )
      }
      let subscribed = false
      while (!controller.signal.aborted) {
        try {
          await listenFeishu(
            config.profile,
            receive,
            controller.signal,
            managed
              ? () => {
                  subscribed = true
                  report('ready')
                }
              : undefined
          )
        } catch (error) {
          if (controller.signal.aborted) {
            break
          }
          if (managed && !subscribed) {
            throw error
          }
          report('reconnecting')
          console.error(error instanceof Error ? error.message : 'Feishu listener disconnected.')
          await delay(3000, undefined, { signal: controller.signal }).catch(() => {})
          if (!controller.signal.aborted) {
            await checkFeishuBot(config)
          }
        }
      }
    }
    const tasks = [
      listen(),
      drain(config, client, inbox, controller.signal, notices, refresh, resumeNotices)
    ]
    try {
      await Promise.all(tasks)
    } finally {
      stop()
      await Promise.allSettled(tasks)
      await Promise.allSettled(notices.values())
    }
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    if (managed) {
      process.off('disconnect', stop)
    }
    try {
      await unregister?.()
    } finally {
      await release?.()
    }
  }
}

export const FEISHU_HANDLERS: Record<string, CommandHandler> = {
  'feishu actions': async ({ json }) => {
    const operations = Object.entries(feishuOperations).map(([operation, action]) => ({
      operation,
      command: action.command,
      bind: action.fixed?.split(' ') ?? [],
      input: action.input?.split(' ') ?? [],
      identity: action.user ? 'user' : 'bot',
      write: action.write === true
    }))
    if (json) {
      console.log(JSON.stringify(operations))
    } else {
      console.table(
        operations.map((r) => ({ ...r, bind: r.bind.join(', '), input: r.input.join(', ') }))
      )
    }
  },
  'feishu listen': ({ flags, client }) =>
    serve(configFrom(flags), client, getRequiredStringFlag(flags, 'config')),
  'feishu check': async ({ flags, client, json }) => {
    const config = configFrom(flags)
    if (flags.has('dry-run')) {
      console.log(json ? JSON.stringify({ ok: true }) : 'Feishu configuration is valid.')
      return
    }
    await checkFeishuBot(config)
    for (const route of config.routes) {
      if (route.classifier && isProviderBinding(route.classifier.session)) {
        const { agent, model, connection } = route.classifier
        await client.call('feishu.classify', { selection: { agent, model, connection } })
      }
    }
    for (const id of config.routes.flatMap((r) => [
      r.session,
      ...(classifierSession(r) && !isProviderBinding(classifierSession(r))
        ? [classifierSession(r)!]
        : [])
    ])) {
      const { result } = await client.call<{ kind: string }>('agent.show', { id })
      if (result.kind !== 'chat') {
        throw new Error('Feishu delivery requires a dedicated Orca chat.')
      }
    }
    console.log(
      json
        ? JSON.stringify({ ok: true, routes: config.routes.length })
        : `Feishu bot verified. ${config.routes.length} Orca chat routes resolved.`
    )
  }
}
