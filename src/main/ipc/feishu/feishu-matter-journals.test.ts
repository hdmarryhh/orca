import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FeishuMatterJournals } from './feishu-matter-journals'

it('projects only requested sessions on the journal host across atomic replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-feishu-matters-'))
  try {
    const folder = join(directory, 'ou_example')
    await mkdir(folder)
    const file = join(folder, 'inbox.json')
    const journal = {
      version: 1,
      host: 'local',
      jobs: [],
      followUps: [],
      threadBindings: ['old', 'unrelated'].map((id) => ({
        id,
        route: 'route',
        session: `orca_session_id:${id}`,
        title: 'private message',
        answered: true,
        updated: 10
      }))
    }
    await writeFile(file, JSON.stringify(journal))
    const reader = new FeishuMatterJournals(directory)
    const read = () => reader.lookup(['local'], ['old'])
    expect(await read()).toEqual([{ sessionId: 'old', coldAt: 86_400_010 }])
    expect(await reader.lookup(['another-host'], ['old'])).toEqual([])
    await writeFile(
      `${file}.new`,
      JSON.stringify({ ...journal, jobs: [{ session: 'route', topic: 'old' }] })
    )
    await rename(`${file}.new`, file)
    expect(await read()).toEqual([{ sessionId: 'old', coldAt: null }])
    await writeFile(file, '{')
    expect(await read()).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
