import { Button } from '../../ui/button'
import { SettingsRow, SettingsBadge } from '../form-controls/SettingsFormControls'
import type { feishuCopy } from './feishu-copy'
import type { useFeishuConfiguration } from './use-feishu-configuration'

type Props = {
  copy: ReturnType<typeof feishuCopy>
  form: ReturnType<typeof useFeishuConfiguration>
}

export function FeishuSubscriptions({ copy, form }: Props) {
  const { applications, phases, index, busy, dirty, select, saved, external, running } = form
  if (!applications.length) {
    return null
  }
  return (
    <SettingsRow
      label={copy.applications}
      description={copy.routingHelp}
      control={
        <div className="flex flex-wrap items-center gap-1">
          {applications.map(({ fields: app }, i) => {
            const phase = external || running ? phases?.[app.botOpenId] : undefined
            return (
              <Button
                key={app.botOpenId}
                size="sm"
                variant={index === i ? 'secondary' : 'outline'}
                aria-pressed={index === i}
                disabled={busy || dirty}
                onClick={() => select(i)}
              >
                {app.profile} ·{' '}
                {phase
                  ? copy[phase]
                  : external
                    ? copy.externalListener
                    : running
                      ? copy.starting
                      : copy.stopped}
              </Button>
            )
          })}
          {dirty ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => select(saved ? index : 0)}
            >
              {copy.discard}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || external || running}
              onClick={() => select(applications.length)}
            >
              {copy.addApplication}
            </Button>
          )}
        </div>
      }
    />
  )
}

export function FeishuSummary({ copy, form }: Props) {
  const { applications, phases, external, running, saved, status } = form
  const ready = applications.filter((b) => phases?.[b.fields.botOpenId] === 'ready').length
  const failed = applications.filter((b) =>
    ['error', 'reconnecting'].includes(phases?.[b.fields.botOpenId] ?? '')
  )
  const multi = applications.length > 1 && (external || running)
  const partial = multi && ready > 0 && ready < applications.length
  const label = partial
    ? copy.partial
    : external
      ? copy.externalListener
      : multi && !ready && status?.phase === 'ready'
        ? copy.starting
        : status
          ? copy[status.phase]
          : copy.loading
  return (
    <>
      <SettingsRow
        label={copy.status}
        description={saved ? `${copy.routes} · ${saved.routes}` : undefined}
        control={
          <SettingsBadge
            tone={
              status?.phase === 'ready' && (!multi || ready === applications.length)
                ? 'accent'
                : 'muted'
            }
          >
            {label}
            {multi && ` · ${ready}/${applications.length}`}
          </SettingsBadge>
        }
      />
      {failed.length > 0 && (running || external) && (
        <p role="status" className="pb-2 text-settings-detail text-muted-foreground">
          {failed.map((b) => b.fields.profile).join(', ')} · {copy.subscriptionHelp}
        </p>
      )}
    </>
  )
}
