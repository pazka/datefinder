#!/usr/bin/env bash
# Visual regression of a built image (hosh-management AGENTS.md section 3, use cases in TESTING.md).
#   visual/run.sh [IMAGE] [--update]      (default datefinder:local)
# Starts the image hardened as on the box (uid 10001 from the image, read-only rootfs, no caps,
# no-new-privileges) with a fresh data volume. Every use case seeds its own poll through the API and
# runs in a fresh browser profile; the address quota and rate limits are raised for the harness only
# (every case comes from the same address). Then visual/shoot.mjs shoots every use case at
# 1400 / 1024 / 390 and compares with visual/baseline/.
# Needs: docker, node >= 22, a Chrome ($CHROME, default google-chrome). No package is installed.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="${1:-datefinder:local}"
shift || true
PORT="${VISUAL_PORT:-18320}"
NAME="datefinder-visual-$$"
VOL="datefinder-visual-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$NAME" --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges:true --pids-limit 128 --memory 256m \
  -v "$VOL:/data" -e APP_POLLS_PER_IP=100000 -e APP_WRITES_PER_MIN=100000 -e APP_READS_PER_MIN=100000 \
  -e APP_SSE_PER_IP=1000 -e APP_TRUSTED_PROXIES=0.0.0.0/0 \
  -p "127.0.0.1:$PORT:8000" "$IMAGE" >/dev/null
for _ in $(seq 1 40); do
  curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break; sleep 0.5
done
curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null || { docker logs "$NAME"; exit 1; }

status=0
# localhost: a secure context, as on https://datefinder.hosh.it
node visual/shoot.mjs "http://localhost:$PORT" "$@" || status=$?
if [ "$status" != 0 ]; then docker logs "$NAME" 2>&1 | tail -n 20; fi
exit "$status"
