import { publishItemQuestions } from './feishu-item-questions'
import { syncFeishuChatNames } from './feishu-chat-names'
import { groupConfig, verifyTemplateTenant, receiveGroupEvent } from './feishu-default-groups'
import { checkFeishuRoutes } from './feishu-check-routes'
import { parseApplications } from './feishu-applications'
import { superviseApplications, checkSessionOwners } from './feishu-supervisor'
import { classifierReload } from './feishu-classifier-reload'
import { createMentionNotices } from './feishu-queued-mention'
import { retryStatusCleanup, endProcessing } from './feishu-processing'
import { queueAlertReminders } from './feishu-alert-rules'
import { feishuOperations } from './feishu-actions'
import { reviewFeishuIssues } from './feishu-issue-review'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type { FeishuConfig } from './feishu-routing'
import { checkFeishuBot, listenFeishu } from './feishu-transport'
import type { FeishuInbox } from './feishu-inbox'
import { registerTrackedTasks } from './feishu-tracking'
import { recoverFeishuHistory } from './feishu-history'
import { pollFeishuMeeting } from './feishu-meetings'
import { sendDueFollowUps } from './feishu-follow-up'
import { deliverFeishuJob } from './feishu-delivery'

function configFrom(flags: Map<string, string | boolean>): FeishuConfig[] {
  return parseApplications(JSON.parse(readFileSync(getRequiredStringFlag(flags, 'config'), 'utf8')))
}

async function drain(
  config: FeishuConfig,
  client: RuntimeClient,
  inbox: FeishuInbox,
  signal: AbortSignal,
  notices: ReturnType<typeof createMentionNotices>,
  refresh: () => void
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
      await publishItemQuestions(config, inbox, client).catch(() =>
        console.error('Feishu could not read pending item questions.')
      )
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
      if (job.phase === 'checking' && job.replyCheck && job.replyCheck.after > Date.now()) {
        return false
      }
      if (job.workerReply && job.workerReply.next > Date.now()) {
        return false
      }
      const lane = job.itemChoice ? `choice:${job.session}` : job.session
      if (job.phase === 'held' || sessions.has(lane)) {
        return false
      }
      sessions.add(lane)
      return (retries.get(job.requestId)?.at ?? 0) <= Date.now()
    })
    await Promise.all(
      next.map(async (job) => {
        try {
          await notices.notify(job)
          if (signal.aborted) {
            return
          }
          await deliverFeishuJob(
            groupConfig(config, inbox, job.message.chat_id),
            inbox,
            job,
            client
          )
          notices.resumeNotices(job)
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

async function verify(config: FeishuConfig) {
  config.verifiedBotName = await checkFeishuBot(config)
  await verifyTemplateTenant(config)
  return config.transport === 'sdk'
    ? (await import('./feishu-socket.js')).verifySocket(config)
    : undefined
}

async function serve(configs: FeishuConfig[], client: RuntimeClient, file: string) {
  if (client.isRemote && !client.environmentSelector) {
    throw new Error('Use a saved Orca environment to keep Feishu retries pinned to one host.')
  }
  const published = Math.ceil(statSync(file).mtimeMs)
  const host = client.environmentSelector ?? 'local'
  const root = join(client.userDataPath, 'feishu')
  await superviseApplications(
    configs,
    root,
    file,
    host,
    async ({ config, inbox, report, signal, acknowledge }) => {
      const socket = await verify(config)
      if (configs.length > 1 || config.routes.some((r) => r.orcaBotId)) {
        await checkFeishuRoutes(config, client, configs.length > 1)
      }
      if (signal.aborted) {
        return
      }
      inbox.bind(config, host, published)
      const refresh = classifierReload(file, config, inbox, host, acknowledge)
      const controller = new AbortController()
      const active = AbortSignal.any([signal, controller.signal])
      const notices = createMentionNotices(config, inbox, active)
      let receiving = Promise.resolve()
      const receive = (event: unknown) => {
        receiving = receiving
          .then(async () => {
            if (!active.aborted) {
              refresh()
              void notices.notify(await receiveGroupEvent(config, inbox, event))
            }
          })
          .catch(() => console.error('Feishu event admission failed.'))
        return receiving
      }
      const listen = async () => {
        if (socket) {
          return (await import('./feishu-socket.js')).listenFeishuSocket(
            socket,
            config,
            inbox,
            active,
            receive,
            (phase) => {
              report(phase)
              if (phase === 'error') {
                controller.abort()
              }
            }
          )
        }
        let subscribed = false
        while (!active.aborted) {
          try {
            await listenFeishu(config.profile, receive, active, () => {
              subscribed = true
              report('ready')
            })
          } catch (error) {
            if (active.aborted) {
              break
            }
            if (configs.length > 1 || (!subscribed && process.env.ORCA_FEISHU_DESKTOP === '1')) {
              throw error
            }
            report('reconnecting')
            await delay(3000, undefined, { signal: active }).catch(() => {})
            if (!active.aborted) {
              await verify(config)
            }
          }
        }
      }
      const tasks = [
        listen(),
        drain(config, client, inbox, active, notices, refresh),
        syncFeishuChatNames(config, inbox, client, active)
      ]
      try {
        await Promise.all(tasks)
      } finally {
        controller.abort()
        await Promise.allSettled(tasks)
        await receiving
        await Promise.allSettled(notices.pending.values())
      }
    }
  )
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
    const configs = configFrom(flags)
    if (flags.has('dry-run')) {
      console.log(json ? JSON.stringify({ ok: true }) : 'Feishu configuration is valid.')
      return
    }
    checkSessionOwners(
      join(client.userDataPath, 'feishu'),
      configs,
      client.environmentSelector ?? 'local',
      true
    )
    const bots = await Promise.all(
      configs.map(async (config, index) => {
        try {
          await verify(config)
          return await checkFeishuRoutes(config, client, configs.length > 1)
        } catch (error) {
          throw new Error(
            `Feishu subscription ${index + 1} failed verification. ${error instanceof Error ? error.message : ''}`
          )
        }
      })
    )
    const routes = bots.reduce((total, bot) => total + bot.routes, 0)
    if (json) {
      console.log(JSON.stringify(bots.length === 1 ? bots[0] : { ok: true, routes, bots }))
    } else {
      for (const bot of bots) {
        if (bot.paused) {
          console.warn(`Ordinary routing paused. Rebind in ${bot.rebindEntry}.`)
        }
      }
      console.log(`Verified ${bots.length} Feishu bot(s) and ${routes} Orca chat route(s).`)
    }
  }
}
