import { botItemAskOf } from '../../shared/bots/bot-item-ask'
import { botItemAnswersText } from '../../shared/bots/bot-item-answer-lines'
import { botItemWaitingAsk } from '../../shared/bots/bot-item-question-answers'
import { botItemEventId } from '../../shared/bots/bot-items'
import type { FeishuQuestionLine } from '../../shared/rpc-contract/feishu-question-params'
import { BotItemsOwner } from './bot-items-owner'
import { eventRecordOf, eventViewOf } from './bot-items-rows'

type Source = { request: string; chatId: string }

export class BotItemsFeishu extends BotItemsOwner {
  private openFeishuAsk(uid: string, event: number, { request, chatId }: Source) {
    const item = this.get(uid)
    if (
      !item ||
      item.chatId !== chatId ||
      item.assigneeKind ||
      item.actsForAccounts ||
      item.status === 'done' ||
      item.status === 'canceled' ||
      this.waitingAsk(item) !== event
    ) {
      return
    }
    const events = this.db
      .prepare('SELECT * FROM item_events WHERE item_uid = ? ORDER BY id')
      .all(uid)
      .map((row) => eventViewOf(eventRecordOf(row)))
    const ask = events.find((row) => row.id === botItemEventId(event))
    if (
      ask?.actor.kind !== 'bot' ||
      ask.actor.chatId !== chatId ||
      ask.actor.botId !== item.ownerBotId
    ) {
      return
    }
    const waiting = botItemWaitingAsk(item, events)
    if (waiting?.askId !== ask.id || botItemAskOf(ask.data)?.feishuRequest !== request) {
      return
    }
    return { waiting, item }
  }

  feishuQuestions(sources: Source[]): FeishuQuestionLine[] {
    const byRequest = new Map(sources.map((source) => [source.request, source]))
    const rows = this.db
      .prepare(`SELECT e.item_uid, e.id, json_extract(e.data, '$.ask.feishuRequest') AS request
      FROM item_events e JOIN items i ON i.uid = e.item_uid
      WHERE json_extract(e.data, '$.ask.feishuRequest') IN (SELECT value FROM json_each(?))
        AND i.status NOT IN ('done','canceled')`)
      .all(JSON.stringify([...byRequest.keys()]))
    return rows.flatMap((row) => {
      const event = Number(row.id)
      const source = byRequest.get(String(row.request))
      const open = source && this.openFeishuAsk(String(row.item_uid), event, source)
      if (!source || !open) {
        return []
      }
      return open.waiting.shape.decisions.flatMap((q, line) =>
        open.waiting.answers[line] === null
          ? [
              {
                request: source.request,
                event,
                line,
                prompt: q.question,
                options: q.replies.map((r) => r.label),
                multi: !!q.multi
              }
            ]
          : []
      )
    })
  }

  answerFeishuQuestion(
    source: Source,
    event: number,
    line: number,
    answer: string,
    sender: string,
    message: string
  ) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT item_uid FROM item_events WHERE id = ?').get(event)
      if (!row) {
        return null
      }
      const uid = String(row.item_uid)
      const open = this.openFeishuAsk(uid, event, source)
      if (!open || open.waiting.answers[line] !== null) {
        return null
      }
      const { item, waiting } = open
      const q = waiting.shape.decisions[line]!
      let picks: number[] = []
      let words = answer
      if (q.replies.length) {
        if (!/^[1-8](?:\s*[,，]\s*[1-8])*$/.test(answer)) {
          return null
        }
        picks = [...new Set(answer.split(/[,，]/).map((n) => Number(n) - 1))].sort((a, b) => a - b)
        if ((!q.multi && picks.length !== 1) || picks.some((n) => !q.replies[n])) {
          return null
        }
        words = picks.map((n) => q.replies[n]!.label).join(', ')
      }
      const text = botItemAnswersText(
        waiting.shape,
        waiting.answers.map((_, at) => (at === line ? words : null))
      )
      const actor = { kind: 'orca', why: 'feishu_requester' } as const
      const now = Date.now()
      this.appendEvent(
        uid,
        'commented',
        actor,
        {
          text,
          answers: waiting.askId,
          feishuSender: sender,
          feishuMessage: message,
          decisions: waiting.answers.map((_, at) => (at === line ? { picks, text: words } : null))
        },
        true,
        now
      )
      this.endSnooze(uid, actor, now)
      if (item.status === 'needs_you') {
        this.writeStatus(uid, 'working', null, actor, now)
        this.appendEvent(
          uid,
          'status',
          actor,
          { from: item.status, to: 'working', cause: 'answer' },
          true,
          now
        )
      }
      return { uid, ownerBotId: item.ownerBotId }
    })
  }
}
