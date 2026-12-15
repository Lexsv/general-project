#!/usr/bin/env bash
set -eu
launcher="$(cd "$(dirname "$0")" && pwd)/device.sh"
exec codex -c "mcp_servers.general_project_emulator.command=\"$launcher\"" -c 'mcp_servers.general_project_emulator.args=["mcp"]' "$@"
