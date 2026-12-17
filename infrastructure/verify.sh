#!/usr/bin/env bash
set -euo pipefail
# Keep signing secrets out of package scripts, Docker and test subprocesses.
unset KEYSTORE_PASSWORD KEY_PASSWORD KEYSTORE_BASE64
cd "$(dirname "$0")/.."
mode=${1:-local}
if [[ $mode == --ci-build || $mode == --ci-test ]]; then
  [[ ${GITHUB_ACTIONS:-} == true ]] || exit 1
  [[ $mode == --ci-test && -f .release/images.json || $mode == --ci-build && ! -e .release ]] || {
    echo 'CI requires a fresh runner checkout' >&2; exit 1;
  }
else
  [[ $mode == local ]] || exit 1
  rm -f .release/candidate.json .release/mobile.json .release/verified.json .release/verified.tmp
fi
mkdir -p .release
if [[ $mode == local ]]; then export PATH="/usr/bin:$PATH"; fi
revision=$(git rev-parse HEAD)
clean() {
  local head changes
  head=$(git rev-parse HEAD)
  changes=$(git status --porcelain)
  [[ $head == "$revision" && -z $changes ]] || {
    echo "Commit the exact source before verification" >&2; exit 1;
  }
}
clean
python3 infrastructure/release.py check-version
project="gp-check-$$-$RANDOM"
unset COMPOSE_PROFILES QDRANT_API_KEY OLLAMA_BASE_URL DAY18_INSTRUCTION_DETECTOR_MODEL DAY18_INSTRUCTION_DETECTOR_PROVIDER
export APP_ENV=STAGE APP_PORT=0 COMPOSE_DISABLE_ENV_FILE=1
export WEB_IMAGE="gp-web:$revision" BACKEND_IMAGE="gp-backend:$revision"
compose=(docker compose --env-file /dev/null -p "$project" -f infrastructure/compose.prod.yml)
cleanup() {
  if [[ -n ${stage_web:-} ]]; then docker stop "$stage_web" >/dev/null; fi
  if [[ -n ${stage_api:-} ]]; then docker stop "$stage_api" >/dev/null; fi
  if [[ ${started:-} == yes ]]; then "${compose[@]}" down -v; fi
  if [[ -n ${qdrant:-} ]]; then docker stop "$qdrant" >/dev/null; fi
  rm -f .release/check.tar
}
trap cleanup EXIT
if [[ $mode != --ci-test ]]; then
  gitleaks git . --redact --ignore-gitleaks-allow --no-banner
  clean
  for component in web backend; do
    target=$component
    if [[ $component == web ]]; then target=frontend; fi
    git archive "$revision" | docker buildx build --platform linux/amd64 --load --provenance=false \
      --label "org.opencontainers.image.revision=$revision" \
      --label "org.opencontainers.image.version=$(cat "$component/VERSION")" \
      --label "org.opencontainers.image.title=$component" \
      --label "org.opencontainers.image.source=https://github.com/Lexsv/general-project" \
      --metadata-file ".release/$component-build.json" --target "$target" -t "gp-$component:$revision" -f infrastructure/Dockerfile -
  done
fi
web=$(docker image inspect --format '{{.Id}}' "$WEB_IMAGE")
backend=$(docker image inspect --format '{{.Id}}' "$BACKEND_IMAGE")
if [[ $mode != --ci-test ]]; then
  for component in web backend; do
    id=$backend
    if [[ $component == web ]]; then id=$web; fi
    docker save "$id" > .release/check.tar
    python3 infrastructure/release.py bind-archive "$component"
    docker run --rm -v general-project-trivy-cache:/root/.cache/trivy \
      -v "$PWD/.release/check.tar:/image.tar:ro" aquasec/trivy:0.77.0 image \
      --scanners vuln,secret --pkg-types os,library --list-all-pkgs --quiet --format json --input /image.tar >".release/$component.json"
    if [[ $mode == --ci-build ]]; then
      mv .release/check.tar ".release/$component.tar"
    fi
  done
fi
if [[ $mode == --ci-build ]]; then
  clean
  python3 infrastructure/promotion.py "$revision" "$web" "$backend"
  exit 0
fi
if [[ $mode == --ci-test ]]; then
  python3 infrastructure/promotion.py check "$revision" "$web" "$backend"
fi
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test --maxWorkers=2
if [[ $mode == --ci-test ]]; then
  pnpm build
  bash infrastructure/ci-browser.sh
  python3 infrastructure/ci_checks.py docs
  python3 tests/ci_test.py
fi
qdrant=$(docker run --rm -d -p 127.0.0.1::6333 --tmpfs /qdrant/storage \
  -e QDRANT__TELEMETRY_DISABLED=true qdrant/qdrant:v1.20.2)
export QDRANT_SYNC_TEST_URL="http://$(docker port "$qdrant" 6333/tcp)"
curl -fsS --retry 20 --retry-delay 1 --retry-all-errors --max-time 3 "$QDRANT_SYNC_TEST_URL/healthz"
pnpm test:server
python3 tests/release_test.py
python3 tests/candidate_test.py
python3 tests/android_signing_test.py
for workflow in .github/workflows/*.yml; do
  docker run --rm -i rhysd/actionlint:1.7.12 - < "$workflow"
done
docker compose --env-file /dev/null -f docker-compose.yml config -q
QDRANT_API_KEY=synthetic-config docker compose --env-file /dev/null -f docker-compose.yml -f infrastructure/qdrant.yml config -q
# Run the exact same image IDs first with STAGE settings and a disposable volume.
stage_api=$(docker run --rm -d --platform linux/amd64 -p 127.0.0.1::8080 -e APP_ENV=STAGE "$backend")
stage_web=$(docker run --rm -d --platform linux/amd64 --network "container:$stage_api" -e APP_ENV=STAGE "$web")
url=$(docker port "$stage_api" 8080/tcp)
curl -fsS --retry 60 --retry-delay 1 --retry-all-errors --max-time 3 "http://$url/api/health" >/dev/null
python3 infrastructure/release.py health "${url##*:}" STAGE
docker stop "$stage_web" "$stage_api" >/dev/null
stage_web= stage_api=
# Use real local manifest digests, never a fabricated registry reference.
export WEB_REPOSITORY=gp-web BACKEND_REPOSITORY=gp-backend
wd=$(docker image inspect --format '{{index .RepoDigests 0}}' "$WEB_IMAGE")
bd=$(docker image inspect --format '{{index .RepoDigests 0}}' "$BACKEND_IMAGE")
export WEB_SHA256="${wd##*@sha256:}" BACKEND_SHA256="${bd##*@sha256:}"
"${compose[@]}" config -q
started=yes
up() {
  "${compose[@]}" up -d --no-build --pull never --force-recreate --wait --wait-timeout 150
  port=$("${compose[@]}" port backend 8080)
  python3 infrastructure/release.py health "${port##*:}" PROD
  for service in frontend backend; do
    expected=$backend
    if [[ $service == frontend ]]; then expected=$web; fi
    [[ $(docker inspect --format '{{.Image}} {{.HostConfig.RestartPolicy.Name}}' "$("${compose[@]}" ps -q "$service")") == "$expected unless-stopped" ]]
  done
}
up
"${compose[@]}" exec -T backend sh -c 'test -s /app/data/sessions.sqlite && echo persisted >/app/data/smoke'
up
"${compose[@]}" exec -T backend sh -c 'test -s /app/data/sessions.sqlite && grep -qx persisted /app/data/smoke'
"${compose[@]}" down -v
started=no
trap - EXIT
cleanup
clean
if [[ $mode == --ci-test ]]; then
  python3 infrastructure/promotion.py check "$revision" "$web" "$backend"
  exit 0
fi
source mobile/env.sh
pnpm verify:mobile
clean
python3 infrastructure/scan.py "$revision" "$web" "$backend"
