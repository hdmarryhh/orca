import { escapeRegex } from '../../shared/text/regex-escaping'
import type { FeishuConfig } from './feishu-routing'

function normalized(text: string) {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
}

function addressesSelf(text: string, name: string) {
  const target = escapeRegex(name)
  const verb =
    '(?:请|麻烦|帮|确认|核实|提供|发|给|分享|能|可以|开通|处理|补充|申请|索取|获取|核对|查|要|拿|看看|说一下|please|can you)'
  const boundary = `(?=$|[\\s,!?。:;、()【】]|\\.(?![\\w-])|${verb})`
  return new RegExp(
    [
      `(?<![a-z0-9_.])@\\s*${target}${boundary}`,
      `(?:请|麻烦|找|问问?|联系|通知|让|交给|转给|发给|向|跟|咨询|询问|求助于|私聊|私信|\\b(?:ask|contact|ping|check with)\\s+)\\s*${target}${boundary}`,
      `(?:^|[。!?,\\n])\\s*${target}[,、\\s]*${verb}`
    ].join('|'),
    'u'
  ).test(text)
}

export function memberAnswer(
  config: FeishuConfig,
  context: { names: ReadonlySet<string>; others: ReadonlySet<string> },
  question: string,
  answer: string
) {
  const text = normalized(answer)
    .replace(/^[ \t]*>.*$/gm, '')
    .replace(/“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|`[^`]*`/g, '')
  const otherNames = new Set([...context.others].map(normalized))
  const aliases = [...context.names, ...(config.transport === 'sdk' ? ['Orca'] : [])]
  const explicit = new RegExp(
    `<at\\s+user_id\\s*=\\s*["']?${escapeRegex(config.botOpenId)}["']?\\s*>`,
    'i'
  )
  if (
    !explicit.test(answer) &&
    !addressesSelf(text, 'self') &&
    !aliases.map(normalized).some((name) => !otherNames.has(name) && addressesSelf(text, name))
  ) {
    return answer
  }
  if (/gitlab|仓库|权限/i.test(question)) {
    return '我无法在群聊中查询或开通仓库权限。请通过项目现有的申请渠道向仓库管理员说明仓库路径和所需权限，无需在群里发送账号或凭证。'
  }
  if (/试玩|体验版|试用版/.test(question)) {
    return '我目前无法核实可用的试玩链接。请先查看群公告或原帖中的试玩入口。如果有多个版本，请告诉我项目名和平台，我可以帮你根据群里的信息区分。'
  }
  return '我无法直接查询账号或执行操作。请补充具体问题和可公开的相关信息，我可以根据这段对话帮你判断下一步。'
}
