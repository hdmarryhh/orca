import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export type RuntimeAccountSettings = {
  claudeManagedAccounts?: GlobalSettings['claudeManagedAccounts']
  claudeOAuthUsageEnabled?: GlobalSettings['claudeOAuthUsageEnabled']
  httpProxyUrl?: GlobalSettings['httpProxyUrl']
  httpProxyBypassRules?: GlobalSettings['httpProxyBypassRules']
  activeClaudeManagedAccountId?: GlobalSettings['activeClaudeManagedAccountId']
  activeClaudeManagedAccountIdsByRuntime?: GlobalSettings['activeClaudeManagedAccountIdsByRuntime']
  activeCodexManagedAccountId?: GlobalSettings['activeCodexManagedAccountId']
  activeCodexManagedAccountIdsByRuntime?: GlobalSettings['activeCodexManagedAccountIdsByRuntime']
  agentWorkspaceTrustEnabled?: GlobalSettings['agentWorkspaceTrustEnabled']
  opencodeSessionCookie?: GlobalSettings['opencodeSessionCookie']
  geminiCliOAuthEnabled?: GlobalSettings['geminiCliOAuthEnabled']
  codexManagedAccounts?: GlobalSettings['codexManagedAccounts']
  codexShareHistoryAcrossAccounts?: GlobalSettings['codexShareHistoryAcrossAccounts']
  providerAccountOrder?: GlobalSettings['providerAccountOrder']
  automaticAccountSwitching?: GlobalSettings['automaticAccountSwitching']
  pausedAccounts?: GlobalSettings['pausedAccounts']
  automaticAccountSwitchHistory?: GlobalSettings['automaticAccountSwitchHistory']
  automaticAccountSwitchFloors?: GlobalSettings['automaticAccountSwitchFloors']
  managedAccountDisplayNames?: GlobalSettings['managedAccountDisplayNames']
  codexSessionSourceHome?: GlobalSettings['codexSessionSourceHome']
}
