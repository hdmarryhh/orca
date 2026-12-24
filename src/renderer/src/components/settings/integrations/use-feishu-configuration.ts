import { useEffect, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type {
  FeishuProblem,
  FeishuRequest,
  FeishuResponse,
  FeishuRouteFields,
  FeishuSaved,
  FeishuStatus
} from '../../../../../shared/feishu-desktop'
import type { feishuCopy } from './feishu-copy'
const blank: FeishuRouteFields = {
  profile: '',
  botOpenId: '',
  queuedMentionText: '',
  kind: 'group',
  chat: '',
  session: '',
  operators: []
}
export const requestFeishu = (cmd: FeishuRequest) => window.api.feishu.request(cmd)

export function useFeishuConfiguration() {
  const [fields, setFields] = useState(blank)
  const [operators, setOperators] = useState('')
  const [document, setDocument] = useState<FeishuSaved | null>(null)
  const [index, setIndex] = useState(0)
  const [rebuild, setRebuild] = useState(false)
  const [bots, setBots] = useState<NonNullable<FeishuResponse['bots']>>([])
  const [phases, setPhases] = useState<FeishuResponse['phases']>()
  const saved = document?.bots[index]
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [profiles, setProfiles] = useState<string[]>([])
  const [sessions, setSessions] = useState<NonNullable<FeishuResponse['sessions']>>([])
  const [problem, setProblem] = useState<FeishuProblem>()
  const [notice, setNotice] = useState<keyof ReturnType<typeof feishuCopy>>()
  const [owner, setOwner] = useState<FeishuResponse['owner']>()
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const lock = useRef(false)
  const apply = (value: FeishuSaved | null, selected = 0) => {
    const next = value?.bots[selected]?.fields ?? blank
    setRebuild(false)
    setDocument(value)
    setIndex(selected)
    setFields(next)
    setOperators(next.operators.join(', '))
    setProblem(undefined)
    setNotice(undefined)
  }
  useEffect(() => {
    if (!loaded || !document) {
      return
    }
    let cancelled = false
    const stop = installWindowVisibilityInterval({
      intervalMs: 3000,
      slowWhileUnfocused: true,
      run: () => {
        if (!lock.current) {
          void requestFeishu({ action: 'status' })
            .then((r) => {
              if (!cancelled && !lock.current && !r.problem) {
                setOwner(r.owner)
                setStatus(r.status)
                setPhases(r.phases)
              }
            })
            .catch(() => {})
        }
      }
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [loaded, document])
  useEffect(() => {
    let cancelled = false
    const unsubscribe = window.api.feishu.onStatus((next) => {
      if (next.phase === 'stopped' || next.phase === 'starting') {
        setPhases(undefined)
      }
      setStatus(next)
    })
    void requestFeishu({ action: 'read' })
      .then((r) => {
        if (cancelled) {
          return
        }
        setStatus(r.status)
        apply(r.saved ?? null)
        setProblem(r.problem)
        setOwner(r.owner)
        setPhases(r.phases)
        setLoaded(!r.problem)
      })
      .catch(() => {
        if (!cancelled) {
          setProblem('storage')
        }
      })
    void requestFeishu({ action: 'choices' })
      .then((r) => {
        if (cancelled) {
          return
        }
        setBots(r.bots ?? [])
        setSessions(r.sessions ?? [])
        setProfiles(r.profiles ?? [])
        if (r.problem) {
          setProblem(r.problem)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProblem('cli')
        }
      })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])
  const action = async (cmd: FeishuRequest, success?: keyof ReturnType<typeof feishuCopy>) => {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setProblem(undefined)
    setNotice(undefined)
    await requestFeishu(cmd)
      .then((r) => {
        setStatus(r.status)
        setProblem(r.problem)
        if (r.problem) {
          return
        }
        if (r.saved) {
          apply(r.saved, cmd.action === 'import' ? 0 : index)
        }
        if (r.botOpenId) {
          setFields((f) => ({ ...f, botOpenId: r.botOpenId! }))
        }
        if (cmd.action === 'profile') {
          setProfiles((p) => [...new Set([...p, cmd.profile])])
        }
        setNotice(cmd.action === 'check' && !r.verified ? undefined : success)
      })
      .catch(() => setProblem('storage'))
      .finally(() => {
        lock.current = false
        setBusy(false)
      })
  }
  const set = <K extends keyof FeishuRouteFields>(key: K, value: FeishuRouteFields[K]) => {
    setFields((f) => ({ ...f, [key]: value }))
    setNotice(undefined)
    setProblem(undefined)
  }
  const draft = { ...fields, operators: operators.split(/[\s,，]+/).filter(Boolean) }
  const dirty = rebuild || !saved || JSON.stringify(draft) !== JSON.stringify(saved.fields)
  const running = !!status && !['stopped', 'error'].includes(status.phase)
  const displayedError = problem ?? status?.problem
  return {
    fields,
    rebuild,
    resetIdentity: () => {
      setRebuild(true)
      setFields({ ...blank, profile: fields.profile, botOpenId: fields.botOpenId })
      setOperators('')
      setProblem(undefined)
      setNotice(undefined)
    },
    index,
    bots,
    phases,
    applications: document?.bots ?? [],
    revision: document?.revision,
    select: (i: number) => apply(document, i),
    external: owner === 'external' || owner === 'incompatible',
    incompatible: owner === 'incompatible',
    set,
    operators,
    setOperators,
    saved,
    status,
    setStatus,
    profiles,
    sessions,
    setProblem,
    notice,
    setNotice,
    busy,
    loaded,
    action,
    draft,
    dirty,
    running,
    displayedError
  }
}
