import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { FeishuClassifierRoute, FeishuModel } from '../../../shared/feishu-desktop'
import { detectAgentsOnHost } from '../../preflight/workspace-agent-detection'
import { STRUCTURED_AGENT_RUNTIME_METADATA } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { createBackgroundStructuredAgentSession } from '../../runtime/rpc/methods/structured-agent-session-create-background'
import { requireStructuredHost } from '../../bots/bot-structured-host'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  classifierModels,
  newClassifierSessionId
} from '../../runtime/agent-session/feishu-classifier-model'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { FeishuFailure, runOrca } from './feishu-process'
import { z } from 'zod'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'

async function classifierRecord(runtime: OrcaRuntimeService, session?: string) {
  if (!session) {
    return
  }
  const target = await resolveAgentConversation(runtime, session).catch(() => null)
  return target?.kind === 'chat' ? target.record : undefined
}

export async function describeRoute(runtime: OrcaRuntimeService, route: FeishuClassifierRoute) {
  const record = await classifierRecord(runtime, route.session)
  if (record) {
    route.workspace = `id:${record.location.workspaceId}`
    if (!route.selection) {
      const model =
        record.options?.model ??
        (
          await (
            await requireStructuredHost(runtime)
          )
            .readOptions(record.sessionId)
            .catch(() => null)
        )?.current.model
      route.current = [record.provider, model].filter(Boolean).join(' · ')
      if (!model) {
        route.modelUnreported = true
      }
    }
  }
  if (!route.workspace) {
    const business = await classifierRecord(runtime, route.businessSession)
    if (business) {
      route.workspace = `id:${business.location.workspaceId}`
    }
  }
  return route
}

export async function availableModels(
  runtime: OrcaRuntimeService,
  route: FeishuClassifierRoute,
  onlyAgent?: string
) {
  if (!route.workspace) {
    throw new FeishuFailure('modelError')
  }
  const workspace = route.workspace
  const settings = runtime.requireStore().getSettings()
  const installed = await detectAgentsOnHost(
    { kind: 'local' },
    { disabledTuiAgents: settings.disabledTuiAgents, agentCmdOverrides: settings.agentCmdOverrides }
  )
  const agents = STRUCTURED_AGENT_RUNTIME_METADATA.filter(
    ({ definition }) =>
      (!onlyAgent || onlyAgent === definition.agent) &&
      installed.includes(definition.agent) &&
      definition.restingOptions.acceptsKey('model')
  )
  return (
    await Promise.all(
      agents.map(({ definition }) =>
        classifierModels(runtime, definition.agent, workspace).catch(() => [])
      )
    )
  ).flat()
}

export async function prepareClassifier(
  runtime: OrcaRuntimeService,
  route: FeishuClassifierRoute,
  selection: FeishuModel
) {
  const rows = await availableModels(runtime, route, selection.agent)
  if (!rows.some((r) => r.model === selection.model && r.connection === selection.connection)) {
    throw new FeishuFailure('modelError')
  }
  const sessionId = newClassifierSessionId(selection)
  const created = await createBackgroundStructuredAgentSession({
    runtime,
    ensureHost: () => requireStructuredHost(runtime),
    caller: { callerKey: 'feishu-settings' },
    envelope: {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: route.workspace!,
    agent: selection.agent,
    optionsMode: 'replace-model-selection',
    options: { model: selection.model },
    activate: false,
    atRest: true,
    userConversationName: `Feishu · ${selection.model}`
  })
  if (!created.ok) {
    throw new FeishuFailure('modelError')
  }
  const session = `orca_session_id:${sessionId}`
  const discard = () => closeStructuredAgentSessionChild(sessionId, { runtime })
  try {
    const sent = await runOrca(
      [
        'agent',
        'send',
        '--id',
        session,
        '--text',
        'Reply only READY. This checks the Feishu routing model.'
      ],
      'modelError'
    )
    const {
      result: {
        receipt: { requestId }
      }
    } = z
      .object({
        result: z.object({
          status: z.literal('accepted'),
          receipt: z.object({ requestId: z.string() })
        })
      })
      .parse(sent)
    const waited = await runOrca(
      ['agent', 'wait', '--request-id', requestId, '--timeout', '45'],
      'modelError'
    )
    z.object({
      result: z.object({
        status: z.literal('done'),
        turn: z.literal('own'),
        outcome: z.literal('success')
      })
    }).parse(waited)
    return { binding: { ...selection, session }, discard }
  } catch {
    await discard()
    throw new FeishuFailure('modelError')
  }
}
