# Stasharoo

API-first tables and file buckets for humans and agents. Built on PocketBase Base and deployable to Esky or standalone, without additional runtime services.

**Development / not production ready.** The complete target is [stasharoo_spec.md](stasharoo_spec.md). See [implementation status](docs/implementation-status.md) for the actual feature and test status. Do not use real personnel or confidential data until the runtime and isolation tests pass.

## Standalone

```sh
mkdir -p data
cp data.env.example data/app.env
# Edit data/app.env: APP_NAME=Stasharoo, PB_PUBLIC_URL, PB_ENCRYPTION_KEY,
# BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (strong unique secret).
docker compose up --build -d
```

The example publishes to 127.0.0.1:8095. Put an HTTPS reverse proxy in front of it for remote access; configure the public origin and restrict native /_/ access. The only persistent mount is ./data. For bare PocketBase see [PBB documentation](docs/pocketbase-base.md).

## Esky

```sh
bash scripts/build-esky.sh 0.0.1-dev
```

This produces a versioned tar.gz with manifest.json and the standard PocketBase directories at the archive root. Esky must be pinned to PocketBase 0.43.1. Set PB_PUBLIC_URL, PB_ENCRYPTION_KEY, APP_ENV and initial BOOTSTRAP_ADMIN_* securely in Esky variables/secrets, then stage and activate the archive in a test app. No native sidecar or shell access at runtime. Remove bootstrap secrets after successful initial setup. See [production docs](docs/production.md).

## Tests

```sh
bash scripts/package.sh
node --test tests/app.stasharoo.test.mjs
PB_BIN=/path/to/pocketbase RELEASE_DIR="$PWD/release" node --test tests/app.stasharoo-runtime.test.mjs
```

The inherited core tests are present but may assume the example app; review and run against the Stasharoo configuration. No automatic CI workflow is enabled in this initial import.

## License

MIT, based on [PocketBase Base](https://github.com/dellarb/pocketbase-base). The source snapshot is pinned in PBB_BASE.
