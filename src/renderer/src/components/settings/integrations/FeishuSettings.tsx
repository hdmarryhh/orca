import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { requestFeishu, useFeishuConfiguration } from './use-feishu-configuration'
import { Button } from '../../ui/button'
import { DEFAULT_FEISHU_QUEUED_MENTION_TEXT } from '../../../../../shared/feishu-message-text'
import { Textarea } from '../../ui/textarea'
import { Input } from '../../ui/input'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  SettingsBadge,
  SettingsRow,
  SettingsSegmentedControl
} from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { FeishuRouteModel } from './FeishuRouteModel'
import { feishuCopy, errorText } from './feishu-copy'
import { INTEGRATION_SETTING_TARGET_IDS } from './integrations-search'

type Copy = ReturnType<typeof feishuCopy>
export function FeishuSettings() {
  const copy = feishuCopy(useTranslate())
  const [open, setOpen] = useState(false)
  return (
    <SettingsGroup id={INTEGRATION_SETTING_TARGET_IDS.feishu} title={copy.title}>
      <SettingsRow
        label={copy.description}
        control={
          <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
            {copy.configure}
            {open ? <ChevronDown /> : <ChevronRight />}
          </Button>
        }
      />
      {open && <FeishuForm copy={copy} />}
    </SettingsGroup>
  )
}

function FeishuForm({ copy }: { copy: Copy }) {
  const [brand, setBrand] = useState<'feishu' | 'lark'>('feishu')
  const [appId, setAppId] = useState('')
  const [secret, setSecret] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const {
    fields,
    external,
    incompatible,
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
  } = useFeishuConfiguration()
  const input = (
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
  const picker = (
    label: string,
    options: { id: string; label: string }[],
    change: (s: string) => void
  ) =>
    options.length ? (
      <SettingsSearchableSelect
        compact
        fitValue
        ariaLabel={label}
        value=""
        groups={[
          {
            key: label,
            options: options.map((x) => ({
              value: x.id,
              label: x.label,
              detail: x.id === x.label ? undefined : x.id
            }))
          }
        ]}
        searchPlaceholder={copy.choose}
        onValueChange={change}
      />
    ) : null
  return (
    <div className="pb-3">
      <fieldset disabled={busy || external || running || !loaded}>
        <SettingsRow
          label={copy.profile}
          htmlFor="feishu-profile"
          description={copy.profileHelp}
          control={
            <div className="flex flex-wrap items-center gap-1">
              {input('profile', fields.profile, (v) => set('profile', v))}
              {picker(
                copy.profile,
                profiles.map((id) => ({ id, label: id })),
                (v) => set('profile', v)
              )}
            </div>
          }
        />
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
            control={input('app', appId, setAppId, 'cli_…')}
          />
          <SettingsRow
            htmlFor="feishu-secret"
            label={copy.secret}
            description={copy.secretHelp}
            control={input('secret', secret, setSecret, undefined, 'password')}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!fields.profile || !appId || !secret}
            onClick={() => {
              void action(
                { action: 'profile', profile: fields.profile, appId, secret, brand },
                'added'
              )
              setSecret('')
            }}
          >
            {copy.add}
          </Button>
        </details>
        <SettingsRow
          label={copy.identity}
          htmlFor="feishu-identity"
          control={
            <div className="flex flex-wrap items-center gap-1">
              {input('identity', fields.botOpenId, (v) => set('botOpenId', v), 'ou_…')}
              <Button
                size="sm"
                variant="outline"
                disabled={!fields.profile}
                onClick={() => void action({ action: 'identity', profile: fields.profile })}
              >
                {copy.detect}
              </Button>
            </div>
          }
        />
        <SettingsRow
          label={copy.kind}
          control={
            <SettingsSegmentedControl
              ariaLabel={copy.kind}
              value={fields.kind}
              onChange={(v) => set('kind', v)}
              options={[
                { value: 'group', label: copy.group },
                { value: 'p2p', label: copy.p2p },
                ...(saved && saved.fields.kind === ''
                  ? [{ value: '' as const, label: copy.any }]
                  : [])
              ]}
            />
          }
        />
        <SettingsRow
          label={copy.chat}
          htmlFor="feishu-chat"
          description={copy.chatHelp}
          control={input('chat', fields.chat, (v) => set('chat', v), 'oc_…')}
        />
        <SettingsRow
          label={copy.session}
          htmlFor="feishu-session"
          description={copy.sessionHelp}
          control={
            <div className="flex flex-wrap items-center gap-1">
              {input('session', fields.session, (v) => set('session', v), 'orca_session_id:…')}
              {picker(copy.session, sessions, (v) => set('session', v))}
            </div>
          }
        />
        <SettingsRow
          label={copy.operators}
          htmlFor="feishu-operators"
          description={copy.operatorsHelp}
          control={input(
            'operators',
            operators,
            (v) => {
              setOperators(v)
              setNotice(undefined)
            },
            'ou_…'
          )}
        />
        <SettingsRow
          label={copy.queuedMentionText}
          htmlFor="feishu-queued-mention-text"
          description={copy.queuedMentionHelp}
          control={
            <Textarea
              id="feishu-queued-mention-text"
              className="w-56 max-w-full"
              rows={2}
              value={fields.queuedMentionText}
              onChange={(e) => set('queuedMentionText', e.target.value)}
              placeholder={DEFAULT_FEISHU_QUEUED_MENTION_TEXT}
            />
          }
        />
        <SettingsRow
          label={copy.import}
          description={copy.importHelp}
          control={
            <>
              <input
                hidden
                type="file"
                ref={file}
                accept=".json,application/json"
                onChange={async (e) => {
                  const item = e.target.files?.[0]
                  e.target.value = ''
                  if (!item) {
                    return
                  }
                  if (item.size > 1024 * 1024) {
                    setProblem('config')
                    return
                  }
                  try {
                    await action(
                      {
                        action: 'import',
                        contents: await item.text(),
                        revision: saved?.revision ?? null
                      },
                      'imported'
                    )
                  } catch {
                    setProblem('storage')
                  }
                }}
              />
              <Button variant="outline" size="sm" onClick={() => file.current?.click()}>
                {copy.choose}
              </Button>
            </>
          }
        />
      </fieldset>
      {saved?.classifiers.map((route) => (
        <FeishuRouteModel
          key={`${saved.revision}:${route.index}`}
          route={route}
          revision={saved.revision}
          copy={copy}
          disabled={busy || dirty || incompatible}
          apply={(selection) =>
            void action(
              { action: 'applyModel', route: route.index, revision: saved.revision, selection },
              'modelApplied'
            )
          }
        />
      ))}
      {incompatible && (
        <p role="status" className="text-settings-detail text-muted-foreground">
          {copy.updateListener}
        </p>
      )}
      <SettingsRow
        label={copy.status}
        description={saved ? `${copy.routes} · ${saved.routes}` : undefined}
        control={
          <SettingsBadge tone={status?.phase === 'ready' ? 'accent' : 'muted'}>
            {external ? copy.externalListener : status ? copy[status.phase] : copy.loading}
          </SettingsBadge>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={dirty ? 'default' : 'outline'}
          disabled={!loaded || busy || external || running || !dirty}
          onClick={() =>
            void action(
              { action: 'save', fields: draft, revision: saved?.revision ?? null },
              'saved'
            )
          }
        >
          {copy.save}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || dirty || running}
          onClick={() => void action({ action: 'check' }, 'checked')}
        >
          {copy.check}
        </Button>
        {running ? (
          <Button
            size="sm"
            variant="outline"
            disabled={status?.phase === 'stopping'}
            onClick={() => {
              void requestFeishu({ action: 'stop' })
                .then((r) => setStatus(r.status))
                .catch(() => setProblem('listener'))
            }}
          >
            {copy.stop}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={busy || external || dirty}
            onClick={() => void action({ action: 'start' })}
          >
            {copy.start}
          </Button>
        )}
      </div>
      {displayedError ? (
        <p role="alert" className="pt-2 text-settings-detail text-destructive">
          {errorText(copy, displayedError)}
        </p>
      ) : (
        notice && (
          <p role="status" className="pt-2 text-settings-detail text-muted-foreground">
            {copy[notice]}
          </p>
        )
      )}
    </div>
  )
}
