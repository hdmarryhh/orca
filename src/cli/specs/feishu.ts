import { CLI_GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FEISHU_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['feishu', 'actions'],
    usage: 'orca feishu actions [--json]',
    allowedFlags: ['help', 'json'],
    summary: 'Show the supported Feishu operations, resource bindings and operator inputs'
  },
  {
    path: ['feishu', 'check'],
    usage: 'orca feishu check --config <file> [--environment <host>] [--dry-run] [--json]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'config', 'dry-run'],
    notes: ['Use --dry-run for local configuration validation without connecting.'],
    summary: 'Verify a local Feishu bot profile and its dedicated Orca chat routes'
  },
  {
    path: ['feishu', 'listen'],
    usage: 'orca feishu listen --config <file> [--environment <host>]',
    allowedFlags: [...CLI_GLOBAL_FLAGS, 'config'],
    summary: 'Receive authorized Feishu messages and return Orca answers to their origin',
    notes: ['Keep this command running on the computer with the bot profile. Stop with Ctrl+C.']
  }
]
