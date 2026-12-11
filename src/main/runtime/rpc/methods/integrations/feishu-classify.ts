import { legacyRoutingRequest } from '../../../../feishu/feishu-legacy-provider'
import { defineMethod, notShared } from '../../core'
import { FeishuClassifyParams } from '../../../../../shared/rpc-contract/feishu-classify-params'
import { routingProviderRequest } from '../../../../feishu/feishu-provider-accounts'
import { FEISHU_QUESTION_METHODS } from './feishu-questions'

export const FEISHU_CLASSIFY_METHODS = [
  ...FEISHU_QUESTION_METHODS,
  defineMethod({
    name: 'feishu.classify',
    ...notShared('accounts-admin'),
    params: FeishuClassifyParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Feishu routing requires the local connector.')
      }
      const { prompt } = params
      if ('legacySession' in params) {
        const result = await legacyRoutingRequest(runtime, params.legacySession, prompt).catch(
          () => undefined
        )
        return result
          ? { reply: result.reply, inputTokens: result.inputTokens }
          : { rebindRequired: true }
      }
      const { selection } = params
      try {
        const result = await routingProviderRequest(
          runtime,
          selection,
          prompt ? { model: selection.model, prompt } : undefined
        )
        if (!result.models.some((m) => m.id === selection.model)) {
          throw new Error('Model unavailable')
        }
        return { reply: result.reply, inputTokens: result.inputTokens }
      } catch {
        throw new Error(
          'Selected Feishu provider account or model is unavailable. Check AI Provider Accounts.'
        )
      }
    }
  })
]
