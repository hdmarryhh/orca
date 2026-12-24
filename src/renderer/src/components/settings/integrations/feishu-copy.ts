import type { FeishuProblem } from '../../../../../shared/feishu-desktop'
import type { Translate } from '@/i18n/use-translate'

export function feishuCopy(t: Translate) {
  return {
    rebindRequired: t(
      'feishu.rebindRequired',
      'Ordinary routing is paused because the legacy account, model or input limit cannot be verified. Choose a provider account and apply its model to resume.'
    ),
    accounts: t('feishu.accounts', 'AI Provider Accounts'),
    provider: t('feishu.provider', 'Provider account'),
    noProviders: t('feishu.noProviders', 'No connected provider accounts'),
    accountError: t('feishu.accountError', 'Could not load provider accounts'),
    modelErrorText: t('feishu.modelErrorText', 'This account could not list its models'),
    usage: t('feishu.usage', 'Usage tracking only'),
    globalLogin: t('feishu.globalLogin', 'Requires switching the shared host login'),
    unsupported: t('feishu.unsupported', 'Account-bound routing unavailable'),
    disconnected: t('feishu.disconnected', 'Disconnected'),
    routingModel: t('feishu.routingModel', 'Routing model'),
    currentModel: t('feishu.currentModel', 'Current'),
    legacyModel: t('feishu.legacyModel', 'Existing classifier \u00b7 model unreported'),
    noModel: t('feishu.noModel', 'No classifier'),
    unavailableModel: t('feishu.unavailableModel', 'Connection or model unavailable'),
    noAvailableModels: t(
      'feishu.noAvailableModels',
      'No models reported by connected chat providers'
    ),
    applyModel: t('feishu.applyModel', 'Apply model'),
    modelApplied: t(
      'feishu.modelApplied',
      'Routing model applied. New decisions use this classifier.'
    ),
    externalListener: t('feishu.externalListener', 'Independent listener'),
    modelError: t(
      'feishu.modelError',
      'Could not verify the selected connection and model. Check the provider connection and try again.'
    ),
    updateListener: t(
      'feishu.updateListener',
      'Update the independent listener to this build and restart it with the same configuration before applying a routing model.'
    ),
    lark: t('feishu.lark', 'Lark'),
    title: t('feishu.title', 'Feishu connector'),
    description: t(
      'feishu.description',
      'Connect Feishu or Lark bots to dedicated Orca chats on this computer.'
    ),
    configure: t('feishu.configure', 'Configure'),
    botMismatch: t(
      'feishu.botMismatch',
      'Select an available chat that belongs to the chosen Orca Bot.'
    ),
    identityMismatch: t(
      'feishu.identityMismatch',
      'The bot ID does not match the CLI profile. Read the bot ID before saving.'
    ),
    resetIdentity: t('feishu.resetIdentity', 'Rebuild binding'),
    rebuildHelp: t(
      'feishu.rebuildHelp',
      'Saving replaces all routes for this bot. Set the chat and permissions again. Discard edits to cancel.'
    ),
    changedIdentity: t(
      'feishu.changedIdentity',
      'The identity changed. Rebuild to start with empty routes and permissions.'
    ),
    partial: t('feishu.partial', 'Partially connected'),
    subscriptionHelp: t(
      'feishu.subscriptionHelp',
      'Check the affected profile, bot identity, chat binding and subscription.'
    ),
    applications: t('feishu.applications', 'Feishu bots'),
    addApplication: t('feishu.addApplication', 'Add bot'),
    discard: t('feishu.discard', 'Discard edits'),
    orcaBot: t('feishu.orcaBot', 'Orca Bot ID'),
    botHelp: t(
      'feishu.botHelp',
      'Optional. Select the Bot that owns the dedicated chat. The listener checks the pairing before delivery.'
    ),
    routingHelp: t(
      'feishu.routingHelp',
      'In shared groups, mention one bot at a time. Unmentioned replies need a unique thread owner. Start and stop apply to all bots.'
    ),
    profile: t('feishu.profile', 'CLI profile'),
    profileHelp: t('feishu.profileHelp', 'Choose a saved profile or enter its name.'),
    setup: t('feishu.setup', 'Set up a bot profile'),
    guide: t(
      'feishu.guide',
      'In the developer console, enable the bot and long connection, subscribe to im.message.receive_v1, grant message receive and send permissions, publish the app, and add the bot to your group. Install the official Lark CLI on this computer.'
    ),
    console: t('feishu.console', 'Developer console'),
    install: t('feishu.install', 'Lark CLI installation'),
    brand: t('feishu.brand', 'Platform'),
    brandFeishu: t('feishu.brandFeishu', 'Feishu'),
    appId: t('feishu.appId', 'App ID'),
    secret: t('feishu.secret', 'App secret'),
    secretHelp: t(
      'feishu.secretHelp',
      'The Lark CLI stores this credential under the new profile name entered above.'
    ),
    add: t('feishu.add', 'Create profile'),
    identity: t('feishu.identity', 'Bot open ID'),
    detect: t('feishu.detect', 'Read bot ID'),
    kind: t('feishu.kind', 'Conversation type'),
    group: t('feishu.group', 'Group'),
    p2p: t('feishu.p2p', 'Direct message'),
    any: t('feishu.any', 'Either'),
    chat: t('feishu.chat', 'Conversation ID'),
    chatHelp: t('feishu.chatHelp', 'Use the chat_id from a message event received by this app.'),
    session: t('feishu.session', 'Orca chat'),
    sessionHelp: t(
      'feishu.sessionHelp',
      'Choose a dedicated native chat, or use Copy Orca Session ID in its context menu and paste the ID here.'
    ),
    operators: t('feishu.operators', 'Allowed operators'),
    operatorsHelp: t(
      'feishu.operatorsHelp',
      'Enter sender open IDs from this app, separated by commas. These users can use the tools available to the selected Orca chat.'
    ),
    queuedMentionText: t('feishu.queuedMentionText', 'Queued mention reply'),
    queuedMentionHelp: t(
      'feishu.queuedMentionHelp',
      'Sent when someone mentions the bot while their Orca chat is busy. Leave blank to use the default.'
    ),
    import: t('feishu.import', 'Import a CLI configuration copy'),
    importHelp: t(
      'feishu.importHelp',
      'Import replaces the desktop configuration. The form edits the selected bot’s first route and preserves other routes and advanced options.'
    ),
    routes: t('feishu.routes', 'Saved routes'),
    save: t('feishu.save', 'Save configuration'),
    check: t('feishu.check', 'Check connection'),
    start: t('feishu.start', 'Start listener'),
    stop: t('feishu.stop', 'Stop listener'),
    saved: t('feishu.saved', 'Configuration saved.'),
    checked: t('feishu.checked', 'Bot identity and Orca routes verified.'),
    added: t('feishu.added', 'Profile created in the Lark CLI credential store.'),
    stopped: t('feishu.stopped', 'Stopped'),
    checking: t('feishu.checking', 'Checking bot and routes…'),
    starting: t('feishu.starting', 'Waiting for subscription…'),
    ready: t('feishu.ready', 'Ready'),
    reconnecting: t('feishu.reconnecting', 'Disconnected · reconnecting'),
    stopping: t('feishu.stopping', 'Stopping…'),
    error: t('feishu.error', 'Error'),
    config: t(
      'feishu.config',
      'Check the profile, ID prefixes, operators, and route configuration.'
    ),
    conflict: t('feishu.conflict', 'Configuration changed on disk. Reopen this panel to load it.'),
    busy: t('feishu.busy', 'Another connector operation is in progress.'),
    cli: t('feishu.cli', 'Install the official Lark CLI, then reopen this panel.'),
    profileError: t(
      'feishu.profileError',
      'Check the Lark CLI credentials and use a new name when creating a profile.'
    ),
    identityError: t(
      'feishu.identityError',
      'Could not read this bot. Check the app credentials and bot permissions.'
    ),
    checkError: t(
      'feishu.checkError',
      'Check failed. Verify the profile, bot ID, and each dedicated Orca chat.'
    ),
    listener: t(
      'feishu.listener',
      'Listener failed. Check for another listener for this bot, the event subscription, and SDK credentials if applicable.'
    ),
    timeout: t(
      'feishu.timeout',
      'Subscription timed out. Check the connection and event permissions.'
    ),
    storage: t('feishu.storage', 'Could not read or write the local configuration.'),
    status: t('feishu.status', 'Desktop listener'),
    loading: t('feishu.loading', 'Loading…'),
    imported: t('feishu.imported', 'Configuration copy imported.'),
    choose: t('feishu.choose', 'Choose…')
  }
}

export function errorText(copy: ReturnType<typeof feishuCopy>, problem: FeishuProblem) {
  if (problem === 'check') {
    return copy.checkError
  }
  if (problem === 'profile') {
    return copy.profileError
  }
  if (problem === 'identity') {
    return copy.identityError
  }
  return copy[problem]
}
