import {
  FeishuQuestionsParams,
  FeishuAnswerParams,
  type FeishuSourceProof
} from '../../../../../shared/rpc-contract/feishu-question-params'
import { feishuQuestionReference } from '../../../../../shared/feishu-question-reference'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { defineMethod, notShared, type RpcContext } from '../../core'

function sourceOf(source: FeishuSourceProof, context: RpcContext) {
  const session = parseOrcaSessionAddress(source.session)
  if (!session) {
    throw new Error('Invalid Feishu source session.')
  }
  return {
    request: feishuQuestionReference(source),
    chatId: context.runtime.botItems.chatRootOf(session)
  }
}

export const FEISHU_QUESTION_METHODS = [
  defineMethod({
    name: 'feishu.questions',
    ...notShared('workspace'),
    params: FeishuQuestionsParams,
    handler: async ({ sources }, context) =>
      context.runtime.bots.enabled()
        ? context.runtime.botItems.store().feishuQuestions(sources.map((s) => sourceOf(s, context)))
        : []
  }),
  defineMethod({
    name: 'feishu.answerQuestion',
    ...notShared('workspace'),
    params: FeishuAnswerParams,
    handler: async (params, context) => {
      const { botItems, bots } = context.runtime
      bots.assertEnabled()
      const changed = await botItems
        .store()
        .answerFeishuQuestion(
          sourceOf(params.source, context),
          params.event,
          params.line,
          params.answer,
          params.source.sender,
          params.message
        )
      if (changed) {
        botItems.changed([changed])
        await botItems.sendOwedMail()
      }
      return { accepted: !!changed }
    }
  })
]
