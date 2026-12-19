import type { FeishuInbox } from './feishu-inbox'

export function feishuAlertCommand(inbox: FeishuInbox, session: string, words: string): string {
  const [, operation, ...terms] = words.split(/\s+/)
  const query = terms.join(' ')
  const alerts = (inbox.state.alerts ?? []).filter((a) => a.session === session)
  if (operation === 'ack') {
    const alert = alerts.find((a) => a.id === query)
    if (alert) {
      alert.ack = true
      for (const incident of inbox.state.incidents ?? []) {
        if (incident.route === session && incident.ids.includes(query)) {
          incident.closed = true
        }
      }
    }
    return alert ? 'Alert acknowledged.' : 'No matching alert in this conversation.'
  }
  if (operation === 'list' || operation === 'search') {
    const closed = new Set(
      inbox.state.incidents?.filter((i) => i.route === session && i.closed).flatMap((i) => i.ids)
    )
    const rows = alerts
      .filter((a) =>
        operation === 'search' ? a.text.includes(query) : !a.ack && !closed.has(a.id)
      )
      .slice(-20)
    return rows.map((a) => `${a.id} · ${a.text.slice(0, 400)}`).join('\n') || 'No matching alerts.'
  }
  const now = Date.now()
  const active = (inbox.state.alertMutes ?? []).filter((rule) => rule.until > now)
  if (operation === 'mute') {
    const minutes = Number(terms[0]),
      phrase = terms.slice(1).join(' ')
    if (
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 43200 ||
      !phrase ||
      phrase.length > 256
    ) {
      return 'Use /alert mute <1–43200 minutes> <literal phrase>.'
    }
    const remaining = active.filter((rule) => rule.session !== session || rule.phrase !== phrase)
    if (remaining.filter((rule) => rule.session === session).length >= 100) {
      return 'This conversation already has 100 active mutes.'
    }
    inbox.state.alertMutes = [...remaining, { session, phrase, until: now + minutes * 60000 }]
    return `Muted matching cards for ${minutes} minutes.`
  }
  if (operation === 'unmute') {
    inbox.state.alertMutes = active.filter(
      (rule) => rule.session !== session || rule.phrase !== query
    )
    return inbox.state.alertMutes.length === active.length ? 'No matching mute.' : 'Mute removed.'
  }
  if (operation === 'mutes') {
    return (
      active
        .filter((rule) => rule.session === session)
        .map((rule) => `${new Date(rule.until).toISOString()} · ${rule.phrase}`)
        .join('\n') || 'No temporary mutes.'
    )
  }
  return 'Use /alert list, search <text>, ack <message id>, mute <minutes> <phrase>, mutes, or unmute <phrase>.'
}
