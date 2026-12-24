// Keep the primary bot at the document root for existing listener managers.
export function feishuApplications(value: unknown): unknown[] {
  if (!value || typeof value !== 'object' || !('additionalBots' in value)) {
    return [value]
  }
  const { additionalBots, ...primary } = value
  if (!Array.isArray(additionalBots)) {
    throw new Error('Expected an array of additional Feishu bots.')
  }
  return [primary, ...additionalBots]
}
