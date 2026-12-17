#!/usr/bin/env bash
# Hosted ephemeral runners only. No deployment environment, cache or login.
set -euo pipefail
tools="$RUNNER_TEMP/gp-tools"
mkdir -p "$tools"
# Both hosted jobs use the same Node and package manager as the image build.
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund pnpm@10.28.2 playwright@1.56.1
GOBIN="$tools" go install github.com/zricethezav/gitleaks/v8@v8.30.1
{
  echo "$tools/node_modules/.bin"
  echo "$tools"
} >> "$GITHUB_PATH"
echo "PLAYWRIGHT_MODULE=$tools/node_modules/playwright" >> "$GITHUB_ENV"
