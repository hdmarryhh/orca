import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import type { FeishuMeeting } from './feishu-meetings'
import { larkRequest } from './feishu-transport'

export async function recoverRecordedTranscript(
  profile: string,
  meeting: FeishuMeeting,
  request = larkRequest
) {
  const directory = await mkdtemp(join(tmpdir(), 'orca-meeting-'))
  try {
    const info = await request(profile, ['vc', '+detail', '--meeting-ids', meeting.id])
    const meetings = z
      .object({
        data: z.object({
          meetings: z.array(
            z.object({
              meeting_id: z.string(),
              minute_token: z
                .string()
                .regex(/^[a-z0-9]+$/)
                .optional()
            })
          )
        })
      })
      .parse(info).data.meetings
    const linked = meetings.find((m) => m.meeting_id === meeting.id)
    if (!linked) {
      return undefined
    }
    const token = linked.minute_token
    if (!token) {
      return 'pending'
    }
    const raw = await request(
      profile,
      ['minutes', '+detail', '--minute-tokens', token, '--transcript'],
      undefined,
      'bot',
      directory
    )
    const confirmed = z
      .object({
        data: z.object({
          minutes: z.array(
            z.object({
              minute_token: z.string(),
              status: z.string().optional(),
              artifacts: z.object({ transcript_file: z.string() }).optional()
            })
          )
        })
      })
      .parse(raw).data.minutes
    if (
      confirmed.some(
        (m) =>
          m.minute_token === token &&
          (m.status === 'processing' || m.artifacts?.transcript_file === '')
      )
    ) {
      return 'pending'
    }
    if (!confirmed.some((m) => m.minute_token === token && m.artifacts?.transcript_file)) {
      return undefined
    }
    const text = await readFile(join(directory, 'minutes', token, 'transcript.txt'), 'utf8')
    if (text.trim()) {
      meeting.rows.push({ id: `recorded:${token}`, text, speaker: '', at: 0, source: 'recording' })
    }
    return undefined
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
