import { realpath, readFile, stat, rm } from 'node:fs/promises'
import { writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { check } from 'proper-lockfile'
import type { FeishuListenerOwner } from './feishu-desktop'
import { isDefinitiveAbsence } from './errors/definitive-filesystem-absence'

const marker = (dir: string) => join(dir, 'listener-owner.json')

export async function registerFeishuListener(dir: string, file: string, sessions: string[]) {
  const lock = await stat(`${dir}.lock`)
  const identity = { version: 1, lock: lock.birthtimeMs, file: await realpath(file) }
  const acknowledge = (sessions: string[]) => {
    const path = marker(dir)
    writeFileSync(`${path}.new`, JSON.stringify({ ...identity, sessions }), { mode: 0o600 })
    renameSync(`${path}.new`, path)
  }
  acknowledge(sessions)
  return { acknowledge, unregister: () => rm(marker(dir), { force: true }) }
}

export async function externalFeishuListener(
  dir: string,
  file: string
): Promise<FeishuListenerOwner | undefined> {
  try {
    if (!(await check(dir))) {
      return undefined
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  }
  try {
    const owner = JSON.parse(await readFile(marker(dir), 'utf8'))
    const lock = await stat(`${dir}.lock`)
    if (
      owner.version === 1 &&
      owner.lock === lock.birthtimeMs &&
      owner.file === (await realpath(file))
    ) {
      return 'external'
    }
  } catch {
    // A listener without this protocol must be updated before changing its classifier.
  }
  return 'incompatible'
}

export async function waitForClassifier(dir: string, file: string, session: string) {
  const deadline = Date.now() + 10_000
  do {
    const owner = await externalFeishuListener(dir, file)
    if (!owner) {
      return true
    }
    if (owner === 'incompatible') {
      return false
    }
    const admitted = await readFile(marker(dir), 'utf8')
      .then((data) => JSON.parse(data).sessions)
      .catch(() => [])
    if (Array.isArray(admitted) && admitted.includes(session)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  return false
}
