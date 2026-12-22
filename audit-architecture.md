# Stasharoo: architecture, product and production readiness review

> **Update, 23 December 2026.** The findings below describe commit `d125677` and are kept as written. The table records what was done afterwards. Line numbers and quotes refer to the old code.

## Resolution status

| Finding | Status |
|---|---|
| 3.1 Full scans and 10,000-row cliff | Fixed: filtering and paging run in SQLite. Exports stop at 50,000 rows, aggregates at 10,000 matching rows |
| 3.2 Slow clients hold the write lock | Confirmed on the old code, then fixed |
| 3.3 Retention and rollback | Fixed: batches run until the backlog clears; recent changes stay undoable; created values stored once |
| 3.4 Unthrottled public paths | Fixed: rate rules added for public, share, S3, inbound and outbound paths |
| 3.5 Quota cost per row | Fixed: checked once per request |
| CSV inference, date round-trip, blank numbers | Fixed; blanks are still stored as 0, now warned and documented |
| Plain-text S3 secrets and webhook tokens | Fixed when `PB_ENCRYPTION_KEY` is 32 characters; existing values are migrated |
| Dense code and duplication | Formatted; duplicate query engine, hash and API client removed |
| Upstream boundary | `scripts/package.sh` restored; see the commit history for the upstream link |
| No CI | Workflow added; it has not yet run on GitHub |
| Upload limit settings, settings and rollback UI | Legacy caps removed; switches and MB/GB; per-change "Undo" |
| Import and package limits | Raised from 500 to 5,000 rows |
| History order, names, documentation | Fixed |
| Backup commands, compose health check | Fixed and rehearsed once with Docker |
| Webhook replay, key "last used", purge size | Fixed |
| Released image and version tags | **Open** |
| Browser time zone | **Open:** documented; the build-time zone is the base convention |
| Fuller OpenAPI response schemas | **Partly** done |

**Recommendation now: still Continue beta testing.** The blockers in section 8 are addressed and tested, but the fixes are new, CI has not run, and nobody has piloted the result. See [implementation status](docs/implementation-status.md) for what has not been verified. Next step: a real pilot with recoverable data and nightly backups.

---

- **Reviewed:** commit `d125677`, 22 December 2026, version `0.0.1-dev`, PocketBase 0.43.1
- **Recommendation: Continue beta testing.** Keep the architecture. Fix the seven blockers in section 8, then run a real pilot.

## How this was verified

I read nearly all of the app-owned backend, the main UI pages, app migrations, packaging, deployment and recovery docs, key parts of the spec, selected tests, and the git history.

**I did not run the application.** I submitted the project's runtime test once. The Plan-mode gate refused it ("command needs Build mode"), so no test, build, user journey, upgrade or restore was exercised. The README's test and benchmark claims are unconfirmed here.

Each finding carries a confidence label:

| Label | Meaning |
|---|---|
| **Certain** | Follows directly from the code quoted |
| **High** | Code is clear, but the result also depends on PocketBase, SQLite or browser behaviour I could not run |

Appendix A lists a runtime check for each **High** finding.

---

## 1. Overall assessment

The central decision is right: one PocketBase process, one data directory, a real collection per table, and one permission model for people and keys. It suits reference data maintained by staff and read by applications. A small team can operate it.

The main weakness is that **the core table path is less finished than the features around it**. The S3 layer verifies signed chunks and four checksum algorithms. Meanwhile:

- a table stops being listable at 10,001 rows;
- number detection for CSV imports is broken;
- date cells probably appear blank in the grid;
- undoing an edit means typing record and event IDs by hand.

Those gaps hit the first stated use case (a manager-to-cost-centre mapping kept by non-technical staff). The S3 work does not serve it.

The history explains this. All 46 commits fall between 17 and 22 December. S3, inbound webhooks, outbound webhooks and poll feeds arrived on 21 and 22 December, before the original V1 had been accepted.

### Key questions

| Question | Answer |
|---|---|
| Architecture appropriate? | Yes. |
| Unnecessarily complex anywhere? | Yes: S3 breadth, two event-delivery systems, duplicated query and hash code. |
| Assumptions that fail with adoption? | Yes: full scans per read, request bodies read inside write transactions, history that grows forever or loses rollback. |
| Boundaries clear? | Mostly. Authorisation and row writes are well centralised. The core/app ownership rule is already broken. |
| Maintainable by a small team? | Yes in size, doubtful in form (section 4). |
| Reinvents established solutions? | Partly. Some is forced by the PocketBase JavaScript runtime. The in-memory query engine is not. |
| Deceptively simple features? | "List rows", "history retention", "storage quota" and "import". |
| Install, upgrade, recover confidently? | Not yet. The documented backup commands do not match the shipped compose file. |
| Does UX build trust? | Confirmations and previews do. Blank dates, oldest-first history and raw IDs undermine it. |
| Predictable under failure? | Often, with good transactions and revisions. Exceptions are in section 3. |
| Could a stranger adopt it unaided? | A developer could start it. They would struggle to judge readiness, limits and recovery. |
| Claims supported? | Mixed (section 6). |
| Differentiated? | Narrowly, but genuinely (below). |

### Differentiation

Grist, NocoDB and Baserow are the usual self-hosted table products, and all are more mature as spreadsheets. Stasharoo should not compete there. Its distinct combination is:

- tables **and** files under one permission model;
- scoped keys that can provision resources;
- agent-readable documentation;
- one small process with no separate database.

I did only a light comparison and did not verify competitors' current features or licences. Plain PocketBase is the closest alternative. Stasharoo adds per-resource sharing, audit, rollback, safe schema changes and a UI for maintainers. **That makes history and safe editing the product, so they need to be its best parts.**

---

## 2. What it does particularly well

- **Default deny is structural.** Data and metadata collections are created with every native rule `null` (`app_sr_schema.js:42`, `1710000000_app_stasharoo.js:9`), and native file downloads are blocked (`app_stasharoo_files.pb.js:16`).
- **Authorisation is centralised** in `app_sr_auth.js`. Hidden resources return 404, and holders cannot grant permissions they lack.
- **Data and audit commit together.** `rows.mutate` writes the row, history event and outbound event in one transaction.
- **Conflicts are explicit** through `_revision`. Destructive schema changes, replace imports and rollbacks need a hash from a current preview.
- **Credentials are handled carefully.** API, share, inbound and feed secrets are stored as digests and compared in constant time. The S3 secret is the exception.
- **Outbound requests are defended.** HTTPS only, private addresses refused, resolved address pinned, redirects not followed (`app_sr_outbound.js`).
- **Files are served safely**: `nosniff`, a sandbox policy, and attachment disposition for unknown types.
- **Deployment inputs are pinned** by digest, and production mode refuses unsafe settings.
- **Few dependencies:** four frontend runtime packages plus one vendored library.
- **The project is honest** about being unfinished. The README says "not production ready".

---

## 3. Fundamental architectural concerns

None of these needs a rewrite.

### 3.1 Every table read is a full scan, with a cliff at 10,000 rows. Certain. Blocker.

`app_sr_query.js` `scan()` loads every row in blocks of 200, filters and sorts in JavaScript, then slices out the page. On row 10,001 it fails with `413 Scan limit exceeded`. Filters do not help, because rows are counted before the filter runs.

Consequences:

- Fetching one row by a unique code reads the whole table. Column indexes never help this endpoint.
- Nothing stops writes at the limit. Past it, the grid, API list, aggregates and CSV/JSON/XLSX exports all fail together.
- Column edits and deletes also fail above 10,000 rows (`app_sr_schema_edit.js` `plan`).
- The UI can no longer list rows to delete, so recovery needs known row IDs or the PocketBase dashboard.
- **An inbound webhook receiving one event a minute reaches this in seven days.**

The fix is partly written. `app_sr_rows.js` contains an unused `query()` that pushes filter, sort, limit and offset to PocketBase. I found no callers.

**Fix:** translate the validated filter tree into a parameterised PocketBase filter and page in SQLite. Keep the scan cap for aggregates only. Check text-matching and date semantics when switching.

### 3.2 Slow clients can hold the write lock. High. Blocker.

`app_sr_routes.js` `tx()` opens the transaction, authenticates, and only then calls `body(e)`, which reads and parses the request. SQLite allows one writer at a time.

An authenticated client sending a body slowly can therefore stall every other write. This needs no malice: a 20 MB attachment over a 1 Mbit/s link takes about 160 seconds. Attachments, package imports, table imports and ordinary JSON writes share the pattern. A buffering proxy hides it; the documented Caddy example configures no buffering.

The team already fixed this for bucket uploads (`fileRoute`: "Parse and hash before opening the transaction"). Inbound and S3 also read first.

**Fix:** authenticate, parse the body, open the transaction, then re-check permissions inside it. Most of the change is in one helper; the import route has its own transaction.

### 3.3 History retention forces a bad choice. Certain. Blocker for long-lived use.

- History is unlimited by default (`history_days: 0`). A created row is stored in the table and twice more in its event (`fields[].after` and `after`).
- If retention is enabled, the hourly job deletes at most 200 events: **4,800 a day**. A busier instance never catches up.
- The first pruned event **permanently disables all rollback for that resource** (`app_sr_recovery.js` `plan`), even for changes made a minute ago.

The operator must choose between unbounded growth and losing a headline feature.

**Fix:** allow rollback when every event it needs is newer than the pruning floor. Loop bounded batches until the backlog clears. Store created values once.

### 3.4 Anonymous reads are expensive and appear unthrottled. High. Blocker for public tables.

`/public/v1/tables/{ref}/rows` runs the same full scan without sign-in. The app adds rate rules only for mail and SSO endpoints (`core_boot.pb.js:134-140`) and otherwise relies on PocketBase's defaults, whose general rule covers `/api/`. The `/public/v1`, `/share`, `/s3`, `/inbound/v1` and `/outbound/v1` paths fall outside that prefix.

One published table near 10,000 rows gives anonymous visitors a cheap way to consume CPU. Publication is off by default, which limits exposure.

**Fix:** add explicit rate rules for those prefixes, and complete 3.1.

### 3.5 The storage quota makes writes scale with file count. Certain. Off by default.

With `storage_limit_bytes` set, `enforceGrowth` lists **every stored file** to compute usage, and `rows.mutate` calls it for each created or updated row. A 500-row batch on an instance with 20,000 files performs 500 full listings inside one write transaction.

**Fix:** calculate usage once per request, or cache it briefly. The UI already calls it "not a strict disk quota".

---

## 4. Hidden technical debt

### Data correctness

**CSV type detection is broken. Certain. Blocker.** The patterns in `app_sr_import.js:82-85` are double-escaped (`\\d` inside a regex literal), so they match a backslash followed by "d". Tested with grep, the integer pattern accepts `0` but rejects `1` and `42`. CSV number and date columns are therefore suggested as text. A user who accepts the suggestion gets text sorting and no numeric totals. No app test covers inference.

**Date columns do not round-trip. High. Blocker.**

- Writes accept only `YYYY-MM-DD` (`app_sr_rows.js` `validate`).
- Reads return PocketBase's stored form, such as `2024-01-01 00:00:00.000Z` (`val()` does no conversion).
- The grid puts that string in `<input type="date">`, which displays blank for values in that form.

Expected results: existing dates look empty in the editable grid, and duplicating a row, undoing a date change, or re-importing an export fails validation. I found no app runtime test that creates a date column.

**Fix:** normalise dates once, in `val()`.

**Blank numbers become zero. Certain in the grid, High for import and API. Blocker unless disclosed.** The grid's `decode()` returns `0` for a blank number. CSV import converts blank to `null`, which PocketBase number fields store as `0`. "Unknown" and "zero" become the same value, and import preview still says "Validation passed". The spec accepted native empty-value behaviour but required it to be documented; I found no such note for users.

**Fix now:** count affected blanks in the preview and document the rule. Real nullable numbers can wait.

### Security

**S3 secrets are stored in plain text. Certain.** SigV4 needs a recoverable secret, so this is a legitimate trade-off, noted in the migration comment. The README does not tell operators. The spec says key secrets are stored only as digests. Anyone with a database backup gets working S3 credentials. Outbound bearer tokens are also stored in plain text. Disclose this, or encrypt them with the existing environment key.

### Maintainability

- **Dense code.** Backend files have lines up to 4,575 characters, and React pages up to 2,747. `app_sr_s3.js` is 45 KB in 685 lines. Diffs and blame are hard to use. Run a formatter once, in a dedicated commit.
- **Duplication.** There are two query engines (one unused), two JavaScript SHA-256 implementations, and two near-identical API clients (`Stasharoo.tsx`, `StasharooExtras.tsx`).
- **The upstream boundary has slipped.** `AGENTS.md` says core files stay byte-identical and upgrades arrive by `git merge`. But `scripts/package.sh` is core and has been changed, and this repository began as a snapshot: the commit in `PBB_BASE` is not in its history. The first upstream merge will not be the clean one described. Rehearse it before a security fix depends on it.
- **No CI.** Checks depend on someone remembering a sequence of commands.

---

## 5. Unnecessary complexity and simplification

| Area | Evidence | Recommendation |
|---|---|---|
| Query engine | JavaScript scan plus an unused native version | Keep one, native. **Best simplification available.** |
| S3 API | About 61 KB across S3, signing and hashing; the largest backend module | Keep, label experimental, freeze features. |
| Event delivery | Webhooks, poll feeds and the older `/changes` feed | Keep `/changes` and webhooks as the supported pair. Mark poll feeds experimental until someone needs them. |
| Upload limits | `max_file_bytes`, `max_upload_bytes`, `s3_max_object_bytes`, plus per-bucket size | No release has been tagged. Drop the two legacy settings before 1.0. |
| Settings UI | "S3 API enabled (0/1)", quotas in raw bytes | Use switches and MB/GB. |
| Rollback UI | Four modes with typed IDs | Replace with "Undo this change" beside each event. |
| Documentation | Status page conflicts with the README | Keep one short status table. |

The spec called V1 a "scope ceiling", and its original decision 22 reads "Pull only; no webhooks". Later sections add both. **Freeze features until the table path is solid.**

---

## 6. Adoption and onboarding friction

- **No released artefact.** There are no version tags or published image; users must build from source.
- **Limits surprise people.** Imports stop at 500 rows, replace works only on tables of 500 rows or fewer, and packages and clones stop at 500 records or 8 MiB. The 500-row import limit is not in the README or import form. A mid-sized organisation's cost-centre list could exceed it on day one.
- **Perth time is the default.** `VITE_TIMEZONE=Australia/Perth` is fixed at build time, so changing it means rebuilding. The README does not mention it. Use the browser's zone by default.
- **"Esky" is unexplained** to outside readers.
- **History opens at the oldest events.** History and Activity sort ascending from zero, so recent changes sit behind "Load more". Details are raw JSON.
- **Access is hard to audit.** The Access tab shows owner and user IDs instead of names.
- **Undo is technical.** Users must copy record, event and sometimes field IDs. This conflicts with `PRODUCT.md`: "editing data should need no technical knowledge".

### Claims against implementation

| Claim | Assessment |
|---|---|
| No additional runtime services | Supported |
| One permission model for people and keys | Supported |
| Full API equivalent for UI operations | Largely supported; account management is an acknowledged gap |
| OpenAPI contract | Partial. Many bodies and all JSON responses are generic objects. Its own description says "Not yet runtime validated" |
| "Practical rollback" | Partial: lost after pruning, awkward in the UI, probably fails for dates |
| S3 client compatibility and speed | Detailed claims with substantial tests; not reproduced here |
| `implementation-status.md` | Contradictory. It says tests and builds were never run, while the README reports extensive results |

---

## 7. Operational and maintenance risks

- **Backup instructions fail as written. Certain. Blocker.** `docs/production.md` uses `docker compose stop pocketbase`, but the shipped `compose.yaml` names the service `stasharoo`. The backup, log and superuser commands all use the wrong name. In the backup block, a failed `stop` does not prevent the following `tar`, so an operator could **archive a live database and believe the backup is consistent**.
- **Upgrades are forward-only.** Several migrations refuse to reverse, so rollback means restoring a backup. That is reasonable, but it makes the previous point more serious. I found no app test that upgrades a populated older instance.
- **Webhook outages lose events.** Each event gets five attempts over roughly 36 minutes, and the queue holds 500. The limits are documented and failures counted, but there is no replay button. Point users to `/changes` for reconciliation.
- **Key "last used" ignores reads.** REST reads never update it (`read()` against `tx()` in `app_sr_routes.js`). A busy read-only key, the main consumer pattern, looks unused and could be revoked by mistake.
- **Purging is one large transaction.** It loads and deletes all of a resource's history at once, which could block writes for a busy table.
- **The repo's compose file has no health check**, although the example one does.
- **Dashboard edits bypass Stasharoo history.** Tell operators not to edit data in `/_/`.

---

## 8. Release blockers and later improvements

### Blockers

1. Native paging and filtering, removing the 10,000-row cliff (3.1).
2. Read request bodies before opening write transactions (3.2).
3. Date round-trip, CSV inference and blank-number disclosure (4).
4. Retention that keeps up and preserves recent rollback (3.3).
5. Backup and restore commands that match `compose.yaml`, proven by one real restore (7).
6. Rate limits on public and non-`/api` paths (3.4).
7. A recorded pass of the full runtime suite and main browser journeys on the release commit, with the status page corrected.

For a private pilot with small tables, no public access and low write volume, items 1, 4 and 6 can follow. Items 2, 3, 5 and 7 cannot.

### Acceptable later

- One-click undo, newest-first history, and names in Access. Do these early.
- Quota caching, read tracking for keys, webhook replay.
- Larger imports, browser time zone, published image.
- Fuller OpenAPI response schemas.
- Code formatting and removal of duplicates.
- Encryption of S3 and outbound secrets, **provided the current storage is disclosed now**.

---

## 9. Five highest-value improvements

Ranked by impact relative to effort. Effort is relative size, not a time estimate.

| Rank | Improvement | Effort | Why |
|---|---|---|---|
| 1 | **Fix data fidelity**: regex escapes, date output, blank-number warning, with one round-trip test covering every column type | Small | Restores trust in the basic promise |
| 2 | **Parse request bodies before transactions** | Small | Removes an instance-wide stall |
| 3 | **Correct and rehearse backup and restore** | Small | Prevents the worst operator outcome |
| 4 | **Use SQLite for row queries** and delete the duplicate engine | Medium | Removes the growth cliff and cuts code |
| 5 | **Make history usable**: newest first, readable differences, "Undo this change", and rollback that survives pruning | Medium | Turns the main differentiator into something maintainers can use |

---

## 10. Leave these alone

- **PocketBase and SQLite.** The scaling problems come from not using SQLite's queries, not from SQLite. Do not move to PostgreSQL.
- **One real collection per table.** It gives native types, indexes and constraints.
- **The single process and data directory.** Do not add Redis, a queue or a worker service.
- **The permission model:** seven permissions, two roles, no groups yet.
- **Transactional audit and outbound events.**
- **Preview hashes and `_revision` checks.**
- **Immutable slugs and column keys.**
- **Private-by-default resources and one revocable link per item.**
- **Outbound address checks and `curl` pinning.** Unusual, but justified by the runtime.
- **The small frontend dependency set.** It does not need a grid library or state framework.
- **Public documentation without JavaScript.**
- **Production start-up checks.**

---

## 11. Final recommendation: Continue beta testing

**Not "Release confidently":** ordinary table use has correctness defects, and the recovery instructions are wrong.

**Not "Release after targeted fixes":** the fixes are targeted, but I could not run the product, its own status page says runtime acceptance is unverified, and the code is days old. It needs time in real use as well as patches.

**Not "Reconsider significant architectural decisions":** the foundations are sound, and every blocker fits within them.

**Would I deploy it?** Today, only with synthetic or easily recreated data. After blockers 2, 3, 5 and 7, I would use it for the cost-centre mapping with nightly backups. After all seven and an uneventful pilot, I would recommend it publicly for small reference datasets and files, with its limits stated plainly.

---

## Appendix A. Runtime checks still needed

Run these against a disposable instance with Build access.

| Check | Expected if the finding is right |
|---|---|
| Create a date column, save `2024-01-31`, reload the grid | Cell looks blank; API returns a timestamp |
| Duplicate that row, then undo a date edit | Both return 422 "Invalid date" |
| Import a CSV with a blank in a decimal column | Stored as `0`, no warning |
| Inspect a CSV containing `1`, `42` | Suggested type is `text` |
| Insert 10,001 rows, then list with a filter | 413 "Scan limit exceeded" |
| Send a JSON row slowly while another client writes | Second write waits for the first |
| Enable one-day retention with older events, run cleanup, undo a recent edit | 409, rollback disabled |
| Request a public table repeatedly with `RATE_LIMITS=on` | No 429 |
| Follow `docs/production.md` backup steps with `compose.yaml` | "no such service: pocketbase" |

Existing suite:

```sh
bash scripts/package.sh
PB_BIN=$PWD/.cache/pocketbase-0.43.1/pocketbase RELEASE_DIR=$PWD/release \
  node --test tests/app.*.test.mjs
```

## Appendix B. External sources

Used for light market context only:

- [selfh.st: Airtable alternatives](https://selfh.st/alternatives/airtable/)
- [NocoDB, Baserow, Grist and Teable comparison](https://wz-it.com/en/blog/airtable-alternative-open-source-nocodb-baserow-grist-teable-comparison/)
- [PocketBase collections documentation](https://pocketbase.io/docs/collections/)

My searches did not find official PocketBase wording for blank numbers, date format, default rate rules or write locking. Those points rest on repository evidence and general knowledge of PocketBase and SQLite, which is why they are labelled **High** and not **Certain**.
