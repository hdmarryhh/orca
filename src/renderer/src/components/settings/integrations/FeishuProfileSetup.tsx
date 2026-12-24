import { useState } from 'react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import type { feishuCopy } from './feishu-copy'
import type { useFeishuConfiguration } from './use-feishu-configuration'

export const feishuInput = (
  id: string,
  value: string,
  change: (v: string) => void,
  placeholder?: string,
  type = 'text'
) => (
  <Input
    id={`feishu-${id}`}
    value={value}
    type={type}
    autoComplete="off"
    spellCheck={false}
    density="compact"
    className="w-56 max-w-full"
    onChange={(e) => change(e.target.value)}
    placeholder={placeholder}
  />
)

export function FeishuProfileSetup({
  copy,
  profile,
  action
}: {
  copy: ReturnType<typeof feishuCopy>
  profile: string
  action: ReturnType<typeof useFeishuConfiguration>['action']
}) {
  const [brand, setBrand] = useState<'feishu' | 'lark'>('feishu')
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')

  return (
    <details className="py-2 text-settings-detail">
      <summary className="cursor-pointer font-medium">{copy.setup}</summary>
      <p className="pt-2 text-muted-foreground">{copy.guide}</p>
      <div className="flex flex-wrap gap-2 py-2">
        {[
          [
            copy.console,
            brand === 'feishu' ? 'https://open.feishu.cn/app' : 'https://open.larksuite.com/app'
          ],
          [copy.install, 'https://github.com/larksuite/cli']
        ].map(([label, url]) => (
          <Button key={url} size="sm" variant="link" onClick={() => openAppHttpLink(url!)}>
            {label}
          </Button>
        ))}
      </div>
      <SettingsRow
        label={copy.brand}
        control={
          <SettingsSegmentedControl
            ariaLabel={copy.brand}
            value={brand}
            onChange={setBrand}
            options={[
              { value: 'feishu', label: copy.brandFeishu },
              { value: 'lark', label: copy.lark }
            ]}
          />
        }
      />
      <SettingsRow
        htmlFor="feishu-app"
        label={copy.appId}
        control={feishuInput('app', appId, setAppId, 'cli_…')}
      />
      <SettingsRow
        htmlFor="feishu-secret"
        label={copy.secret}
        description={copy.secretHelp}
        control={feishuInput('secret', secret, setSecret, undefined, 'password')}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!profile || !appId || !secret}
        onClick={() => {
          void action({ action: 'profile', profile, appId, secret, brand }, 'added')
          setSecret('')
        }}
      >
        {copy.add}
      </Button>
    </details>
  )
}
