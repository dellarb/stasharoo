#!/usr/bin/env bash
# CORE FILE (pocketbase-base). Build a portable release: the three directories a
# stock, unmodified PocketBase binary needs, and nothing else (no pb_data).
#
#   scripts/package.sh [OUT_DIR]       default OUT_DIR=./release
#
# Produces OUT_DIR/{pb_hooks,pb_migrations,pb_public}/ and OUT_DIR.tar.gz (+ .sha256).
# VITE_TIMEZONE (optional) is baked into the frontend: the time zone for displayed dates.
# How to run the result: docs/pocketbase-base.md, "Run it anywhere on a stock PocketBase".
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(realpath -m "${1:-$REPO/release}")"

cd "$REPO/frontend"
[ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error
npm run build >/dev/null
./node_modules/.bin/tsc -p vendor/fflate/tsconfig.json

rm -rf "$OUT" "$OUT.tar.gz" "$OUT.tar.gz.sha256"
mkdir -p "$OUT"
cp -r "$REPO/pb_hooks" "$REPO/pb_migrations" "$OUT/"
mkdir -p "$OUT/pb_hooks/vendor/fflate"
cp "$REPO/frontend/vendor/fflate/.archive-build/"*.js "$OUT/pb_hooks/vendor/fflate/"
cp "$REPO/frontend/vendor/fflate/LICENSE" "$OUT/pb_hooks/vendor/fflate/"
cp -r "$REPO/frontend/dist" "$OUT/pb_public"

# Deterministic archive: same tree, same bytes.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='UTC 2000-01-01' \
  -czf "$OUT.tar.gz" -C "$OUT" pb_hooks pb_migrations pb_public
( cd "$(dirname "$OUT")" && sha256sum "$(basename "$OUT").tar.gz" > "$(basename "$OUT").tar.gz.sha256" )
echo "release: $OUT  ($OUT.tar.gz)"
