# Implementation status: beta

The target is the [V1 specification](../stasharoo_spec.md). Nothing has been released or tagged. See the [architecture audit](../audit-architecture.md) for the reasoning behind the gaps below.

## Verified (23 December 2026, PocketBase 0.43.1)

| Check | Result |
|---|---|
| `tests/app.*.test.mjs` (unit and runtime) | See the table below |
| Upgrade of a populated instance from `d125677` | Pass (hardening test) |
| Docker image build, start, health check | Pass |
| Backup and restore with `compose.yaml` | Pass (one rehearsal, throwaway data) |
| Browser pass in Chromium: sign-in, grid edit, history, undo, access, import, activity, settings, buckets | Pass |

## Not verified

- boto3, AWS CLI, Rclone and Restic compatibility after the latest changes (the independent SigV4 test client passes).
- Esky staging and activation.
- A real reverse proxy (range requests, log redaction of share URLs, request buffering).
- Real mail delivery, and a live OpenID Connect provider.
- Load beyond about 10,000 rows, or many concurrent users.
- Orphaned-file cleanup after a failed transaction during package import or clone.

## Maturity

| Area | State |
|---|---|
| Tables, rows, permissions, keys, history, undo, import and export | Beta |
| Buckets, files, attachments, sharing | Beta |
| Inbound webhooks, outbound webhooks, `/changes` | Beta |
| S3-compatible API, outbound poll feeds | Experimental: no new features planned until the rest is accepted |

## Known limitations

- Limits and value semantics: see the [README](../README.md#how-data-behaves).
- No released image or version tags; build from source.
- Times are shown in one build-time zone.
- Account management through the API is incomplete.
- Some OpenAPI response schemas are still generic.
- No malware scanning.
- The XLSX reader handles ordinary cells only; formulas are read from their cache.
- History pruned by retention cannot be undone.
