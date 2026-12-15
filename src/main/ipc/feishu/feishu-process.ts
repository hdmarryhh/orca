import { app } from 'electron'
import { join, dirname, delimiter } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { FeishuProblem } from '../../../shared/feishu-desktop'
import { runCliFsReadsAsync } from '../../../shared/shell/command-resolution/cli-fs-reads'
import { executableCommandLookup } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { hydrateShellPath } from '../../startup/shell-environment/hydrate-shell-path'

export class FeishuFailure extends Error {
  constructor(readonly problem: FeishuProblem) {
    super(problem)
  }
}

export async function larkProcess() {
  const shell = await hydrateShellPath()
  const path = [...shell.segments, process.env.PATH ?? ''].filter(Boolean).join(delimiter)
  const program = await runCliFsReadsAsync(executableCommandLookup('lark-cli', { pathEnv: path }))
  if (!program) {
    throw new FeishuFailure('cli')
  }
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path') {
      delete env[key]
    }
  }
  env.PATH = [dirname(program), path].join(delimiter)
  return { program, env, cwd: app.getPath('userData') }
}

export function orcaProcess(env: NodeJS.ProcessEnv = process.env) {
  const root = app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked') : app.getAppPath()
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    ELECTRON_RUN_AS_NODE: '1',
    ORCA_USER_DATA_PATH: app.getPath('userData')
  }
  delete childEnv.NODE_OPTIONS
  return {
    program: process.execPath,
    entry: join(root, 'out', 'cli', 'index.js'),
    env: childEnv,
    cwd: app.getPath('userData')
  }
}

export async function runOrca(
  args: string[],
  problem: FeishuProblem,
  env?: NodeJS.ProcessEnv,
  signal?: AbortSignal
) {
  const { entry, ...spec } = orcaProcess(env)
  const result = await runProcess({
    ...spec,
    args: [entry, ...args, '--environment', 'local', '--json'],
    timeoutMs: 60_000,
    signal,
    maxOutputBytes: 4 * 1024 * 1024
  })
  if (result.code !== 0 || result.outputTruncated) {
    throw new FeishuFailure(problem)
  }
  const parsed: unknown = JSON.parse(result.stdout)
  return parsed
}

export async function connectorEnv() {
  const { program, env } = await larkProcess()
  return { ...env, ORCA_FEISHU_DESKTOP_CLI: program }
}

export async function runLark(args: string[], problem: FeishuProblem, input?: string) {
  const spec = await larkProcess()
  const result = await runProcess({
    ...spec,
    args,
    input,
    timeoutMs: 30_000,
    maxOutputBytes: 256 * 1024
  })
  if (result.code !== 0 || result.outputTruncated) {
    throw new FeishuFailure(problem)
  }
  return result.stdout
}
