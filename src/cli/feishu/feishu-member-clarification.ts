import type { MentionLine } from './feishu-mention-history'
import type { FeishuMessage } from './feishu-routing'

export function clarificationExchange(
  visible: MentionLine[],
  source: MentionLine,
  anchors: Pick<FeishuMessage, 'root_id' | 'reply_to'>
) {
  const quote =
    anchors.reply_to && anchors.reply_to !== anchors.root_id ? anchors.reply_to : undefined
  const end = quote
    ? visible.findIndex((line) => line.id === quote && line.speaker === 'HAL')
    : visible.length - 1
  const before = visible.slice(0, end + 1)
  const selected = before.indexOf(source)
  if (source.speaker !== 'HAL' || !source.text || selected === -1) {
    return
  }
  const start = before
    .slice(0, selected + 1)
    .findLastIndex((line) => line.speaker === 'HAL' && !!line.text && line.mentions === 'trigger')
  const directExchange =
    quote === source.id && (!source.mentions || source.mentions === 'trigger')
      ? [source]
      : undefined
  if (start === -1) {
    return directExchange
  }
  const exchange = before.slice(start)
  const members = new Set<string>()
  const hal = new Set([exchange[0]!.id])
  // The shared root cannot prove whom HAL addressed. Follow its native replies to this member.
  for (const line of exchange.slice(1)) {
    if (!line.text) {
      return directExchange
    }
    if (
      line.speaker === 'trigger' &&
      (!line.mentions || line.mentions === 'HAL') &&
      (!line.parentId || line.parentId === anchors.root_id || hal.has(line.parentId))
    ) {
      members.add(line.id)
    } else if (
      line.speaker === 'HAL' &&
      !line.mentions &&
      line.parentId &&
      members.has(line.parentId)
    ) {
      hal.add(line.id)
    } else {
      return directExchange
    }
  }
  return exchange
}
