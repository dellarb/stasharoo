#!/usr/bin/env bash
# CORE FILE (pocketbase-base). Put the pinned stock PocketBase binary (see
# pocketbase.version) at .cache/pocketbase-<version>/pocketbase and print its path.
# Docker is used only to unpack the pinned, digest-checked image once; running the
# binary afterwards needs no Docker. If you already have the binary, skip this and
# pass its path as PB_BIN.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
. "$REPO/pocketbase.version"
DEST="$REPO/.cache/pocketbase-$PB_VERSION"

if [ ! -x "$DEST/pocketbase" ]; then
  mkdir -p "$DEST"
  ref="$PB_IMAGE@$PB_IMAGE_DIGEST"
  docker pull -q "$ref" >/dev/null
  cid="$(docker create "$ref")"
  trap 'docker rm "$cid" >/dev/null' EXIT
  docker cp "$cid:/usr/local/bin/pocketbase" "$DEST/pocketbase"
fi
got="$("$DEST/pocketbase" --version | awk '{print $NF}')"
[ "$got" = "$PB_VERSION" ] || { echo "pinned $PB_VERSION but binary is $got" >&2; exit 1; }
echo "$DEST/pocketbase"
