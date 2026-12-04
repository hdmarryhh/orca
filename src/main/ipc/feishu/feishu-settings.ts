import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { app } from 'electron'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { feishuBotOpenId } from '../../../shared/feishu-bot-identity'
import type { FeishuResponse } from '../../../shared/feishu-desktop'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  writeAgentConfigIfUnchanged,
  readAgentConfigText
} from '../../mcp-servers/agent-configs/agent-config-file-write'
import { linkWithoutReplacing } from '../../mcp-servers/agent-configs/agent-config-held-recovery'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isTrustedUIRenderer } from '../ui'
import {
  editable,
  editConfiguration,
  profileName,
  projectConfiguration
} from './feishu-configuration'
import { listener } from './feishu-listener'
import { FeishuFailure, runLark, runOrca } from './feishu-process'

const revision = lazyZodSchema(() => z.string().length(64).nullable())
const request = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ action: z.enum(['read', 'status', 'choices', 'check', 'start', 'stop']) }).strict(),
    z.object({ action: z.literal('identity'), profile: profileName }).strict(),
    z
      .object({
        action: z.literal('profile'),
        profile: profileName,
        appId: z.string().regex(/^cli_[\w-]+$/),
        secret: z
          .string()
          .min(1)
          .max(4096)
          .regex(/^[^\r\n\0]+$/),
        brand: z.enum(['feishu', 'lark'])
      })
      .strict(),
    z.object({ action: z.literal('save'), fields: editable, revision }).strict(),
    z
      .object({
        action: z.literal('import'),
        contents: z
          .string()
          .min(1)
          .max(1024 * 1024),
        revision
      })
      .strict()
  ])
)

async function readConfig(file: string) {
  try {
    return await readAgentConfigText(file)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw new FeishuFailure('storage')
  }
}

async function choices(): Promise<Omit<FeishuResponse, 'status'>> {
  const [profiles, sessions] = await Promise.allSettled([
    runLark(['profile', 'list'], 'profile').then((text) =>
      z
        .array(z.object({ name: z.string() }))
        .parse(JSON.parse(text))
        .map((p) => p.name)
    ),
    runOrca(['agent', 'list'], 'check').then((value) => {
      const { result } = z
        .object({
          result: z.object({
            agents: z.array(
              z.object({
                kind: z.string(),
                orcaSessionId: z.string().nullable(),
                title: z.string().nullable(),
                workspace: z.string()
              })
            )
          })
        })
        .parse(value)
      return result.agents.flatMap((a) =>
        a.kind === 'chat' && a.orcaSessionId
          ? [
              {
                id: `orca_session_id:${a.orcaSessionId}`,
                label: [a.workspace, a.title].filter(Boolean).join(' · ')
              }
            ]
          : []
      )
    })
  ])
  return {
    profiles: profiles.status === 'fulfilled' ? profiles.value : [],
    sessions: sessions.status === 'fulfilled' ? sessions.value : [],
    problem:
      profiles.status === 'rejected'
        ? profiles.reason instanceof FeishuFailure
          ? profiles.reason.problem
          : 'profile'
        : undefined
  }
}

export function registerFeishuHandlers(ipc: IpcHandleRegistrar) {
  const dir = join(app.getPath('userData'), 'feishu')
  const file = join(dir, 'desktop.json')
  let writing = false
  ipc.handle('feishu:request', async (event, raw: unknown): Promise<FeishuResponse> => {
    if (
      !isTrustedUIRenderer(event.sender) ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Desktop window required.')
    }
    const sender = event.sender
    listener.notify = (status) => {
      if (isTrustedUIRenderer(sender)) {
        sender.send('feishu:status', status)
      }
    }
    const message = request.safeParse(raw)
    if (!message.success) {
      return { status: listener.status, problem: 'config' }
    }
    const cmd = message.data
    let ownsWrite = false
    try {
      switch (cmd.action) {
        case 'status':
          break
        case 'stop':
          listener.stop()
          break
        case 'read': {
          const saved = await readConfig(file)
          return {
            status: listener.status,
            saved: saved === null ? null : projectConfiguration(saved)
          }
        }
        case 'choices':
          return { ...(await choices()), status: listener.status }
        case 'identity': {
          const data = JSON.parse(
            await runLark(
              ['--profile', cmd.profile, 'api', 'GET', '/open-apis/bot/v3/info/', '--as', 'bot'],
              'identity'
            )
          )
          const botOpenId = feishuBotOpenId(data)
          if (!botOpenId) {
            throw new FeishuFailure('identity')
          }
          return { status: listener.status, botOpenId }
        }
        case 'start':
        case 'check':
          if (writing) {
            throw new FeishuFailure('busy')
          }
          return {
            verified: await listener.start(file, cmd.action === 'check'),
            status: listener.status
          }
        case 'profile':
        case 'save':
        case 'import': {
          if (writing || listener.active) {
            throw new FeishuFailure('busy')
          }
          ownsWrite = writing = true
          if (cmd.action === 'profile') {
            await runLark(
              [
                'profile',
                'add',
                '--name',
                cmd.profile,
                '--brand',
                cmd.brand,
                '--app-id',
                cmd.appId,
                '--app-secret-stdin'
              ],
              'profile',
              `${cmd.secret}\n`
            )
            break
          }
          const previous = await readConfig(file)
          if (
            (previous === null ? null : projectConfiguration(previous).revision) !== cmd.revision
          ) {
            throw new FeishuFailure('conflict')
          }
          const contents =
            cmd.action === 'import' ? cmd.contents : editConfiguration(previous, cmd.fields)
          const saved = projectConfiguration(contents)
          await mkdir(dir, { recursive: true, mode: 0o700 })
          const candidate = join(dir, `${randomUUID()}.json`)
          await writeFile(candidate, contents, { flag: 'wx', mode: 0o600 })
          try {
            await runOrca(['feishu', 'check', '--dry-run', '--config', candidate], 'config')
            const published =
              previous === null
                ? await linkWithoutReplacing(candidate, file)
                : await writeAgentConfigIfUnchanged(file, contents, previous)
            if (!published) {
              throw new FeishuFailure('conflict')
            }
          } finally {
            await unlink(candidate)
          }
          listener.configurationSaved()
          return { status: listener.status, saved }
        }
      }
      return { status: listener.status }
    } catch (error) {
      return {
        status: listener.status,
        problem: error instanceof FeishuFailure ? error.problem : 'config'
      }
    } finally {
      if (ownsWrite) {
        writing = false
      }
    }
  })
}
