#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version="${1:-0.0.1-dev}"
[[ "$version" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ && "$version" != *..* ]] || { echo "Invalid version" >&2; exit 2; }
out="$PWD/release"
bash scripts/package.sh "$out"
node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync("manifest.json"));m.version=process.argv[1];fs.writeFileSync(process.argv[2]+"/manifest.json",JSON.stringify(m,null,2)+"\n")' "$version" "$out"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='UTC 2000-01-01' -czf "stasharoo-$version.tar.gz" -C "$out" manifest.json pb_hooks pb_migrations pb_public
sha256sum "stasharoo-$version.tar.gz"
