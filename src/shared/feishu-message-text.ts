export const DEFAULT_FEISHU_QUEUED_MENTION_TEXT = '收到，已排队。'
export const FEISHU_ROUTING_BYTES = 3000
export const FEISHU_ROUTING_TOKENS = 4000
export const FEISHU_REPLY_CHUNK_BYTES = 8000

export function feishuFinalInstructions(request: string) {
  return `When the linked Item is done, start your final message with FEISHU_FINAL ${request} alone on the first line. The following lines go to everyone in the original Feishu conversation. Write your own public answer. Keep worker reports, internal status, private decisions and approvals in Orca. Use NO_REPLY if already delivered or no public reply is appropriate.`
}

export function feishuWorkerInstructions(request: string) {
  // The runtime binds the dispatch to the opener only when the key is the final line.
  return `\nIf you did not delegate, reply directly with the public answer only. Do not include a header, worker key or control line.\nOnly if you delegate to workers: start workers with --item on one Item in this chat. While waiting, end with FEISHU_PENDING. After worker_done, finish the Item if the work is complete. ${feishuFinalInstructions(request)}\nFeishu worker reply key ${request}`
}

export function hasFeishuReplyControl(text: string, request?: string) {
  return (
    /FEISHU_(?:FINAL|PENDING)|Feishu worker reply key|--feishu-request [0-9a-f]{64}/i.test(text) ||
    (!!request && text.includes(request))
  )
}
