#!/usr/bin/env bash
# Read-only handshake with the independent ledger writer. Never execute a rerun.
set -euo pipefail
[[ "$GITHUB_RUN_ATTEMPT" == 1 && "$GITHUB_REF" == refs/heads/main && "$GITHUB_REF_PROTECTED" == true ]] || exit 1
gh api repos/Lexsv/general-project/branches/release-ledger | jq -e '.protected == true' >/dev/null
for ((i=0; i<90; i++)); do
  snapshot=$(gh api 'repos/Lexsv/general-project/contents/ledger.json?ref=release-ledger' --jq .content | base64 -d)
  phase=$(jq -er --arg id "$CANDIDATE" --arg sha "$GITHUB_SHA" --arg run "$GITHUB_RUN_ID" '
    select(.workflow == $sha and .current.candidateId == $id and
           (.run == $run or (.run == null and .current.status == "DRAFT"))) | .current.status' <<<"$snapshot")
  [[ "$phase" == "$1" ]] && exit 0
  case "$1/$phase" in
    BUILDING/DRAFT|VALIDATING/BUILDING|VALIDATING/BUILT) sleep 10 ;;
    *) echo "Unexpected reservation phase" >&2; exit 1 ;;
  esac
done
echo "Timed out waiting for ledger writer" >&2
exit 1
