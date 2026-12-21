# Implementation status — development build

The agreed [V1 specification](../stasharoo_spec.md) is the target. This repository has source implementations across the major V1 feature areas, but it is **not yet an accepted V1 release**.

## Source present

- PBB snapshot pinned in `PBB_BASE`; native PocketBase 0.43.1 packaging, Esky manifest and standalone Docker/Compose.
- Native tables/buckets, scoped/global/admin key model, permissions, resource provisioning, grants, transfer and recycling.
- CRUD, bulk, upsert, optimistic revisions, structured queries and aggregation.
- Column add/edit/delete/reorder, preview-confirmed supported conversions.
- Audit/change feed, structured rollback, retention and purge.
- Private files/attachments, virtual folders, file metadata/checksum, public publication and bearer share links.
- CSV/JSON/XLSX import/export, inspection, portable ZIP packages and cloning; vendored fflate 0.8.4 with license and disabled asynchronous worker adapter.
- Global settings, observed storage accounting, conservative admission checks, activity.
- Inbound webhooks: append-only JSON capture into ordinary tables (`pb_hooks/app_sr_inbound.js`, spec §11.3). Limits: no outbound delivery or transforms; mappings are top-level path→column copies; the idempotency record is the row itself, so deleting a row frees its key; payload is compared as parsed JSON; rows go through the normal history/quotas.
- Outbound webhooks and poll feeds: committed row-added/row-updated events from tables with an enabled destination, written in the row's transaction and delivered by a cron-driven persistent queue over curl (`pb_hooks/app_sr_outbound.js`, spec §11.4). Poll feeds (`pb_hooks/app_sr_outbound_feed.js`) read the same retained items with HMAC checkpoints, bounded long-polls (2 per receiver, 6 per server, each holds a PocketBase JS VM) and 24 h / 5000-event retention. Limits: minute-granular webhook worker start, in-order per destination with head-of-line retry, 500-event queue then drop-and-count, no signing, no deletes.
- Optional S3-compatible API over existing buckets (streaming uploads/downloads/multipart, root endpoint option for restic, SigV4 payload/chunk/checksum verification, ListParts/UploadPartCopy).
- UI controls for these APIs, generated OpenAPI and agent guide.
- Public, sign-in-free, JavaScript-free docs surface: a documentation hub at `/docs` with the full API route table and agent links, plus `/SKILL.md`, `/openapi.json`, `/api/v1/openapi.json`, `/api/index.json`, `/llms.txt` and `/robots.txt` (`pb_hooks/app_stasharoo_docs.pb.js`, `pb_hooks/app_sr_pages.js`). `/` is the React app: without a session it is the sign-in screen, whose note (`frontend/src/app/pages/SignInNote.tsx`) carries the same small agent links so an agent that lands there is sent on to the docs. The interactive API console is `/api-docs` inside the signed-in app.

## Verification

All 27 application JavaScript hooks and migrations passed ECMAScript syntax compilation in the editing environment. Isolated SHA-256, CRC32, strict schema conversion, XML entity parsing, DTD rejection and Excel-date checks passed against repository source. The full Node test and stock PocketBase integration suites are added but have not been executed here. Neither frontend TypeScript/Vite build, standalone Docker build, Esky release activation nor runtime acceptance has been verified.

The environment has no Docker daemon, no PocketBase binary and no network/DNS for cloning or fetching build dependencies. No new CI run was requested or started by this implementation.

## Remaining release blockers and known limitations

- Run full target-runtime tests. Verify native field constructors/migrations, dynamic schema transactions, auth token parsing and rule bypass isolation, native file upload/download lifecycle, Esky wake/cron and file cleanup under failed transactions.
- File-backed ZIP import/clone uses native PocketBase filesystem side effects in DB transactions. Reconciliation and fault injection for rollback/orphans must be completed before production use.
- Schema conversion rejects file-column type changes and populated attachment-column removal; validate non-destructive conversion and adding constrained/generated fields to existing datasets. Full date-range constraints and safe backfill remain gaps.
- UI now includes typed spreadsheet editing, range selection/clipboard, keyboard navigation, view column resizing/reordering, row history, folder navigation, drag/drop multi-file upload, file preview/edit/share, schema/key/permission forms, guided imports, activity and storage settings. Frontend typecheck/build and browser UAT remain unrun. Backend limitations remain: required attachments on initial row creation, recursive folder deletion, atomic file batches, clearing existing schema bounds/defaults, account-management parity and richer grant discovery. Multi-file uploads/deletes are explicitly sequential and report partial completion; no claim of atomicity. JSON values and interactive API requests intentionally use JSON editors.
- XLSX parser is a bounded ordinary-cell reader, not a full Excel implementation. No macro/external workbook execution. Formula caches only. Archive limits are 8 MiB compressed, 16 MiB expanded; interoperability and malicious archive tests must pass.
- Structured query scan cap is 10,000 records; production-scale indexed querying and snapshot semantics require review. Quotas are conservative/estimated, not byte-perfect.
- History pruning currently disables rollback for a pruned resource rather than risk restoring incomplete history. Exact audit delta storage, global admin-key user management parity, key read-use tracking, complete OpenAPI schemas, global anonymous abuse controls, richer error envelopes and full acceptance-criteria mapping still require completion or verification.
- Public file cache headers, range/ETag semantics, MIME detection and active-content protection need real PocketBase/proxy tests. Configure proxy log redaction for share URLs. No malware scanning.
- Do not expose this build to real data or anonymous internet users until these blockers are resolved. No hospital/clinical production data.

## Build and test

```sh
bash scripts/package.sh
node --test tests/app.stasharoo.test.mjs
PB_BIN=/absolute/path/to/pocketbase RELEASE_DIR="$PWD/release" node --test tests/app.stasharoo-runtime.test.mjs
bash scripts/build-esky.sh 0.0.1-dev
docker compose build
```

## UI follow-up

The UI follow-up preserves the PocketBase Base shell and introduces no new runtime dependencies. Verify all new forms in browser UAT, especially revision conflicts, paste validation, keyboard focus, drag/drop, folder navigation and file sharing, import sheet/mapping selection, narrow screens, admin privilege boundaries and schema previews. No CI or deployment was run for this follow-up.
- Bucket file creates/replacements over REST now hash the multipart reader before opening the write transaction and reuse the uploaded file. REST and S3 share a 256 MiB default bucket file/object limit (legacy `max_upload_bytes`/`s3_max_object_bytes` and `file_config.max_size` only tighten it). Table attachments, archive imports and the REST multipart format are unchanged.
