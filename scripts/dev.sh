#!/usr/bin/env bash
# Development environment.
#
#   scripts/dev.sh          PocketBase + Vite dev server (foreground)
#   scripts/dev.sh pb       start/ensure PocketBase only
#   scripts/dev.sh stop     stop PocketBase
#   scripts/dev.sh logs     follow PocketBase logs
#
# PocketBase runs the image named in $APP/docker-compose.yml exactly as a host
# would (pull it, or build locally: docker build -t pocketbase-base:latest .).
# ../dev-app is created from dev-app.example/ (see README). Hook and migration
# changes need a rebuild, then scripts/dev.sh pb.
#
# ONE env file: $APP/data/app.env (from repo/data.env.example). It feeds the
# container (compose `env_file`) and nothing else — ports and the image tag are
# literal in docker-compose.yml, because Compose cannot interpolate ${...} from
# an env_file. This script reads the published port back from Compose.
#
# Email is real (no mail catcher): configure a relay in /_/ (or SMTP_* in app.env).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$REPO/.." && pwd)"
APP="$ROOT/dev-app"
ENV_FILE="$APP/data/app.env"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE — cp repo/data.env.example dev-app/data/app.env and edit it (see README)" >&2; exit 1; }
DC=(docker compose --project-directory "$APP" -f "$APP/docker-compose.yml")
HOST_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
# Image and published port come from the compose file (single source of truth).
COMPOSE_FILE="$APP/docker-compose.yml"
IMAGE="$(sed -n 's/^ *image: *//p' "$COMPOSE_FILE" | head -1)"   # first service's image
PB_PUBLISHED="$(sed -n 's/^ *- *"\([0-9.]*:\)*\([0-9]\+\):[0-9]\+" *$/\2/p' "$COMPOSE_FILE" | head -1)"
# Published host port from `ports:` (health check probes loopback regardless of bind host).
PB_PORT="${PB_PUBLISHED:-8095}"

start_pb() {
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    echo "No image $IMAGE — pull it (cd $APP && docker compose pull) or build it (docker build -t $IMAGE .)" >&2
    exit 1
  fi
  [ -f "$APP/docker-compose.yml" ] || { echo "No $APP — copy dev-app.example/ there first (see README)" >&2; exit 1; }
  # --remove-orphans: a service deleted from the compose file (e.g. the old
  # mailpit) otherwise lingers as an orphan and keeps its published port.
  "${DC[@]}" up -d --remove-orphans
  printf 'Waiting for PocketBase'
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:${PB_PORT}/api/health" >/dev/null 2>&1; then echo " up."; return; fi
    printf '.'; sleep 1
  done
  echo " not healthy — check: scripts/dev.sh logs"; exit 1
}

urls() {
  cat <<EOF

  Vite dev (HMR):    http://${HOST_IP:-localhost}:5173/
  PocketBase app:    http://${HOST_IP:-localhost}:${PB_PORT}/      (frontend from the image)
  PocketBase admin:  http://${HOST_IP:-localhost}:${PB_PORT}/_/
  Email:             a REAL relay (SMTP_* in data/app.env) — nothing is captured locally

EOF
}

case "${1:-all}" in
  stop) "${DC[@]}" down --remove-orphans ;;
  logs) "${DC[@]}" logs -f pocketbase ;;
  pb)   start_pb; urls ;;
  all)
    start_pb; urls
    if curl -fsS -o /dev/null http://127.0.0.1:5173/ 2>/dev/null; then
      echo "Vite is already running on :5173 — nothing more to start."
      exit 0
    fi
    cd "$REPO/frontend"
    [ -d node_modules ] || npm ci
    exec npm run dev
    ;;
  *) echo "usage: $0 [all|pb|stop|logs]"; exit 1 ;;
esac
