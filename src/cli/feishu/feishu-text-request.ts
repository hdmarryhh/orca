// Match the instruction at a clause boundary, including after a preamble or a named new matter.
const editInstruction =
  /(?:^|[。！？!?：:，,；;\n])\s*(?:请|麻烦|帮我|帮忙|你能|能否|能不能|可以|一下)*(?:(?:把|将)([^。！？!?：:；;\n]{1,80}?))?(总结|汇总|整理|梳理|概括|改写|精简|翻译)/u

export function textEditRequest(text: string) {
  const words = text
    .trim()
    .replace(/^(?:@[^\s]+\s+)+/u, '')
    .trim()
  const edit = editInstruction.exec(words.slice(0, 500))
  if (!edit) {
    return
  }
  const afterVerb = words.slice(edit.index + edit[0].length)
  const delimiter = /[：:\n]/u.exec(afterVerb)
  const instruction = afterVerb.slice(0, delimiter?.index)
  const source = (edit[1] ?? instruction).trim()
  const material = delimiter && afterVerb.slice(delimiter.index + 1).trim()
  const inlineSource = !!(
    material &&
    /[\p{L}\p{N}]/u.test(material) &&
    !/^(?:要求|格式|字数|篇幅|措辞|语气|不超过|控制在|仅保留|只保留|请参考|请参照)/u.test(
      material
    ) &&
    /^(?:以下|如下|下[面列文]|这(?:条|段|份|则)(?:安排|通知|话|文字|材料|内容|说明))/u.test(
      source
    ) &&
    !/(?:上次|之前|先前|那个|那件|那份|上一条|如上|见上|同上|照旧|详见|见附件)/u.test(words)
  )
  const verb = edit[2]
  const title = /《([^《》\n<>@]{1,24})》/u.exec(words)?.[0]
  let nextStep = title ? `先看${title}的相关内容，再整理要点` : '先看相关内容，再整理要点'
  if (/提醒/u.test(instruction)) {
    nextStep = /一句/u.test(instruction) ? '按你的要求整理成一句提醒' : '按你的要求整理成提醒'
  } else if (verb === '改写' || verb === '精简' || verb === '翻译') {
    nextStep = `按你的要求${verb}这段内容`
  }
  return { inlineSource, nextStep }
}
