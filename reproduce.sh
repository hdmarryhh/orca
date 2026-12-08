#!/usr/bin/env bash
set -eu
evidence="$(cd "$(dirname "$0")" && pwd)"
repo="$(git rev-parse --show-toplevel)"
cd "$repo"
export ORCA_BACKGROUND_LAUNCH=1
export NODE_PATH="$repo/node_modules"
pnpm exec esbuild src/main/ipc/feishu/feishu-matter-activity.ts --bundle --platform=node --format=cjs --external:electron --outfile="$evidence/handler.cjs"
cat <<'ENTRY' | pnpm exec esbuild --loader=ts --bundle --platform=node --format=cjs --outfile="$evidence/writer.cjs"
export { FeishuInbox } from './src/cli/feishu/feishu-inbox'
export { resolveTopicSession } from './src/cli/feishu/feishu-topics'
ENTRY
node "$evidence/run.cjs" "$@"
