import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  FeishuClassifierRoute,
  FeishuModel,
  FeishuResponse
} from '../../../../../shared/feishu-desktop'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { Button } from '../../ui/button'
import type { feishuCopy } from './feishu-copy'
import { requestFeishu } from './use-feishu-configuration'
import { subscribeModelMenuInvalidation } from '@/runtime/native-chat/model-catalogs/model-menu-invalidation'

type Models = NonNullable<FeishuResponse['models']>
const key = (model: FeishuModel) => JSON.stringify([model.connection, model.agent, model.model])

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
  const [models, setModels] = useState<Models>([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [picked, setPicked] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(() => {
    const current = ++generation.current
    setLoading(true)
    setModels([])
    void requestFeishu({ action: 'models', route: route.index, revision })
      .then((r) => {
        if (current === generation.current) {
          setModels(r.models ?? [])
        }
      })
      .catch(() => {})
      .finally(() => {
        if (current === generation.current) {
          setLoading(false)
          setLoaded(true)
        }
      })
  }, [revision, route.index])
  useEffect(() => {
    const off = subscribeModelMenuInvalidation({ kind: 'local' }, refresh)
    return () => {
      off()
      generation.current = -1
    }
  }, [refresh])
  const current = route.selection ? key(route.selection) : ''
  const selected = models.find((m) => key(m) === picked)
  const missing = loaded && !loading && route.selection && !models.some((m) => key(m) === current)
  return (
    <SettingsRow
      label={copy.routingModel}
      description={
        <>
          {route.chat}
          <br />
          {copy.currentModel} · {route.current ?? (route.session ? copy.legacyModel : copy.noModel)}
          {route.modelUnreported && ` · ${copy.legacyModel}`}
          {missing && ` · ${copy.unavailableModel}`}
        </>
      }
      control={
        <div className="flex flex-wrap items-center gap-1">
          <SettingsSearchableSelect
            compact
            ariaLabel={`${copy.routingModel} · ${route.chat}`}
            disabled={disabled}
            value={
              selected ? picked : models.some((m) => key(m) === current) ? current : copy.choose
            }
            groups={[
              {
                key: 'models',
                options: models.map((m) => ({
                  value: key(m),
                  label: `${m.agent} · ${m.label}`,
                  detail: m.model === m.label ? undefined : m.model
                }))
              }
            ]}
            onOpenChange={(open) => {
              if (open) {
                refresh()
              }
            }}
            emptyText={loading ? copy.loading : copy.noAvailableModels}
            searchPlaceholder={copy.choose}
            onValueChange={setPicked}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || loading || !selected || picked === current}
            onClick={() => {
              if (selected) {
                apply({
                  agent: selected.agent,
                  model: selected.model,
                  connection: selected.connection
                })
              }
            }}
          >
            {copy.applyModel}
          </Button>
        </div>
      }
    />
  )
}
