# Stasharoo

API-first tables and file buckets for humans and agents. Built on PocketBase Base and deployable standalone (Docker or a stock PocketBase binary) or to Esky (a host that runs PocketBase apps from a release archive), without additional runtime services.

**Beta. Not yet accepted for production.** The complete target is [stasharoo_spec.md](stasharoo_spec.md). See [implementation status](docs/implementation-status.md) for what has and has not been tested, and [the architecture audit](audit-architecture.md). Keep real personnel or confidential data out until you have accepted those gaps.

## Standalone

```sh
mkdir -p data
cp data.env.example data/app.env
# Edit data/app.env: APP_NAME=Stasharoo, PB_PUBLIC_URL, PB_ENCRYPTION_KEY,
# BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (strong unique secret).
docker compose up --build -d
```

The Compose service is `pocketbase`, matching the commands in [production docs](docs/production.md). If you started an earlier copy (service `stasharoo`), run `docker compose up --build -d --remove-orphans` once.

The example publishes to 127.0.0.1:8095. Put an HTTPS reverse proxy in front of it for remote access; configure the public origin and restrict native /_/ access. The only persistent mount is ./data. For bare PocketBase see [PBB documentation](docs/pocketbase-base.md).

## Backup and restore

Everything is in `./data`, including `app.env`. Stop, copy, start; `set -e` makes a failed copy stop the script instead of looking like success:

```sh
(set -e
 docker compose stop pocketbase
 tar czf "backup-$(date +%Y%m%d-%H%M%S).tgz" data
 docker compose start pocketbase)
```

If it fails, the service is still stopped: fix the cause, then `docker compose start pocketbase`. Restore by moving `data` aside, extracting the archive and running `docker compose up -d`. More options are in [production docs](docs/production.md).

**Online backup.** `/_/` → Settings → Backups creates and downloads a zip of `pb_data` (not `app.env`). From a script, `GET /api/backups/{key}` answers 403 to a normal superuser auth token: first `POST /api/files/token` with that token, then download with `?token=<file token>`.

**Disk headroom.** A REST upload or replacement needs free space of at least twice the file size (a temporary multipart copy plus the stored file). When the disk is full it fails with 422 "Operation failed validation or persistence" and a replaced file keeps its old content.

**Secrets.** S3 secrets and outbound webhook tokens are encrypted with `PB_ENCRYPTION_KEY` (when it is 32 characters; without it they are stored as plain text). Rows and files are not encrypted. A backup that contains `app.env` also contains the key, so store backups encrypted and access-controlled. Changing the key makes the stored S3 secrets and webhook tokens unusable: rotate them in the UI afterwards.

## How data behaves

- **Numbers have no empty state.** A blank number is stored as 0, and a "required" number accepts 0. Use a text column if "unknown" must differ from zero.
- **Booleans** likewise: blank imports as false. Imports warn about both.
- **Dates** are `YYYY-MM-DD`; optional dates may be blank and are excluded from `lt`/`le` filters. Datetimes are ISO 8601.
- **Times in the UI** use the zone baked in at build time (`VITE_TIMEZONE`, default `Australia/Perth`; the Docker build argument of the same name).
- **Do not edit data in `/_/`.** The PocketBase dashboard bypasses history, revisions, permissions and webhooks.

| Limit | Value |
|---|---|
| Rows per import or portable package | 5,000 |
| Existing table size for a replace import | 5,000 rows |
| Rows per bulk or upsert request | 500 |
| Rows per export | 50,000 (32 MB) |
| Matching rows per aggregation | 10,000 |
| Table attachment | 20 MiB |
| Bucket file (REST and S3) | 256 MiB by default, set on the Storage page (up to 1 GiB) |

## Esky

```sh
bash scripts/build-esky.sh 0.0.1-dev
```

This produces a versioned tar.gz with manifest.json and the standard PocketBase directories at the archive root. Esky must be pinned to PocketBase 0.43.1. Set PB_PUBLIC_URL, PB_ENCRYPTION_KEY, APP_ENV and initial BOOTSTRAP_ADMIN_* securely in Esky variables/secrets, then stage and activate the archive in a test app. No native sidecar or shell access at runtime. Remove bootstrap secrets after successful initial setup. Activation on a real Esky host has not been tested. See [production docs](docs/production.md).

## S3-compatible API (experimental)

An optional, path-style S3 API exposes existing buckets (bucket = bucket slug, object key = file path). It is
off by default and uses no extra services; files written over S3, REST or the UI are the same rows.

1. Enable: as an admin, `PATCH /api/v1/admin/settings {"s3_enabled":1}` (also available on the Storage page).
   One maximum bucket file/object size applies to REST and S3: 256 MiB by default, 1 byte through 1 GiB
   (`max_file_bytes`). A bucket's `file_config.max_size` can lower it. Limits are reported in bytes in the
   413/EntityTooLarge message.

   REST hashes the multipart reader with `sha256sum` and saves the original file. Ordinary S3 PUTs use
   `cat` to stream to staging before verification. Install these tools for native throughput. Signed
   aws-chunked requests keep their existing verification path. Use disk-backed temporary storage for
   large uploads. Go uses `TMPDIR` for multipart files, and a RAM-backed mount counts against memory
   limits. Allow room for temporary data and final blobs for each concurrent request.
2. Root endpoint: set `{"s3_root_endpoint":1}` to also accept S3 requests at the site root
   (`/{bucket}/{key...}`), which restic requires because it treats the first path segment as the bucket. Only
   SigV4-authenticated requests are routed there; UI, REST, public docs and `/s3` keep working. Leave it off if
   you use both bucket and top-level paths on a reverse proxy.
3. Credentials: on an API key use **Enable S3** in the UI (or `POST /api/v1/keys/{id}/s3`; `DELETE` revokes). The
   access key ID is the key ID. Rotate shows a new secret once. Permissions are the key's existing global and
   per-bucket grants (read/create/update/delete); disabling, expiring or revoking the key stops S3 access too.
4. Endpoint: `https://HOST/s3`, or `https://HOST` with `s3_root_endpoint=1`, path-style, any region (e.g.
   `us-east-1`), SigV4 only. Use TLS in production.

```bash
export AWS_ACCESS_KEY_ID=<key id> AWS_SECRET_ACCESS_KEY=<s3 secret>
aws --endpoint-url https://HOST/s3 s3 cp file.bin s3://my-bucket/dir/file.bin
aws --endpoint-url https://HOST/s3 s3 presign s3://my-bucket/dir/file.bin   # needs s3.signature_version=s3v4
rclone: type=s3 provider=Other endpoint=https://HOST/s3 access_key_id=... secret_access_key=...
restic (root endpoint): RESTIC_REPOSITORY=s3:https://HOST/my-bucket AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
```

Supported: ListBuckets, HeadBucket, GetBucketLocation, ListObjects v1/v2 (prefix, delimiter, pagination,
`encoding-type=url`), Get/Head (ranges, conditional) / Put / Delete / Copy object, DeleteObjects, multipart upload
(initiate, part, UploadPartCopy, ListParts, ListUploads, complete, abort), content type,
Cache-Control/Content-*/`x-amz-meta-*`, presigned GET/PUT. Keys use Stasharoo path rules (max 24 segments, no `%`,
`\`, control characters, `.`/`..` or empty segments); parent folders are created implicitly and empty folders are
not listed. ETags are opaque (not MD5). Not supported: creating/deleting buckets (do it in Stasharoo), versioning,
ACLs, tagging, policies, anonymous access, virtual-hosted style. Integrity modes not implemented are rejected
explicitly (for example `STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER` and checksum algorithms outside CRC32,
CRC32C, SHA-1, SHA-256).
Every S3 write is audited like REST (`via: "s3"` in the event delta, actor `key:<id>`). The verified body hash is
kept on the file row as `sha256` when the request carries one (a hex `x-amz-content-sha256`, an SDK SHA-256
checksum on a non-chunked upload, SHA-256 part checksums on a multipart upload, or a whole-object copy of a row
that has one); S3-chunked bodies without those headers leave it empty, as before.

### Streaming, integrity and stock-runtime limits

Single object PUTs, multipart parts, multipart assembly and copies stream through bounded-memory staging files
under `pb_data/s3tmp-*` (removed on completion, abort or failed/interrupted upload); downloads use PocketBase's
filesystem streaming (`Range`/conditional requests included). The server verifies the full-body
`x-amz-content-sha256` hash, per-chunk signatures for `STREAMING-AWS4-HMAC-SHA256-PAYLOAD`, header/trailer
checksums (`x-amz-checksum-crc32`, `crc32c`, `sha1`, `sha256`), `Content-MD5`, and part checksums in
CompleteMultipartUpload. Mismatches fail before any row or object is committed.

Stock PocketBase imposes two relevant limits. Its router wraps every request body in a re-readable buffer
(up to 16 MiB in memory, then a temporary file), so a large request is already copied once before hooks see it.
Its JSVM has no native incremental SHA-256/CRC API; to keep large objects practical, full-file and signed-chunk
hashes use the OS's standard `sha256sum`/`sha1sum`/`md5sum`/BusyBox `crc32` or GNU `cksum -a crc32b` when
available, falling back to a bounded pure-JS implementation (correct but much slower for very large objects).
The Docker image (Alpine BusyBox) has these utilities. Signed-trailer chunking is rejected rather than bypassed.

Local loopback measurements with the stock PocketBase 0.43.1 binary (4 vCPU host, 1 GiB object, independent
SigV4 client): idle RSS 52 MiB; 64 MiB signed PUT 95 MiB/s and GET 577 MiB/s; four concurrent 32 MiB signed
PUTs peaked at 236 MiB RSS with table list API p50 6 ms / p95 14 ms; 1 GiB signed PUT took 26 s (39 MiB/s),
GET 0.71 s (1.4 GiB/s) at ~100 MiB RSS. Measured on one host, not a guarantee.

Compatibility tested with real AWS CLI 1.46, Rclone 1.76 (forced multipart 5 MiB and a 150 MiB multipart
object), Restic 0.19 (init/backup/check/restore through the root endpoint), boto3 1.45 `when_supported`
checksums and the independent SigV4 test client, including tampered payload/chunk/trailer/checksum failures,
permission isolation, interrupted-upload cleanup and table API responsiveness during transfers.

## Tests

```sh
bash scripts/package.sh
bash scripts/fetch-pocketbase.sh
export PB_BIN="$PWD/.cache/pocketbase-0.43.1/pocketbase" RELEASE_DIR="$PWD/release"
for f in tests/app.*.test.mjs; do node --test "$f"; done
```

Run the files one at a time: several start servers and are timing sensitive. Without `PB_BIN` the runtime parts are skipped. The boto3 S3 section also needs `S3_PYTHON` (or `python3`) with boto3. The upgrade test needs full git history. [CI](.github/workflows/ci.yml) runs the same commands. The inherited `tests/core.*` suites cover the base; see [implementation status](docs/implementation-status.md).

## License

MIT, based on [PocketBase Base](https://github.com/dellarb/pocketbase-base). The source snapshot is pinned in PBB_BASE.
