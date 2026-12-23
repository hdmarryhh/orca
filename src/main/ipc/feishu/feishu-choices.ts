import { z } from 'zod'
import type { FeishuResponse } from '../../../shared/feishu-desktop'
import { FeishuFailure, runLark, runOrca } from './feishu-process'

export async function choices(): Promise<Omit<FeishuResponse, 'status'>> {
  const [profiles, sessions] = await Promise.allSettled([
    runLark(['profile', 'list'], 'profile').then((text) =>
      z
        .array(z.object({ name: z.string() }))
        .parse(JSON.parse(text))
        .map((p) => p.name)
    ),
    runOrca(['agent', 'list'], 'check').then((value) => {
      const { result } = z
        .object({
          result: z.object({
            agents: z.array(
              z.object({
                kind: z.string(),
                orcaSessionId: z.string().nullable(),
                title: z.string().nullable(),
                workspace: z.string()
              })
            )
          })
        })
        .parse(value)
      return result.agents.flatMap((a) =>
        a.kind === 'chat' && a.orcaSessionId
          ? [
              {
                id: `orca_session_id:${a.orcaSessionId}`,
                label: [a.workspace, a.title].filter(Boolean).join(' · ')
              }
            ]
          : []
      )
    })
  ])
  return {
    profiles: profiles.status === 'fulfilled' ? profiles.value : [],
    sessions: sessions.status === 'fulfilled' ? sessions.value : [],
    problem:
      profiles.status === 'rejected'
        ? profiles.reason instanceof FeishuFailure
          ? profiles.reason.problem
          : 'profile'
        : undefined
  }
}
