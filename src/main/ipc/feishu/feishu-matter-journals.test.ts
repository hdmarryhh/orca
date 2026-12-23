import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FeishuMatterJournals } from '../../feishu/feishu-matter-journals'
import { FeishuInbox } from '../../../cli/feishu/feishu-inbox'
import { mergeMatterSends } from '../../../cli/feishu/feishu-topics'
import { coldMatter } from '../../../cli/feishu/feishu-matter-recall'

it('keeps accepted sends across stale listener saves, cached reads and restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-feishu-sends-'))
  try {
    const folder = join(directory, 'ou_fixture')
    const listener = new FeishuInbox(folder)
    listener.state.threadBindings = ['old', 'other'].map((id) => ({
      id,
      route: 'route',
      session: `orca_session_id:${id}`,
      operationId: id,
      aliases: ['om_original'],
      title: 'Original',
      chatName: null,
      answered: true,
      updated: 10
    }))
    listener.save()
    const reader = new FeishuMatterJournals(directory)
    const host = new FeishuMatterJournals(directory)
    const read = (source = reader) => source.lookup(['local'], ['old', 'other'])
    const cold = [
      { sessionId: 'old', coldAt: 86_400_010 },
      { sessionId: 'other', coldAt: 86_400_010 }
    ]
    expect(await read()).toEqual(cold)
    await host.recordSend('old', { latestPersonAcceptedAt: async () => null })
    expect(await read()).toEqual(cold)
    await Promise.all(
      [100_000_000, 99_000_000].map((at) =>
        host.recordSend('old', { latestPersonAcceptedAt: async () => at })
      )
    )
    const revived = [{ sessionId: 'old', coldAt: 186_400_000 }, cold[1]]
    expect(await read()).toEqual(revived)
    listener.save()
    expect(await read(new FeishuMatterJournals(directory))).toEqual(revived)
    mergeMatterSends(listener)
    const original = listener.state.threadBindings[0]!
    expect(original).toMatchObject({
      session: 'orca_session_id:old',
      updated: 100_000_000,
      chatName: null,
      aliases: ['om_original']
    })
    expect(coldMatter(original, 186_399_999, new Set())).toBe(false)
    expect(coldMatter(original, 186_400_000, new Set())).toBe(true)
    expect(new FeishuInbox(folder).state.threadBindings).toEqual(listener.state.threadBindings)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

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
