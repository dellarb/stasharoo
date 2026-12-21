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

## S3-compatible API

An optional, path-style S3 API exposes existing buckets (bucket = bucket slug, object key = file path). It is
off by default and uses no extra services; files written over S3, REST or the UI are the same rows.

1. Enable: as an admin, `PATCH /api/v1/admin/settings {"s3_enabled":1}`. `s3_max_object_bytes` (default 20 MiB,
   max 128 MiB) caps one object; objects are buffered in memory, not streamed, on upload.
2. Credentials: on an API key use **Enable S3** in the UI (or `POST /api/v1/keys/{id}/s3`; `DELETE` revokes). The
   access key ID is the key ID. Rotate shows a new secret once. Permissions are the key's existing global and
   per-bucket grants (read/create/update/delete); disabling, expiring or revoking the key stops S3 access too.
3. Endpoint: `https://HOST/s3`, path-style, any region (e.g. `us-east-1`), SigV4 only. Use TLS: request-body
   hashes are verified only for bodies up to 32 KiB, and aws-chunked chunk signatures/trailers are not verified.

```bash
export AWS_ACCESS_KEY_ID=<key id> AWS_SECRET_ACCESS_KEY=<s3 secret>
aws --endpoint-url https://HOST/s3 s3 cp file.bin s3://my-bucket/dir/file.bin
aws --endpoint-url https://HOST/s3 s3 presign s3://my-bucket/dir/file.bin   # needs s3.signature_version=s3v4
rclone: type=s3 provider=Other endpoint=https://HOST/s3 access_key_id=... secret_access_key=...
```

Supported: ListBuckets, HeadBucket, GetBucketLocation, ListObjects v1/v2 (prefix, delimiter, pagination,
`encoding-type=url`), Get/Head (ranges, conditional) / Put / Delete / Copy object, DeleteObjects, multipart upload
(initiate, part, complete, abort, list uploads), content type, Cache-Control/Content-*/`x-amz-meta-*`, presigned
GET/PUT. Keys use Stasharoo path rules (max 24 segments, no `%`, `\`, control characters, `.`/`..` or empty
segments); parent folders are created implicitly and empty folders are not listed. ETags are opaque (not MD5).
Not supported: creating/deleting buckets (do it in Stasharoo), versioning, ACLs, tagging, policies, ListParts,
anonymous access, virtual-hosted style. Clients that cannot take a path prefix in the endpoint (restic reads the
first path segment as the bucket, so `https://HOST/s3` is seen as bucket `s3`) cannot be pointed at `/s3` directly;
a reverse proxy that rewrites the path must also re-sign the request (the path is part of the SigV4 signature).
Every S3 write is audited like REST (`via: "s3"` in the event delta, actor `key:<id>`).

## Tests

```sh
bash scripts/package.sh
node --test tests/app.stasharoo.test.mjs tests/app.stasharoo-s3.test.mjs
PB_BIN=/path/to/pocketbase RELEASE_DIR="$PWD/release" node --test tests/app.stasharoo-runtime.test.mjs tests/app.stasharoo-s3.test.mjs
```

The S3 tests run their unit part everywhere and the PocketBase runtime part only with `PB_BIN`; the boto3 section also runs when `S3_PYTHON` (or `python3`) can import boto3.

The inherited core tests are present but may assume the example app; review and run against the Stasharoo configuration. No automatic CI workflow is enabled in this initial import.

## License

MIT, based on [PocketBase Base](https://github.com/dellarb/pocketbase-base). The source snapshot is pinned in PBB_BASE.
