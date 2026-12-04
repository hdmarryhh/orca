import type * as ProcessHost from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { it, expect, vi } from 'vitest'
import { FeishuInbox } from './feishu-inbox'
import { feishuConfig } from './feishu-routing'
import { reviewFeishuIssues } from './feishu-issue-review'
import { registerTrackedTasks } from './feishu-tracking'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: vi.fn()
}))
it.each([false, true])(
  'uses configured table fields, local due dates and current members, and resumes the daily review only once (preview %s)',
  async (preview) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-issues-'))
    try {
      const now = Date.parse('2030-01-02T02:05:00Z'),
        due = Date.parse('2030-01-02T14:00:00Z')
      const table = {
        preview,
        base: 'BaseFixture',
        table: 'tblFixture',
        titleField: 'Title',
        sourceField: 'Source',
        initialStatus: { field: 'State', value: 'Open' },
        ownerField: 'Responsible',
        deadlineField: 'Target',
        review: {
          hour: 10,
          operator: 'ou_requester',
          statusField: 'State',
          ownerField: 'Responsible',
          dueField: 'Target',
          resolvedValues: ['Done']
        }
      }
      const config = feishuConfig.parse({
        profile: 'fixture',
        botOpenId: 'ou_bot',
        routes: [
          {
            session: 'orca_session_id:fixture',
            chat: 'oc_room',
            kind: 'group',
            operators: ['ou_requester'],
            tracking: { timezone: 'Asia/Singapore', register: table }
          }
        ]
      })
      const route = config.routes[0]!,
        register = route.tracking!.register!
      let inbox = new FeishuInbox(dir)
      const writes: unknown[] = []
      const run = vi.mocked(runProcess).mockReset()
      run.mockImplementation(async (spec) => {
        const args = spec.args ?? []
        let data
        if (args.includes('+chat-members-list')) {
          data = { users: [{ member_id: 'ou_requester' }, { member_id: 'ou_owner' }] }
        } else if (args.includes('POST')) {
          writes.push(JSON.parse(String(spec.input)).fields)
          data = { record: { record_id: 'recNew' } }
        } else if (args.some((s) => s.includes('/messages/'))) {
          const id = args
            .find((s) => s.includes('/messages/'))!
            .split('/')
            .at(-1)
          data = {
            items: [{ message_id: id, chat_id: id === 'om_foreign' ? 'oc_other' : 'oc_room' }]
          }
        } else {
          const item = (id: string, status: string, owner: string, date: number | null) => ({
            record_id: `rec${id}`,
            fields: {
              State: status,
              Responsible: [{ id: owner }],
              Target: date,
              Source: `om_${id}`
            }
          })
          data = {
            has_more: false,
            items: [
              item('today', 'Open', 'ou_owner', due),
              item('tomorrow', 'Open', 'ou_owner', due + 86400000),
              item('missing', 'Open', 'ou_former', null),
              item('closed', 'Done', 'ou_owner', due),
              item('foreign', 'Open', 'ou_owner', null)
            ]
          }
        }
        return {
          code: 0,
          signal: null,
          timedOut: false,
          stdout: JSON.stringify({ ok: true, data }),
          stderr: ''
        }
      })
      await reviewFeishuIssues(config, route, inbox, now)
      inbox = new FeishuInbox(dir)
      await reviewFeishuIssues(config, route, inbox, now + 1000)
      if (preview) {
        expect(inbox.state.issueReviews?.[route.session]?.preview).toMatchObject({
          rectoday: { mentions: ['ou_owner'] },
          recmissing: { mentions: ['ou_requester'] }
        })
      }
      expect(inbox.state.jobs.map((j) => [j.message.message_id, j.mentions])).toEqual(
        preview
          ? []
          : [
              ['om_today', ['ou_owner']],
              ['om_missing', ['ou_requester']]
            ]
      )
      inbox.state.followUps.push({
        session: route.session,
        chat: route.chat,
        operator: 'ou_requester',
        id: 'taskfixture',
        anchor: 'om_today',
        threaded: true,
        kind: 'task',
        text: 'Review queue',
        owner: 'ou_owner',
        deadline: due,
        due,
        registerTarget: JSON.stringify(register),
        registerId: 'fixture-token'
      })
      await registerTrackedTasks(config, route, inbox)
      await registerTrackedTasks(config, route, inbox)
      expect(preview ? [inbox.state.followUps[0]?.previewFields] : writes).toEqual([
        {
          Title: 'Review queue',
          Source: 'om_today',
          State: 'Open',
          Responsible: [{ id: 'ou_owner' }],
          Target: due
        }
      ])
      expect(inbox.state.followUps[0]?.recordId).toBe(preview ? undefined : 'recNew')
      if (preview) {
        expect(writes).toEqual([])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
