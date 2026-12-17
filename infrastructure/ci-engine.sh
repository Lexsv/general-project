#!/usr/bin/env bash
# Ephemeral GitHub-hosted runners only.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
if docker info --format '{{json .DriverStatus}}' | grep -qF io.containerd.snapshotter; then
  exit 0
fi
sudo python3 -I - <<'PY'
import json
from pathlib import Path

path = Path("/etc/docker/daemon.json")
path.parent.mkdir(exist_ok=True)
config = json.loads(path.read_text()) if path.exists() else {}
config.setdefault("features", {})["containerd-snapshotter"] = True
path.write_text(json.dumps(config))
PY
sudo systemctl restart docker
