import { choices } from './feishu-choices'
import { feishuSettingsRequest } from './feishu-settings-request'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  feishuSubscriptionPhase,
  externalFeishuListener,
  waitForClassifier
} from '../../../shared/feishu-listener-owner'
import { routingProviders, routingProviderRequest } from '../../feishu/feishu-provider-accounts'
import { describeRoute, prepareClassifier } from './feishu-models'
import { app } from 'electron'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readBotIdentity, verifyApplications } from './feishu-identity'
import type { FeishuResponse, FeishuSaved, FeishuPhase } from '../../../shared/feishu-desktop'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  writeAgentConfigIfUnchanged,
  readAgentConfigText
} from '../../mcp-servers/agent-configs/agent-config-file-write'
import { linkWithoutReplacing } from '../../filesystem/link-without-replacing'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { isFullTrustUIRenderer } from '../ui'
import { editConfiguration, projectConfiguration } from './feishu-configuration'
import { listener } from './feishu-listener'
import { FeishuFailure, runLark, runOrca } from './feishu-process'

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

export function registerFeishuHandlers(ipc: IpcHandleRegistrar, runtime: OrcaRuntimeService) {
  const dir = join(app.getPath('userData'), 'feishu')
  const file = join(dir, 'desktop.json')
  const owner = async (saved: FeishuSaved) => {
    if (listener.active) {
      return 'desktop' as const
    }
    const owners = await Promise.all(
      saved.bots.map((b) => externalFeishuListener(join(dir, b.fields.botOpenId), file))
    )
    return owners.includes('incompatible') ? ('incompatible' as const) : owners.find(Boolean)
  }
  const snapshot = async (saved: FeishuSaved) => {
    const phases: Record<string, FeishuPhase> = {}
    const manager = await owner(saved)
    await Promise.all(
      saved.bots.map(async ({ fields }) => {
        const phase = await feishuSubscriptionPhase(join(dir, fields.botOpenId))
        if (phase) {
          phases[fields.botOpenId] = phase
        }
      })
    )
    return { status: listener.status, owner: manager, phases }
  }
  let writing = false
  ipc.handle('feishu:request', async (event, raw: unknown): Promise<FeishuResponse> => {
    if (
      !isFullTrustUIRenderer(event.sender) ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Desktop window required.')
    }
    const sender = event.sender
    listener.notify = (status) => {
      if (isFullTrustUIRenderer(sender)) {
        sender.send('feishu:status', status)
      }
    }
    const message = feishuSettingsRequest.safeParse(raw)
    if (!message.success) {
      return { status: listener.status, problem: 'config' }
    }
    const cmd = message.data
    let ownsWrite = false
    try {
      switch (cmd.action) {
        case 'status': {
          const saved = await readConfig(file)
          return saved ? await snapshot(projectConfiguration(saved)) : { status: listener.status }
        }
        case 'stop':
          listener.stop()
          break
        case 'read': {
          const saved = await readConfig(file)
          if (!saved) {
            return { status: listener.status, saved: null }
          }
          const config = projectConfiguration(saved)
          await Promise.all(
            config.bots.flatMap((b) => b.classifiers).map((r) => describeRoute(runtime, r))
          )
          return {
            ...(await snapshot(config)),
            saved: config
          }
        }
        case 'providers':
        case 'models':
        case 'applyModel': {
          if (cmd.action === 'applyModel') {
            if (writing) {
              throw new FeishuFailure('busy')
            }
            ownsWrite = writing = true
          }
          const contents = await readConfig(file)
          if (!contents) {
            throw new FeishuFailure('config')
          }
          const saved = projectConfiguration(contents)
          if (saved.revision !== cmd.revision) {
            throw new FeishuFailure('conflict')
          }
          const index = saved.bots.findIndex((b) =>
            b.classifiers.some((r) => r.index === cmd.route)
          )
          const application = saved.bots[index]
          const target = application?.classifiers.find((r) => r.index === cmd.route)
          if (!application || !target) {
            throw new FeishuFailure('config')
          }
          if (cmd.action === 'providers') {
            return { status: listener.status, providers: await routingProviders(runtime) }
          }
          if (cmd.action === 'models') {
            try {
              const { models } = await routingProviderRequest(runtime, cmd)
              return {
                status: listener.status,
                models: models.map((m) => ({
                  agent: cmd.agent,
                  connection: cmd.connection,
                  model: m.id,
                  label: m.label
                }))
              }
            } catch {
              throw new FeishuFailure('modelError')
            }
          }
          const ensureListener = async () => {
            if ((await owner(saved)) === 'incompatible') {
              throw new FeishuFailure('updateListener')
            }
          }
          await ensureListener()
          const binding = await prepareClassifier(runtime, cmd.selection)
          await ensureListener()
          const raw = JSON.parse(contents)
          const selected = index === 0 ? raw : raw.additionalBots[index - 1]
          selected.routes[target.routeIndex].classifier = binding
          const candidate = `${JSON.stringify(raw, null, 2)}\n`
          if (!(await writeAgentConfigIfUnchanged(file, candidate, contents))) {
            throw new FeishuFailure('conflict')
          }
          const applied = await waitForClassifier(
            join(dir, application.fields.botOpenId),
            file,
            binding.session
          ).catch(() => false)
          if (!applied) {
            if (!(await writeAgentConfigIfUnchanged(file, contents, candidate))) {
              throw new FeishuFailure('conflict')
            }
            throw new FeishuFailure('updateListener')
          }
          const published = projectConfiguration(candidate)
          await Promise.allSettled(
            published.bots.flatMap((b) => b.classifiers).map((r) => describeRoute(runtime, r))
          )
          return { status: listener.status, saved: published }
        }
        case 'choices':
          return {
            ...(await choices()),
            status: listener.status,
            bots: runtime.bots.list().map((b) => ({ id: b.id, label: b.name }))
          }
        case 'identity': {
          const botOpenId = await readBotIdentity(cmd.profile)
          return { status: listener.status, botOpenId }
        }
        case 'start':
        case 'check': {
          const previous = await readConfig(file)
          if (
            writing ||
            (cmd.action === 'start' && previous && (await owner(projectConfiguration(previous))))
          ) {
            throw new FeishuFailure('busy')
          }
          return {
            verified: await listener.start(
              file,
              cmd.action === 'check',
              !!previous && projectConfiguration(previous).bots.length > 1
            ),
            status: listener.status
          }
        }
        case 'profile':
        case 'save':
        case 'import': {
          if (writing || listener.active) {
            throw new FeishuFailure('busy')
          }
          ownsWrite = writing = true
          const previous = await readConfig(file)
          if (previous && (await owner(projectConfiguration(previous)))) {
            throw new FeishuFailure('busy')
          }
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
          if (
            (previous === null ? null : projectConfiguration(previous).revision) !== cmd.revision
          ) {
            throw new FeishuFailure('conflict')
          }
          const contents =
            cmd.action === 'import'
              ? cmd.contents
              : editConfiguration(previous, cmd.fields, cmd.bot, cmd.rebuild)
          const saved = projectConfiguration(contents)
          if (await owner(saved)) {
            throw new FeishuFailure('busy')
          }
          await mkdir(dir, { recursive: true, mode: 0o700 })
          const candidate = join(dir, `${randomUUID()}.json`)
          await writeFile(candidate, contents, { flag: 'wx', mode: 0o600 })
          try {
            await runOrca(['feishu', 'check', '--dry-run', '--config', candidate], 'config')
            await verifyApplications(
              cmd.action === 'save' ? [saved.bots[cmd.bot ?? 0]!] : saved.bots,
              new Set(runtime.bots.list().map((b) => b.id))
            )
            if (await owner(saved)) {
              throw new FeishuFailure('busy')
            }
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
