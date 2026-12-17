#!/bin/sh
# CORE FILE (pocketbase-base). Container entrypoint: prepare the data directory,
# then serve PocketBase. Config validation and settings are applied by
# pb_hooks/core_boot.pb.js on serve; a bad env makes the container exit.
#
# /pb_data is the only writable path and is expected to be a host bind mount.
# If the bind mount is missing or owned by another uid, fix ownership once and
# drop to PUID:PGID so files on the host stay owned by the login user.
set -eu

DIR="${PB_DIR:-/pb_data}"
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
PORT="${PB_PORT:-8090}"

SERVE="serve --http=0.0.0.0:${PORT} --dir=${DIR} --publicDir=/pb_public --hooksDir=/pb_hooks --migrationsDir=/pb_migrations --encryptionEnv=PB_ENCRYPTION_KEY"

# Seed/refresh the superuser from the environment, every boot.
#
# PocketBase itself has no env-var superuser bootstrap — only the `superuser`
# CLI subcommand and the /_/ first-run prompt create one. Without this, the
# DEV_SUPERUSER_* values in data/app.env are inert and silently drift from the
# password actually stored in data.db (that drift is what made `/_/` reject a
# password that looked correct in the file).
#
# `upsert` matches on email: creates the superuser if absent, resets the
# password if present. So data/app.env is authoritative — a password changed in
# the dashboard is reverted on the next restart, by design.
#
# Opt-in via DEV_SUPERUSER_SYNC=1, and refused with APP_ENV=production below.
seed_superuser() {
  [ "${DEV_SUPERUSER_SYNC:-0}" = "1" ] || return 0
  [ -n "${DEV_SUPERUSER_EMAIL:-}" ] || return 0
  [ -n "${DEV_SUPERUSER_PASSWORD:-}" ] || return 0
  [ -d "$DIR" ] || mkdir -p "$DIR"
  echo "seeding superuser ${DEV_SUPERUSER_EMAIL}"
  /usr/local/bin/pocketbase superuser upsert "$DEV_SUPERUSER_EMAIL" "$DEV_SUPERUSER_PASSWORD" \
    --dir="$DIR" --encryptionEnv=PB_ENCRYPTION_KEY
}

# Never in production: the sync would reset the superuser password from the
# env file on every boot. Checked here because it runs before PocketBase's own
# config validation (core_config.js refuses it too).
if [ "${APP_ENV:-}" = "production" ] && [ "${DEV_SUPERUSER_SYNC:-0}" = "1" ]; then
  echo "pocketbase-base: refusing to start: DEV_SUPERUSER_SYNC=1 is not allowed with APP_ENV=production" >&2
  exit 1
fi

# Seed first (writes to $DIR), then exec the server — the DB must exist and be
# owned correctly before either runs, so do both in the same privilege path.
if [ "$(id -u)" = "0" ]; then
  [ -d "$DIR" ] || mkdir -p "$DIR"
  if [ "$(stat -c '%u:%g' "$DIR")" != "${PUID}:${PGID}" ]; then
    chown -R "${PUID}:${PGID}" "$DIR"
  fi
  exec su-exec "${PUID}:${PGID}" "$0" --as-user
fi

seed_superuser
exec /usr/local/bin/pocketbase $SERVE
