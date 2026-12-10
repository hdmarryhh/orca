import type * as ProcessHost from '@orca/process-host'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { it, expect, vi } from 'vitest'
import { feishuConfig, type FeishuMessage } from './feishu-routing'
import { feishuContext } from './feishu-context'
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: vi.fn()
}))
it('decodes a voice note using the authorized source and installed local model or reports missing speech evidence', async () => {
  const model = join(tmpdir(), 'fixture-model.bin')
  const cfg = feishuConfig.parse({
    profile: 'fixture',
    botOpenId: 'ou_bot',
    routes: [
      {
        chat: 'oc_room',
        session: 'orca_session_id:fixture',
        operators: ['ou_owner'],
        voiceModel: model
      }
    ]
  })
  const message: FeishuMessage = {
    type: 'im.message.receive_v1',
    message_type: 'audio',
    sender_type: 'user',
    sender_id: 'ou_owner',
    message_id: 'om_source',
    chat_id: 'oc_room',
    chat_type: 'p2p',
    content: '<audio key="file_voice" duration="3s"/>'
  }
  const programs: string[] = []
  const run = vi.mocked(runProcess).mockReset()
  run.mockImplementation(async (spec) => {
    programs.push(spec.program)
    const args = spec.args ?? []
    if (spec.program === 'lark-cli') {
      expect(args).toEqual([
        '--profile',
        'fixture',
        'im',
        '+messages-resources-download',
        '--message-id',
        'om_source',
        '--file-key',
        'file_voice',
        '--type',
        'file',
        '--output',
        './attachment',
        '--as',
        'bot'
      ])
      writeFileSync(join(spec.cwd!, 'attachment'), 'fixture')
    } else if (spec.program === 'whisper-cli') {
      expect(args[args.indexOf('-m') + 1]).toBe(model)
      writeFileSync(`${args[args.indexOf('-of') + 1]}.txt`, 'Synthetic speech')
    }
    return { code: 0, signal: null, timedOut: false, stdout: '{"ok":true,"data":{}}', stderr: '' }
  })
  expect(await feishuContext(cfg, cfg.routes[0]!, message)).toContain('Synthetic speech')
  expect(programs).toEqual(['lark-cli', 'ffmpeg', 'whisper-cli'])
  run.mockRejectedValueOnce(new Error('missing resource'))
  expect(await feishuContext(cfg, cfg.routes[0]!, message)).toContain('Do not infer its contents')
})
