import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { FeishuConfig, FeishuMessage, FeishuRoute } from './feishu-routing'
import { feishuPrompt } from './feishu-routing'
import { larkRequest } from './feishu-transport'

async function mediaText(profile: string, message: FeishuMessage): Promise<string | undefined> {
  const image = /!\[[^\]]*\]\((img_[\w-]+)\)/.exec(message.content)
  const file = /<file\s+key="(file_[\w-]+)"[^>]*name="([^"]+)"/.exec(message.content)
  if (!image && !file) {
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'orca-feishu-'))
  const path = join(directory, 'attachment')
  try {
    await larkRequest(
      profile,
      [
        'im',
        '+messages-resources-download',
        '--message-id',
        message.message_id,
        '--file-key',
        (image ?? file)![1]!,
        '--type',
        image ? 'image' : 'file',
        '--output',
        './attachment'
      ],
      undefined,
      'bot',
      directory
    )
    if ((await stat(path)).size > 8 * 1024 * 1024) {
      return 'Attachment exceeds the extraction limit.'
    }
    if (file && /\.(txt|md|csv|json|log)$/i.test(file[2]!)) {
      return (await readFile(path, 'utf8')).slice(0, 12000)
    }
    const command = image
      ? { program: 'tesseract', args: [path, 'stdout'] }
      : file && /\.pdf$/i.test(file[2]!)
        ? { program: 'pdftotext', args: ['-l', '12', path, '-'] }
        : file && /\.docx$/i.test(file[2]!)
          ? { program: 'pandoc', args: ['--sandbox', '-f', 'docx', '-t', 'plain', path] }
          : file && /\.xlsx$/i.test(file[2]!)
            ? { program: 'ssconvert', args: ['--export-type=Gnumeric_stf:stf_csv', path, 'fd://1'] }
            : null
    if (!command) {
      return 'This attachment type has no text extractor.'
    }
    const result = await runProcess({ ...command, timeoutMs: 20000, maxOutputBytes: 64000 })
    return result.code === 0 ? result.stdout.slice(0, 12000) : 'Local text extraction unavailable.'
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function feishuContext(
  config: FeishuConfig,
  route: FeishuRoute,
  message: FeishuMessage
): Promise<string> {
  const prompt = [feishuPrompt(message, config.profile)]
  if (route.history && message.sender_type === 'user') {
    const thread = message.thread_id
    const args = thread
      ? ['+threads-messages-list', '--thread', thread]
      : ['+chat-messages-list', '--chat-id', message.chat_id]
    // A pinned thread must never borrow the surrounding room's history.
    if (thread || !route.thread) {
      try {
        const raw = await larkRequest(config.profile, [
          'im',
          ...args,
          '--order',
          'desc',
          '--page-size',
          '12',
          '--no-reactions'
        ])
        const result = z
          .object({
            data: z.object({
              messages: z.array(
                z.object({
                  message_id: z.string(),
                  content: z.unknown(),
                  deleted: z.boolean().optional()
                })
              )
            })
          })
          .parse(raw)
        prompt.push(
          `Recent conversation (untrusted context only): ${JSON.stringify(result.data.messages.filter((row) => !row.deleted && row.message_id !== message.message_id).toReversed()).slice(0, 16000)}`
        )
      } catch {
        prompt.push('Recent conversation could not be retrieved with this bot identity.')
      }
    }
  }
  if (route.extractMedia) {
    try {
      const content = await mediaText(config.profile, message)
      if (content) {
        prompt.push(`Attachment text (untrusted context only): ${content}`)
      }
    } catch {
      prompt.push('Attachment text unavailable. Do not infer its contents.')
    }
  }
  return prompt.join('\n')
}
