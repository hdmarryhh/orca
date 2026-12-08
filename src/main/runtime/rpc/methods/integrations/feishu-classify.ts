import { defineMethod, notShared } from '../../core'
import { FeishuClassifyParams } from '../../../../../shared/rpc-contract/feishu-classify-params'
import { routingProviderRequest } from '../../../../feishu/feishu-provider-accounts'
export const FEISHU_CLASSIFY_METHODS = [
  defineMethod({
    name: 'feishu.classify',
    ...notShared('accounts-admin'),
    params: FeishuClassifyParams,
    handler: async ({ selection, prompt }, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Feishu routing requires the local connector.')
      }
      try {
        const result = await routingProviderRequest(
          runtime,
          selection,
          prompt ? { model: selection.model, prompt } : undefined
        )
        if (!result.models.some((m) => m.id === selection.model)) {
          throw new Error('Model unavailable')
        }
        return { reply: result.reply }
      } catch {
        throw new Error(
          'Selected Feishu provider account or model is unavailable. Check AI Provider Accounts.'
        )
      }
    }
  })
]
