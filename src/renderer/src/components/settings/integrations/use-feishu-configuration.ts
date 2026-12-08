import { useEffect, useRef, useState } from 'react'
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
  const [saved, setSaved] = useState<FeishuSaved | null>(null)
  const [status, setStatus] = useState<FeishuStatus | null>(null)
  const [profiles, setProfiles] = useState<string[]>([])
  const [sessions, setSessions] = useState<NonNullable<FeishuResponse['sessions']>>([])
  const [problem, setProblem] = useState<FeishuProblem>()
  const [notice, setNotice] = useState<keyof ReturnType<typeof feishuCopy>>()
  const [owner, setOwner] = useState<FeishuResponse['owner']>()
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const lock = useRef(false)
  const apply = (s: FeishuSaved | null) => {
    setSaved(s)
    setFields(s?.fields ?? blank)
    setOperators(s?.fields.operators.join(', ') ?? '')
  }
  useEffect(() => {
    let cancelled = false
    const unsubscribe = window.api.feishu.onStatus(setStatus)
    void requestFeishu({ action: 'read' })
      .then((r) => {
        if (cancelled) {
          return
        }
        setStatus(r.status)
        setProblem(r.problem)
        setOwner(r.owner)
        apply(r.saved ?? null)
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
          apply(r.saved)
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
  const dirty = !saved || JSON.stringify(draft) !== JSON.stringify(saved.fields)
  const running = !!status && !['stopped', 'error'].includes(status.phase)
  const displayedError = problem ?? status?.problem
  return {
    fields,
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
