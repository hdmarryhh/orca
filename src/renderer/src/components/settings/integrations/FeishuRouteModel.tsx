import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  FeishuClassifierRoute,
  FeishuModel,
  FeishuProvider,
  FeishuResponse
} from '../../../../../shared/feishu-desktop'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { Button } from '../../ui/button'
import type { feishuCopy } from './feishu-copy'
import { requestFeishu } from './use-feishu-configuration'
import { useAppStore } from '@/store'

export function FeishuRouteModel({
  route,
  revision,
  copy,
  disabled,
  apply
}: {
  route: FeishuClassifierRoute
  revision: string
  copy: ReturnType<typeof feishuCopy>
  disabled: boolean
  apply: (model: FeishuModel) => void
}) {
  const [accounts, setAccounts] = useState<FeishuProvider[]>([])
  const [accountId, setAccountId] = useState(route.selection?.connection ?? '')
  const [picked, setPicked] = useState(route.selection?.model ?? '')
  const [models, setModels] = useState<NonNullable<FeishuResponse['models']>>([])
  const [accountState, setAccountState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [modelState, setModelState] = useState<'loading' | 'ready' | 'error'>('ready')
  const ag = useRef(0),
    mg = useRef(0)
  const account = accounts.find((a) => a.id === accountId)
  const agent = account?.reason ? undefined : account?.agent
  const refreshAccounts = useCallback(() => {
    const gen = ++ag.current
    setAccountState('loading')
    void requestFeishu({ action: 'providers', route: route.index, revision })
      .then((r) => {
        if (gen !== ag.current) {
          return
        }
        if (!r.providers) {
          throw new Error('Feishu directory unavailable')
        }
        setAccounts(r.providers)
        setAccountState('ready')
      })
      .catch(() => {
        if (gen === ag.current) {
          setAccounts([])
          setAccountState('error')
        }
      })
  }, [route.index, revision])
  const refreshModels = useCallback(() => {
    const gen = ++mg.current
    setModels([])
    if (!agent) {
      setModelState('ready')
      return
    }
    setModelState('loading')
    void requestFeishu({
      action: 'models',
      route: route.index,
      revision,
      agent,
      connection: accountId
    })
      .then((r) => {
        if (gen !== mg.current) {
          return
        }
        if (!r.models) {
          throw new Error('Feishu directory unavailable')
        }
        setModels(r.models)
        setModelState('ready')
      })
      .catch(() => {
        if (gen === mg.current) {
          setModelState('error')
        }
      })
  }, [route.index, revision, agent, accountId])
  useEffect(() => {
    refreshAccounts()
    return () => {
      ag.current = -1
    }
  }, [refreshAccounts])
  useEffect(() => {
    refreshModels()
    return () => {
      mg.current = -1
    }
  }, [refreshModels])
  const selected = models.find((m) => m.connection === accountId && m.model === picked)
  const saved = accounts.find((a) => a.id === route.selection?.connection)
  const current =
    route.selection && saved ? `${saved.label} · ${route.selection.model}` : route.current
  const missing =
    route.session?.startsWith('feishu-provider-') &&
    accountState === 'ready' &&
    (!saved ||
      saved.reason ||
      (accountId === saved.id &&
        modelState === 'ready' &&
        !models.some((m) => m.model === route.selection?.model)))
  const manage = () => {
    const state = useAppStore.getState()
    state.openSettingsTarget({ pane: 'accounts', repoId: null, hostScope: { kind: 'local' } })
    state.openSettingsPage()
  }
  return (
    <SettingsRow
      label={copy.routingModel}
      description={
        <>
          {route.chat}
          <br />
          {copy.currentModel} · {current ?? (route.session ? copy.legacyModel : copy.noModel)}
          {route.modelUnreported && ` · ${copy.legacyModel}`}
          {route.rebindRequired && (
            <>
              <br />
              {copy.rebindRequired}
            </>
          )}
          {missing && ` · ${copy.unavailableModel}`}
        </>
      }
      control={
        <div className="flex flex-col items-end gap-1">
          <div className="flex flex-wrap items-center justify-end gap-1">
            <SettingsSearchableSelect
              compact
              ariaLabel={copy.provider}
              value={account?.id ?? copy.provider}
              disabled={disabled}
              groups={[
                {
                  key: 'accounts',
                  options: accounts.map((a) => ({
                    value: a.id,
                    label: a.label,
                    detail: a.reason && copy[a.reason],
                    disabled: !!a.reason
                  }))
                }
              ]}
              onOpenChange={(open) => {
                if (open) {
                  refreshAccounts()
                }
              }}
              searchPlaceholder={copy.provider}
              emptyText={
                accountState === 'loading'
                  ? copy.loading
                  : accountState === 'error'
                    ? copy.accountError
                    : copy.noProviders
              }
              actions={[{ key: 'manage', label: copy.accounts, onSelect: manage }]}
              onValueChange={(id) => {
                setAccountId(id)
                setPicked('')
              }}
            />
            <SettingsSearchableSelect
              compact
              ariaLabel={copy.routingModel}
              value={selected?.model ?? copy.choose}
              disabled={disabled || !agent}
              groups={[
                {
                  key: 'models',
                  options: models.map((m) => ({
                    value: m.model,
                    label: m.label,
                    detail: m.label === m.model ? undefined : m.model
                  }))
                }
              ]}
              onOpenChange={(open) => {
                if (open) {
                  refreshModels()
                }
              }}
              searchPlaceholder={copy.choose}
              emptyText={
                modelState === 'loading'
                  ? copy.loading
                  : modelState === 'error'
                    ? copy.modelErrorText
                    : copy.noAvailableModels
              }
              onValueChange={setPicked}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={
                disabled ||
                accountState !== 'ready' ||
                !selected ||
                (accountId === route.selection?.connection && picked === route.selection?.model)
              }
              onClick={() => {
                if (selected) {
                  apply({ agent: selected.agent, model: picked, connection: accountId })
                }
              }}
            >
              {copy.applyModel}
            </Button>
          </div>
          {accountState === 'error' && <span role="alert">{copy.accountError}</span>}
          {modelState === 'error' && <span role="alert">{copy.modelErrorText}</span>}
          {accountState === 'ready' && !accounts.some((a) => !a.reason) && (
            <Button size="sm" variant="link" onClick={manage}>
              {copy.accounts}
            </Button>
          )}
        </div>
      }
    />
  )
}
