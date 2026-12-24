import { app } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { connectorEnv, FeishuFailure, orcaProcess, runOrca } from './feishu-process'
import type { FeishuProblem, FeishuStatus } from '../../../shared/feishu-desktop'

export class FeishuListener {
  private current: FeishuStatus = { phase: 'stopped' }
  notify?: (status: FeishuStatus) => void
  get status() {
    return this.current
  }
  private set status(value: FeishuStatus) {
    this.current = value
    this.notify?.(value)
  }
  private pending?: AbortController
  private child?: ChildProcess
  private deadline?: NodeJS.Timeout

  get active() {
    return !!(this.pending || this.child)
  }

  async start(config: string, checkOnly: boolean, multi: boolean) {
    if (this.active) {
      throw new FeishuFailure('busy')
    }
    const controller = new AbortController()
    this.pending = controller
    this.status = { phase: 'checking' }
    try {
      const env = await connectorEnv()
      // The multi-bot listener verifies each subscription independently before admission.
      await runOrca(
        ['feishu', 'check', '--config', config, ...(multi && !checkOnly ? ['--dry-run'] : [])],
        'check',
        env,
        controller.signal
      )
      if (controller.signal.aborted || checkOnly) {
        this.status = { phase: 'stopped' }
        return !controller.signal.aborted
      }
      const { entry, ...spec } = orcaProcess({ ...env, ORCA_FEISHU_DESKTOP: '1' })
      const child = spawnProcess({
        ...spec,
        args: [entry, 'feishu', 'listen', '--config', config, '--environment', 'local'],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      })
      this.child = child
      this.status = { phase: 'starting' }
      const armDeadline = () => {
        clearTimeout(this.deadline)
        this.deadline = setTimeout(() => this.stop('timeout'), 60_000)
      }
      armDeadline()
      child.on('message', (phase) => {
        if (this.child !== child || !child.connected || this.status.phase === 'stopping') {
          return
        }
        if (phase === 'error') {
          this.stop('listener')
        }
        if (phase === 'ready' || phase === 'reconnecting') {
          this.status = { phase }
          if (phase === 'ready') {
            clearTimeout(this.deadline)
            this.deadline = undefined
          } else if (!this.deadline) {
            armDeadline()
          }
        }
      })
      const settled = () => {
        if (this.child !== child) {
          return
        }
        clearTimeout(this.deadline)
        this.child = undefined
        const { phase, problem } = this.status
        this.status =
          phase === 'stopping' && !problem
            ? { phase: 'stopped' }
            : { phase: 'error', problem: problem ?? 'listener' }
      }
      // Electron can omit close after the parent explicitly disconnects the IPC channel.
      child.once('exit', settled)
      child.once('close', settled)
      child.on('error', () => {
        if (!child.pid) {
          settled()
        } else if (this.child === child) {
          this.stop('listener')
        }
      })
      return true
    } catch (error) {
      if (controller.signal.aborted) {
        this.status = { phase: 'stopped' }
        return false
      }
      const problem = error instanceof FeishuFailure ? error.problem : 'listener'
      this.status = { phase: 'error', problem }
      throw new FeishuFailure(problem)
    } finally {
      this.pending = undefined
    }
  }

  configurationSaved() {
    if (!this.active && this.status.phase === 'error') {
      this.status = { phase: 'stopped' }
    }
  }

  stop(problem?: FeishuProblem) {
    if (!this.active || this.status.phase === 'stopping') {
      return
    }
    this.status = { phase: 'stopping', problem }
    clearTimeout(this.deadline)
    this.pending?.abort()
    const child = this.child
    if (child?.connected) {
      child.disconnect()
    }
    if (child) {
      this.deadline = setTimeout(() => {
        if (this.child === child) {
          this.status = { phase: 'stopping', problem: 'timeout' }
          child.kill('SIGKILL')
        }
      }, 45_000)
    }
  }
}

export const listener = new FeishuListener()
app.once('will-quit', () => listener.stop())
