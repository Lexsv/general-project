#!/usr/bin/env bash
set -euo pipefail
node scripts/mcp-catalog-browser.mjs
node scripts/routing-ui-smoke.cjs
node scripts/routing-ui-smoke.cjs --mobile
node --input-type=module -e 'import {verifyMobile} from "./tests/mobile-browser.mjs"; await verifyMobile((await import(process.env.PLAYWRIGHT_MODULE+"/index.mjs")).chromium)'
