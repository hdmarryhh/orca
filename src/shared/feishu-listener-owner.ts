import { realpath, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from 'proper-lockfile'
import type { FeishuListenerOwner, FeishuPhase } from './feishu-desktop'
import { isDefinitiveAbsence } from './errors/definitive-filesystem-absence'

export const listenerOwnerFile = (dir: string) => join(dir, 'listener-owner.json')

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
    const owner = JSON.parse(await readFile(listenerOwnerFile(dir), 'utf8'))
    const lock = await stat(`${dir}.lock`)
    if (
      owner.version === 2 &&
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

export async function feishuSubscriptionPhase(dir: string): Promise<FeishuPhase | undefined> {
  try {
    const { phase, lock } = JSON.parse(await readFile(listenerOwnerFile(dir), 'utf8'))
    if (
      ['starting', 'ready', 'reconnecting', 'error'].includes(phase) &&
      lock === (await stat(`${dir}.lock`)).birthtimeMs &&
      (await check(dir))
    ) {
      return phase
    }
  } catch {
    // The subscription has not registered or just stopped.
  }
  return undefined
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
    const admitted = await readFile(listenerOwnerFile(dir), 'utf8')
      .then((data) => JSON.parse(data).sessions)
      .catch(() => [])
    if (Array.isArray(admitted) && admitted.includes(session)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  return false
}
