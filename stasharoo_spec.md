# Stasharoo — Product and implementation specification

**Version:** 1.0 draft  
**Date:** 17 December 2026  
**Target:** Native Esky application, built on PocketBase Base (PBB)  
**Status:** Agreed V1 product scope; implementation and acceptance testing pending

## 1. Purpose

Stasharoo is a lightweight, self-hosted, API-first service for storing, maintaining and sharing structured tables and files. Humans and agents should be able to provision and operate resources through predictable interfaces, without needing a human account password, temporary JWT workflow, additional container or external database.

The first concrete use case is an authoritative manager-to-cost-centre mapping for Gatemate and other applications. An administrator or agent creates a table, imports an existing spreadsheet, gives the maintaining staff appropriate access, and issues a read-only key to each consuming application. The same service can hold application settings, reference data, assets, templates and reports.

**Product promise:** Create a table or bucket. Maintain its contents. Share it with people. Give applications and agents scoped API access, including the ability to provision and change structure when authorised.

### Principles

- Native Esky deployment; no additional application services, databases, queues or containers.
- Reuse PBB for authentication, account administration and granular member capabilities; reuse PocketBase collections, validation, indexes and file storage.
- API-first: every product operation available in the UI has an API equivalent for an appropriately authorised principal, subject to the explicit credential delegation restrictions in this document.
- One resource permission model for people and keys; default deny; no implicit cross-resource access.
- Stable identifiers; readable API paths; simple calls; discoverable schema and permissions.
- Safe, transactional data changes, attributable audit history and practical rollback.
- Private by default. Public access and sharing links must be deliberate.
- Keep the initial release focused; the agreed V1 scope is larger than a basic table editor and should be delivered incrementally, not expanded further.

## 2. Architecture

### 2.1 Runtime and deployment

- Single PBB-derived Esky app using the PocketBase version supported by the target Esky release (the current project context has used PocketBase 0.43.1; confirm the actual pinned target at implementation).
- PocketBase JS hooks/custom routes implement the product API, permission enforcement, resource metadata, auditing and schema operations. Frontend uses the established PBB application structure and UI conventions.
- Native SQLite/PocketBase persistence and file storage within the app's Esky-managed data directory. No additional persistent volume or storage daemon required.
- Esky owns app lifecycle, deployment, version promotion, logs, full backups and instance restoration. Stasharoo must not require Landlock, host shell access, privileged containers or external build/runtime services beyond Esky's normal app packaging.
- Default to no application egress. Explicitly enabled PBB authentication/email integrations (e.g. OIDC or invitation email) may require narrowly authorised egress; the core table and bucket service must work without it.
- No runtime CDN dependencies. Vendor/build frontend assets into the release. Pin dependencies, review licences and supply-chain risk.
- Use Esky deployment and backup procedures; test sleeping/waking and cron cleanup in the target environment. Do not assume an always-running process for request handling or housekeeping.

### 2.2 Physical and logical storage

Each user table is a real PocketBase base collection. Each bucket is also a real base collection with a fixed file-record schema. Internal collection names use a reserved application-specific prefix and an immutable generated identifier; they are not derived directly from user-entered names.

Maintain application-owned internal collections for resource metadata, column definitions, grants, key metadata and hashed secrets, sharing links, audit events/deltas, counters and settings. The exact collection names are implementation choices; internal IDs and public API contracts must remain stable.

| Logical object | Responsibilities |
|---|---|
| `resources` | ID, type, slug, display name, description, owner, native collection ID, lifecycle, public settings, restrictions, timestamps |
| `table_columns` | Immutable field ID/API identifier, mutable label, type, ordering, constraints, defaults, index and generation settings |
| Native user table | Typed row values, immutable record ID, timestamps, attribution, revision |
| Native bucket | File/folder records, logical path, file field, description, original name, size, MIME, checksum, timestamps, revision/attribution |
| `resource_grants` | Explicit resource permission bitset for a user or API key |
| `api_keys` | Key ID, display name, manager, hashed secret, state, expiry, last used, global capabilities, admin flag |
| `share_links` | Resource/file target, hashed token, expiry, active state |
| `audit_events` / `audit_deltas` | Event metadata, actor, immutable field IDs, changes, batch, ordering, rollback references |
| `counters` | Transaction-safe generated integer sequences |
| `settings` | Limits, retention and system configuration |

Do not expose these internal collections or the backing user collections through ordinary PocketBase record/collection endpoints. Native rules must deny direct access to normal users; all product operations flow through the controlled API. System collections, PBB account collections, internal metadata and other Esky applications are outside the product resource namespace. A Stasharoo administrator is not a PocketBase superuser or Esky host administrator.

### 2.3 Technical feasibility gates

Before committing to a storage implementation, validate the pinned PocketBase JS runtime supports dynamic collection/field/index management, transactional row and audit writes, secure native file access through the custom authorisation layer, streaming/range responses, and the selected CSV/XLSX/ZIP libraries. Validate actual native field semantics (especially empty values, unique indexes and conversions). Do not assume generic Node.js modules, browser APIs or Go-only PocketBase facilities are available in hooks.

Where schema DDL or filesystem operations cannot participate in the same database transaction, use an explicit staged operation, validation, compensating cleanup and crash reconciliation. Do not claim SQLite transactions alone make file writes/deletions atomic. If a required capability cannot be safely implemented in the pinned native runtime, document the blocker and seek a scope/architecture decision rather than silently adding an external service or weakening security.

## 3. Resource model and identifiers

Two resource types: **tables** and **buckets**. No workspaces, groups, resource folders, tags or favourites in V1. Virtual folders exist only inside buckets.

Each resource has:

- Immutable generated ID.
- Globally unique, immutable slug within its resource type (e.g. `cost-centres`). Tables and buckets have separate namespaces. Use a bounded lowercase ASCII slug format; reserve system route names; reject ID/slug ambiguity or use explicit ID route aliases. Enforce uniqueness transactionally, including trashed resources.
- Editable display name and optional description. Display name changes do not change API paths.
- Designated human owner, immutable native collection identity, creation/update metadata and lifecycle state.
- Private access by default.

Resolve resources by either slug or ID. Public paths should use a versioned API namespace; examples in this specification use `/api/v1`. Keep human-readable slugs stable through renames and ownership transfers. Deleted slugs remain reserved until permanent purge. After purge, reuse is allowed but callers should use immutable IDs for identity-sensitive integrations; no old credentials or links may be inherited by a newly created resource.

## 4. Users, ownership and access

### 4.1 Account roles

Two PBB roles only: **Member** and **Admin**. No Staff role. Reuse PBB invitation, login, password/magic-link/MFA/OIDC features as supported by the selected baseline; do not create a second account system.

Admins have global authority over all Stasharoo resources, users, keys, limits, history and settings. Members can access only resources they own or have explicit grants to. Public resources can also be accessed through the intentionally public read surface, but do not become discoverable in the private management UI by default.

Member-level feature grants (PBB granular capabilities):

- `tables.create`
- `buckets.create`
- `keys.create`

Use individually configurable grants. Recommended implementation default: new members receive no creation grants unless the administrator selects them at invitation or account setup; offer an all-three convenience preset. This respects PBB's additive/default-deny model without introducing deny overrides. Existing owners' resource authority is independent of creation grants.

### 4.2 Resource permissions

Seven independent permissions, default deny. Owner and Admin have all resource permissions. No permission inheritance between unrelated resources.

| API permission | Tables | Buckets |
|---|---|---|
| `read` | Read schema, rows, attachments and data history | List files/folders, read metadata, download and view data history |
| `create` | Create rows and initial attachments | Upload files and create virtual folders |
| `update` | Edit rows and replace/remove attachments in an existing row | Rename/move/replace files, edit descriptions, manage existing folder paths |
| `delete` | Delete rows | Delete files/folders |
| `manage_structure` | Change columns, indexes, table settings | Change bucket restrictions and settings |
| `control_access` | Manage sharing, table access grants and public settings, subject to principal restrictions | Manage sharing, public settings, grants and links, subject to principal restrictions |
| `delete_resource` | Move entire table into recycle bin | Move entire bucket into recycle bin |

`delete` never implies `delete_resource`. `manage_structure` never implies control of users or credentials. Data history inherits `read`; access/credential change history requires `control_access`. Non-public history and metadata must never leak through public access or links.

Provide Viewer (read), Editor (read/create/update/delete), and Manager (Editor plus manage_structure/control_access) presets, with custom checkboxes. Presets are UI conveniences, not additional stored roles. `delete_resource` is separately granted. Any operation involving multiple capabilities must check all required capabilities. For example, bulk upsert requires create for inserted rows and update for changed rows, replace-all requires create/delete, and rollback requires the corresponding mutations plus read to access history.

### 4.3 Ownership and direct sharing

- Every resource has a designated human owner. Owners can manage their resources, share with registered users and revoke access. Admins can manage every resource and transfer ownership.
- Owners may transfer ownership to another eligible active user, with confirmation; no orphan resources. Member discovery is limited to owned/shared resources; no request-access workflows or private resource directory.
- Search registered users by name/email using a minimal directory response; do not expose unrelated personal/account details.
- Human grantors with control_access cannot grant capabilities they do not hold. Only admins can grant global privileges. A delegated controller cannot alter ownership, admin authority or grant their own principal additional rights.
- Resource-specific key grants can be revoked independently of the key itself. A user cannot rotate/disable a key merely because it accesses one of their resources.
- Ownership is independent of account activity. On account removal, require transfer of owned resources and reassignment of managed keys to an active user/admin; do not silently delete data or invalidate independent application credentials. Disabled owners/managers cannot exercise account privileges; administrators can reassign.
- Grant evaluation and mutations must be server-side and race-safe. Recheck relevant permissions on every request and before committing long-running mutations. Explicitly test delegated control, self-grants and concurrent revocation. Grants are durable decisions; later removal of a grantor does not silently remove grants they previously issued.

## 5. API keys

### 5.1 Identity and lifecycle

Independent, named application credentials, not human session tokens. A key has a designated managing human user (initially creator), plus admins who can administer it. Keys remain operational when their original creator leaves unless disabled/revoked/expired. Admins can reassign management.

- Generate high-entropy secrets using a cryptographically secure RNG; store only a secure digest and a non-secret lookup ID/prefix. Show raw secret once at creation or rotation. Never store or log it in plaintext, audit deltas or URLs.
- Use `X-Stasharoo-Key: <key>` to distinguish scoped Stasharoo keys from PocketBase session tokens. Use an unambiguous key format; do not treat invalid keys as anonymous requests.
- Optional expiry; no expiry by default. Enable/disable, revoke/delete, rotate. Rotation keeps identity/grants and immediately invalidates the previous secret for new requests. Retain non-secret actor identity for history. Last-used timestamp may be coalesced to avoid a write on every read.
- No IP restrictions, scheduled rotation or per-key quotas in V1. Safe global abuse controls remain necessary.

### 5.2 Scope

A single key can hold any combination of explicit table and bucket grants. Admins can assign granular global permissions separately for all tables and all buckets, including future resources. Effective permissions are the union of applicable global and explicit resource grants. Removing a resource grant cannot override an applicable global grant; explain this in the UI.

Separate global provisioning flags: `tables.create` and `buckets.create`. Disabled by default. An authorised key can create resources without gaining access to existing resources. New resource belongs to the designated human owner (default key manager; resolve/validate before creation) and the key receives read, create, update, delete, manage_structure and control_access. It does **not** automatically receive delete_resource. An applicable explicitly granted global delete_resource permission still applies. Ordinary key control_access does not allow credential delegation.

### 5.3 Administrative keys and delegation

| Operation | Ordinary key | Administrator key |
|---|---|---|
| Resource CRUD, schema, queries, history, exports | Within grants | All |
| Resource provisioning | With create flag | All |
| Public settings and links | With relevant grants | All |
| Grant/revoke user and key access | No | Yes |
| Create/manage ordinary keys | No | Yes |
| Grant global resource permissions | No | Yes |
| Manage accounts/settings, ownership transfers | No | Yes, within application boundary |
| Recycle resources | With delete_resource | Yes |
| Permanent purge/restore resource | No | Yes |
| Issue or enable Administrator keys | No | Human admin only |

Administrator is an explicit key flag, off by default; human admin must enable it. Do not allow an admin key to rotate/recover another admin key's secret, change its managing identity to acquire that secret, or elevate a regular key into admin status. Treat creation/promotion of human admins and changes to administrator credentials as human-admin-only as an additional anti-delegation safeguard (implementation security decision; see §24). Admin keys otherwise provide application-admin equivalent management, never Esky or PocketBase superuser access.

A non-admin key cannot create further API keys, grant humans access, grant other keys access or increase its own permissions. It may control public access and links if explicitly authorised; such publication persists independently of key revocation until disabled/revoked, and must be visible in the access UI/audit log.

## 6. Tables and schemas

### 6.1 Column types and configuration

| Type | Notes |
|---|---|
| Text / long text | Plain text, length bounds; no executable markup |
| Integer / decimal | Native numeric values, finite, enforce integer/range where specified; document precision |
| Boolean | True/false; documented native empty/default semantics |
| Date / datetime | Document ISO formats; date-only display vs datetime UTC storage semantics |
| Email / URL | Native validation where available |
| Single / multiple select | Explicit allowed choices, validate all values |
| JSON | Bounded size/depth, native JSON value; no expressions |
| File attachments | One or multiple files per cell, private by default, see §9 |

Columns have an immutable ID and immutable API identifier (bounded, safe, unique per table; reject reserved names). Editable labels, order, and display settings do not affect API contracts. The native backing field identity must not be exposed as an unrestricted schema handle. Avoid identifier reuse for deleted fields; maintain sufficient identity metadata for history and safe restoration.

Support required/optional fields, static defaults where valid, single-column uniqueness, optional single-column indexes, numeric/date bounds, text length, select choices, file count/size/type restrictions. No composite indexes or constraints, regex/custom validation expressions, cross-column validation, relationships, lookups, rollups, formulas or generated expressions. Implement only supported combinations by type; reject unsupported constraints clearly.

Use native PocketBase empty-value behaviour consistently. Do not add a general SQL NULL abstraction; document missing vs empty vs zero/false, including required/unique interactions and update semantics. Apply defaults only to omitted creation values, not existing values or omitted PATCH fields. Confirm constraints against real stored data before enabling them.

### 6.2 Automatic fields

Each row has immutable ID, created/updated timestamps, created/updated actor (user or key, or internal system actor), and revision. Reserved system fields cannot be changed by ordinary data payloads. API responses expose metadata; grid may hide/show it.

Optional generated columns:

- Auto-increment integer: transaction-safe per column sequence, unique, server-generated on create, immutable after assignment, no reuse after deletion; gaps acceptable. Preserve sequence monotonicity during rollback/recovery/import. Recovery of the same logical row may restore its old value if still free, not allocate it to a different row.
- Auto UUID: UUIDv4, generated on create, unique and immutable. Reject client-supplied values in ordinary writes to generated fields. A client that needs its own external identifier uses a normal unique column.

No dynamic time defaults beyond system metadata; no custom identifier patterns. For imports, preserve generated identities only through an explicitly validated portable-resource restore path or same-record recovery; ordinary imports generate new values.

### 6.3 Schema mutation

Create/rename display name/reorder columns, change labels and validation, add/remove indexes, delete columns and change types. API identifiers stay immutable. Non-destructive changes are one call. Destructive changes require preview and explicit confirmation bound to the current schema revision; revalidate at execution to avoid stale previews.

Type conversions must validate the complete dataset and fail without data loss on incompatibility, including unique/index constraints. Never silently truncate, round incompatible numeric values, discard choices or drop attachments. File-related schema changes must explicitly describe deletion consequences. Reject conversions where safe conversion is not supported. No automatic schema rollback. Audit schema edits, including old/new schema metadata, without logging secrets.

## 7. Table editor

Spreadsheet-lite, not a spreadsheet engine. Reuse PBB UI layout and a suitable pinned lightweight grid component if compatible with the build and licence.

- List accessible tables, search/sort, create when granted. Resource header shows display name, slug, owner, effective role/grants, row count as authorised.
- Data grid: inline typed cell editing, add/delete rows, row selection and bulk deletion, search/filter/sort, pagination, resize/reorder columns, keyboard navigation, copy/paste rectangular cell ranges including Excel clipboard TSV.
- Paste validates all cells, reports errors by row/column and commits atomically. No silent partial writes. Use expected revisions for existing rows. Unsupported attachment paste is clearly rejected; attachment editors handle file upload.
- UI should respect permissions in visible actions and error states, but server checks remain authoritative. Handle empty data, loading, conflict, permission revocation, invalid values and partial network failure clearly.
- Column layout resize can be local presentation state; shared schema ordering requires manage_structure. No saved views, drag-fill, conditional formatting, spreadsheet formulas, general undo/redo or dashboards.
- Table tabs: Data, Schema, Access, History, Settings (show only allowed actions/content).

## 8. Buckets and virtual folders

Independent named resources for general file storage. Same ownership, permissions, lifecycle and discovery as tables. No dependency on table rows or foreign keys.

Each file has immutable ID, editable logical path/name, optional description, original filename, detected/validated MIME, bytes, SHA-256, created/updated times and actor, revision, one native PocketBase file. The internal physical filename is managed by PocketBase and is never used as an authorisation boundary.

- Upload, download, rename, replace, delete, search, sort and bulk upload/ZIP export. Configure permitted MIME/extensions, maximum individual file size and other agreed restrictions.
- Virtual nested folders use canonical logical paths, not filesystem directory traversal. Support create/list/move/rename/delete folders, including empty folders (explicit logical folder records or equivalent). No folder-specific or file-specific ACLs; all inherit the bucket. Reject conflicting file/folder names and path collisions. Moving a folder changes descendant paths atomically or fails; never creates cycles. Recursive deletion requires delete and explicit confirmation with a preview/count.
- Resolve files by stable ID or path. Rename/move keeps ID; path URLs may change. Enforce unambiguous path parsing, length/depth limits, separator normalisation, and reject traversal, absolute paths, encoded traversal, NUL/control characters and archive path escapes. Define case sensitivity consistently (recommended case-sensitive canonical paths, documented).
- Existing file replacement requires update, creation requires create, deletion requires delete; bulk operations check every affected action. Do not implicitly overwrite an existing path on upload without explicit replace semantics.
- Bucket tabs: Files, Access, History, Settings. File list/breadcrumbs, drag/drop upload, folder navigation, downloads and safe previews.
- S3 is an optional, off-by-default path-style API over existing buckets (see README); no mounts, external storage integrations, resumable uploads, image transformation, file processing, content versioning or per-file/folder ACLs.

## 9. File attachments and serving

Table file fields and buckets share upload/download validation, protected storage, checksum and safe-serving code. Attachments inherit the parent table's permissions; buckets inherit bucket permissions. There is no separate global file library or automatic relation between files and rows.

- Support single/multiple attachments, drag-and-drop, thumbnail/preview of safe raster images, replace/remove and authenticated downloads. No generated image transformations. Enforce count/size/type at upload, not just in the browser.
- Files must not be publicly accessible via native PocketBase `/api/files` routes, guessed URLs, unrestricted native tokens or static storage paths. Validate actual protection on the deployed version. Custom downloads check the current parent resource/row/file identity and effective permission before serving or applying a conditional response.
- Use correct Content-Type, safe Content-Disposition with encoded original filename, `X-Content-Type-Options: nosniff`; treat untrusted HTML/SVG/script and other active content as downloads rather than same-origin inline pages. Permit safe inline viewing of supported formats, e.g. raster images and PDFs, with appropriate isolation/security headers. Never render uploaded markup in the app origin as trusted UI.
- Standard HTTP GET/HEAD, byte ranges (206/416), ETag and conditional requests (304 where valid), configurable cache headers for deliberately public files, SHA-256 checksums. Private or bearer-link responses use `Cache-Control: private, no-store` unless a later explicit policy changes this; shared proxies must not cache them. Public caching defaults should be conservative, with a warning that already cached public bytes cannot be recalled instantly.
- No historical binary retention. Replaced/deleted file bytes are removed after successful mutation when safe. Recycle-bin resources keep their files until resource purge. Use staged files and post-commit cleanup with orphan reconciliation where necessary; failures must not leave live references to missing files. File operations are audited without file bodies.
- Bound upload size, request body, archive expansion, concurrency and temporary disk usage even when quotas are unlimited. Reject unsafe paths and content-type claims; no automatic execution or extraction of executable uploads. Malware scanning is not included in V1; document this limitation and deploy only for appropriate trust/data classes.

## 10. Public access and bearer sharing links

Private by default for every new resource. A principal with read and control_access (or owner/admin) can enable publication; require clear UI warning, explicit confirmation and audit event. Disabling publication blocks new origin requests immediately; it cannot retract previously downloaded/cached data.

- Public table: anonymous read of current rows/schema needed for use; published row attachments may be downloaded through the public table surface. No anonymous writes, history, audit, private metadata, deleted resources or permissions. No private management listing. Bound anonymous queries and exports; public read endpoints must not expose hidden/system attribution metadata.
- Public bucket downloads: anonymous download of a known current file URL. Separate public listing switch enables anonymous listing of current files; listing is off by default and only effective when public downloads enabled. Turning off listing does not protect guessed known paths.
- File sharing link: one active unguessable bearer URL per file (bucket file or individual table attachment; no whole-table sharing links). Bucket link: one active unguessable bearer URL per bucket, permitting browse/download within that bucket, including future files until revoked. No upload/write access.
- Links use 256-bit cryptographically random tokens, hashed at rest, optional expiry, explicit revoke and regenerate (invalidating old token). No passwords, names, counters, multiple concurrent links per target or scheduled sharing. Token displayed at creation/regeneration; raw token is not recoverable from storage. If user loses it, regenerate. File link bound to immutable file identity; replacement of bytes should revoke that file's link unless explicitly preserved by a future agreed policy. Move/rename of the same file retains link identity.
- A link alone does not grant API key/user access. Check resource live state, token validity and exact target on each request, including nested bucket downloads. Revoke links when target is permanently deleted. During recycle-bin state links must not work; restore re-enables still-valid retained links as part of restored settings (show warning). File links to removed attachments cease to work.
- Prevent token leakage: redact share paths from application/proxy logs where configurable, no third-party assets, `Referrer-Policy: no-referrer`, no indexing, no bearer tokens in query parameters for ordinary API calls. No secrets in audit history. Document bearer links as transferable credentials, not proof of user identity.

## 11. REST API and agent experience

### 11.1 Contract

Versioned, predictable REST JSON API for data/schema/administration, multipart for files and imports, binary for downloads. Human sessions and API keys use the same permission service. No raw SQL, arbitrary expressions or unrestricted native PocketBase APIs. Standard HTTP semantics, stable error codes, request correlation IDs, bounded pagination and machine-readable validation errors. Use consistent snake_case API names; exact request/response schemas must be published in OpenAPI. The examples below establish the intended contract; implementation may refine route spelling before first release, not silently break published versions.

| Method / route (under `/api/v1`) | Purpose |
|---|---|
| `GET /me` | Principal type and effective global capabilities; never secret |
| `GET /tables`, `GET /buckets` | Discover authorised resources |
| `POST /tables`, `POST /buckets` | Provision resource, including initial columns/settings |
| `GET /tables/{ref}`, `GET /buckets/{ref}` | Resource details and effective grants |
| `PATCH /tables/{ref}`, `PATCH /buckets/{ref}` | Update mutable metadata/settings |
| `DELETE /tables/{ref}`, `DELETE /buckets/{ref}` | Recycle resource, with explicit confirmation |
| `GET /tables/{ref}/schema` | Read typed schema |
| `POST /tables/{ref}/columns` | Add column |
| `PATCH/DELETE /tables/{ref}/columns/{field}` | Modify/remove column |
| `POST /tables/{ref}/schema/preview` | Validate destructive schema plan |
| `GET /tables/{ref}/rows` | Filter, sort, page and select fields |
| `POST /tables/{ref}/rows` | Create row |
| `GET/PATCH/DELETE /tables/{ref}/rows/{id}` | Single row operations |
| `POST /tables/{ref}/rows/bulk` | Atomic create/update/delete operations |
| `POST /tables/{ref}/rows/upsert` | Atomic upsert by ID or unique column (single/batch) |
| `GET /tables/{ref}/aggregate` | Structured aggregation/grouping/distinct |
| `POST /tables/{ref}/rows/{id}/attachments/{field}` | Upload/replace according to explicit operation |
| `GET/HEAD/DELETE /tables/{ref}/rows/{id}/attachments/{field}/{file_id}` | Download/remove attachment |
| `GET /buckets/{ref}/files` | List/search/sort files and folders |
| `POST /buckets/{ref}/files` | Upload files |
| `GET/PATCH/DELETE /buckets/{ref}/files/{id}` | Metadata, rename/move, delete |
| `PUT /buckets/{ref}/files/{id}/content` | Replace content |
| `GET/HEAD /buckets/{ref}/files/{id}/content` | Download by immutable ID |
| `GET/HEAD /buckets/{ref}/content/{path...}` | Download by canonical path |
| `POST/PATCH/DELETE /buckets/{ref}/folders...` | Virtual folder operations |
| `GET /{type}/{ref}/history` | Resource history (authorised scope) |
| `GET /tables/{ref}/rows/{id}/history` | Row history, including retained deleted-row history |
| `GET /{type}/{ref}/changes` | Ordered change feed |
| `POST /tables/{ref}/rollback/preview` | Compute rollback plan and conflicts |
| `POST /tables/{ref}/rollback` | Apply field/record/batch rollback atomically |
| `GET/PUT/DELETE /{type}/{ref}/access...` | Manage explicit resource grants |
| `PUT /{type}/{ref}/publication` | Configure public read/listing |
| `POST/DELETE /{type}/{ref}/share-links...` | Issue/regenerate/revoke supported bearer link |
| `POST /tables/{ref}/imports/preview`, `POST /tables/{ref}/imports` | Validate/commit table import |
| `GET /tables/{ref}/exports` | CSV/XLSX/JSON export |
| `GET /buckets/{ref}/exports` | Bucket ZIP export |
| `GET /{type}/{ref}/package`, `POST /packages/import` | Portable resource export/import |
| `POST /{type}/{ref}/clone` | Clone schema and contents |
| `GET /recycle-bin`, `POST /recycle-bin/{id}/restore`, `DELETE /recycle-bin/{id}` | Restore/purge resources |
| `GET/POST/PATCH/DELETE /keys...` | List/create/update/revoke keys per actor authority |
| `POST /keys/{id}/rotate` | Rotate key secret |
| `GET/POST /inbound`, `PATCH/DELETE /inbound/{id}`, `POST /inbound/{id}/rotate` | Inbound webhook sources ([§11.3](#113-inbound-webhooks)) |
| `GET/POST /outbound`, `PATCH/DELETE /outbound/{id}`, `POST/DELETE /outbound/{id}/receivers` | Outbound webhook and poll-feed destinations ([§11.4](#114-outbound)) |
| `GET/PATCH /admin/settings`, `/admin/usage`, `/admin/users...` | App administration, integrate PBB |
| `GET /openapi.json`, `/docs`, `/SKILL.md` | OpenAPI, interactive docs and agent instructions |

`{type}` is only `tables` or `buckets`, never arbitrary collection names. Public and bearer-link read routes live in a separate, explicitly documented namespace, e.g. `/public/v1/...` and `/share/{token}/...`. Never route anonymous requests into administrative endpoints.

### 11.2 Example: agent provisioning

```bash
curl -X POST "$STASHAROO_URL/api/v1/tables" \
  -H "X-Stasharoo-Key: $STASHAROO_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"slug":"cost-centres","name":"Hospital Cost Centres","columns":[
    {"key":"code","label":"Cost centre code","type":"text","required":true,"unique":true},
    {"key":"department","label":"Department","type":"text"},
    {"key":"manager_email","label":"Manager email","type":"email"}
  ]}'
```

```bash
curl -X POST "$STASHAROO_URL/api/v1/tables/cost-centres/rows/upsert" \
  -H "X-Stasharoo-Key: $STASHAROO_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"match_by":"code","rows":[{"code":"4100","department":"Security","manager_email":"manager@example.com"}]}'
```

```bash
curl "$STASHAROO_URL/api/v1/tables/cost-centres/rows?filter=code.eq.4100" \
  -H "X-Stasharoo-Key: $GATEMATE_READ_KEY"
```

Examples use fictional data. The Gatemate key needs only read on this table; the provisioning key needs tables.create and sufficient resource grants. Ordinary keys cannot mint the Gatemate key; a human with appropriate authority or an admin key must issue it.

### 11.3 Inbound webhooks

Append-only JSON capture into ordinary tables; not outbound webhooks or a workflow engine. Setup lives under Inbound; captured rows are normal rows with normal views, access, history and retention.

- **Source:** name, table (existing compatible, or a new one), optional mapping `{from: "a.b.0", to: column}`, pause, *Log failed deliveries* (default off) and a rotatable credential that can only insert. Several sources may share a table. Credential: header `X-Stasharoo-Inbound-Key` (default, `POST /inbound/v1/{source}`) or a secret URL (`POST /inbound/v1/{source}/{secret}`) for senders that cannot set headers. Request logs show the path with the secret redacted.
- **Table columns** added by setup after a preview: `payload` (json), `source`, `received_at`, `note` (mapping warning or failure reason), `idempotency_key`, and `status` (`received`/`failed`) when failure logging is on. Mappings only fill existing columns; incoming JSON never creates columns. A table is compatible only if capture still succeeds with every mapping failing: required columns need valid defaults, no unique non-generated columns, no clashing capture column types.
- **Capture:** JSON up to 256 KiB (413 above, 400 for invalid JSON, 401 unauthenticated and never logged, 423 paused). The response (201 `{id}`) follows commit. A bad mapping saves the payload with column defaults/empty values and a `note`; the row is still `received`. `Idempotency-Key` (≤200 printable ASCII): per source, same key and payload returns 200 with the original id, a different payload returns 409; concurrent retries create one row.
- **Failure logging:** when on, authenticated failures (invalid JSON, oversized, key conflict, storage error) save a `failed` row with source, time and a fixed short reason; bodies, credentials and URLs are never stored. The error response carries `logged: true|false`. When off, only the HTTP error is returned. Exact retries are not failures.

### 11.4 Outbound

Ordinary data delivery of committed row changes; not a workflow engine, transform layer or job broker. One **Outbound** page holds a destination per purpose, each with its own table, events (`row_added`, `row_updated`; never deletes) and optional field allowlist. Auth and field exposure are independent per destination.

- **Events:** written inside the row's own transaction (so rolled-back writes emit nothing) for ordinary, bulk, import and inbound writes, and only on tables with an enabled destination. Envelope: `{id, type, table, row_id, revision, time, data?}`. `data` holds only the allowlisted columns as they were at that revision and is retained immutably; with no allowlist it is omitted (no full rows by default). With an allowlist, an update is emitted only when an allowlisted column changed. Event ids (`evt_…`) are stable across retries.
- **Webhook:** `POST` JSON to an operator-set HTTPS URL, optional `Authorization: Bearer` token (stored server-side, never returned or logged). Also sends `Idempotency-Key` = event id. TLS is verified, redirects are not followed, and the host must resolve only to public addresses (checked at setup and again, pinned, at every attempt). Events are queued in a small persistent table (500 pending per destination, then new events are dropped and counted). Delivery runs inside the writing request, after its transaction commits and before the response is returned: one request attempts up to three pending events per destination in order; a failed attempt stops that destination for the request so order is kept and later events wait for the next write. There is no scheduler or background retry. 2xx acknowledges and removes the event; anything else increments its attempt count, and a failure class (`http_503`, `timeout`, `tls`, `redirect_not_followed_302`, `blocked_endpoint`, …) is recorded on the destination as `last_failure` when the event fails permanently after 3 failed attempts, counted in `failed_total`. The failed event is kept (500 per destination) for `POST /outbound/{id}/replay`, which re-queues it for immediate delivery in the same request. A write always succeeds regardless of delivery. Payloads are not kept in diagnostics. Delivery is at-least-once: receivers dedupe on `id`.
- **Poll feed:** for receivers that cannot accept inbound connections. Each receiver has its own revocable feed-only key (`X-Stasharoo-Feed-Key: srf_…`, shown once, up to 20 active per feed) that only reads this feed. `GET /outbound/v1/feed` — the first request chooses `start=live` (default: events from now) or `start=catch_up` (oldest retained eligible event; never a table snapshot). Every later request sends `checkpoint=<opaque>` and gets `{events, checkpoint, has_more}`: ordered batches (`limit` ≤ 200, ≤ 1 MiB). The checkpoint is held by the client, scoped to the feed and tamper-evident; advance it only after processing. Repeating a checkpoint replays the same events with the same ids. `wait` (0–25 s, default 20) holds the request open and returns as soon as an event commits, or an empty batch with the checkpoint on timeout. At most 2 waiting requests per receiver and 6 per server (otherwise `429` + `Retry-After`); disconnecting releases the slot. Retention: 24 hours or 5000 events per feed, whichever comes first. A checkpoint older than what was removed returns `410 checkpoint_expired`, never a silent gap; changing a feed's events, fields or pausing it expires earlier checkpoints too.
  ```
  CP=; while :; do R=$(curl -sf -H "X-Stasharoo-Feed-Key: $KEY" "$BASE/outbound/v1/feed${CP:+?checkpoint=$CP}"); process "$R"; CP=$(jq -r .checkpoint <<<"$R"); done
  ```
- **Operations:** a minute-granular background job drains the queue, so the first delivery after a restart or a brand-new destination can take up to a minute. Operator env: `OUTBOUND_ALLOW_PRIVATE=1` (permit private addresses, e.g. an internal receiver) and `OUTBOUND_CA_FILE` (trust a private CA instead of the system store). The container image needs `curl` (egress uses it because PocketBase's HTTP client follows redirects).
- **Access:** creating or editing a destination needs `manage_structure` and `read` on the table.

### 11.5 Documentation and errors

Generate OpenAPI, interactive docs, per-resource examples and a downloadable agent `SKILL.md` from a consistent contract. Generic documentation may be publicly readable, but personalised schema/examples/permission discovery must be authorised. No real credentials in examples. Skill explains discovery, authentication, grants, schema, CRUD, imports, rollback, limits, error handling and destructive confirmation; no MCP server or dedicated SDKs in V1.

Return 401 invalid/missing credentials on protected routes, 403 forbidden for known authorised-visible resources, 404 for inaccessible private resource discovery, 409 conflict (revision, uniqueness, incompatible state), 422 validation where appropriate, 413 size limit, 429 rate/resource protection. Use consistent error envelope (e.g. `code`, `message`, `details`, `request_id`); never leak SQL, file paths, tokens or inaccessible data. Successful mutation returns current representation/revision or documented minimal result. No need for a separate authentication refresh call for normal API keys.

## 12. Querying and ingestion

### 12.1 Structured queries

Support exact match, inequality, contains, starts-with, numeric/date comparisons, multiple filters combined with AND/OR, field selection, multi-column sorting, pagination and matching record count. Support distinct values, count, sum, average, minimum, maximum and grouping within one authorised table. Define compatible operators by field type and return explicit errors for unsupported operations. No arbitrary SQL, functions, joins, subqueries or expression execution.

Parse filters into a validated structured representation, resolve identifiers against the current authorised schema and parameterise values. Never interpolate untrusted identifiers, SQL fragments or native PocketBase filter expressions. Cap nesting, predicate count, page size, group count, query duration and response size. Use stable ordering (record ID as tie-breaker). Public queries use the same bounded parser, with restricted returned metadata. File filters/aggregates do not expose underlying storage paths or binary content.

### 12.2 CRUD, bulk and upsert

- Single create, update and delete; bulk create/update/delete (including mixed operations where documented). Validate complete batch and commit atomically with audit history. Return affected IDs/revisions and indexed validation errors. No partial success presented as an atomic operation.
- Upsert by immutable record ID or any single unique, non-generated client-supplied column. Require a valid match value; reject ambiguous, missing or duplicate match keys within a batch. Match and mutate in one transaction; concurrent inserts cannot create duplicates. Only mutate supplied fields on existing rows; apply defaults on creation. Generated column values are not client-overwritable.
- Check create/update/delete permission against actual branch taken; lack of read permission must not turn a write endpoint into an unrestricted data discovery endpoint. Return only the authorised representation; document unavoidable existence/uniqueness side channels for write-only principals.
- Clients use a unique external ID and upsert for duplicate-safe ingestion. Repeated identical upserts should be no-ops where no fields actually change (no fake revision/history event). Upsert does not guarantee immunity from intervening edits; use expected revision where appropriate.
- No dedicated idempotency-key infrastructure, insert-if-absent/update-if-present modes or full table synchronisation API. Clients can query, compare and issue standard operations; multi-request reconciliation is not atomic across requests.

## 13. Concurrency and change feed

Each row and bucket file has a monotonic revision. Start at a documented initial revision, increment only on committed changes. UI automatically submits the revision it loaded on edit/delete. API clients may optionally send `_revision` (or documented equivalent) on mutations; if omitted, apply the requested patch to the current record without a preliminary read. A provided stale revision returns 409 and does not mutate data or history. Every authorised read and successful write returns current revision.

Create is one call. Update is one call when revision is omitted or already known. No compulsory read-before-write. Compare and mutate within the same transaction, including bulk operations; any conflict aborts the batch. Recovering a deleted record must not reset its revision in a way that makes stale clients valid. Use schema revision checks for destructive schema plans and imports/rollback previews when relevant.

A pull-only change feed exposes ordered committed data and resource changes for authorised resources, including creation, update, deletion and relevant schema changes. Use a durable monotonic cursor with stable pagination; return `next_cursor` and whether more results exist. Never expose unauthorised resource events, access changes, secrets or private history through public routes. Retained history is subject to configured pruning; return an explicit cursor-expired error and instructions for a full resync rather than silently omitting changes. Provide a documented consistent initial snapshot/cursor strategy so clients can avoid missing concurrent changes during initial sync. Rollbacks appear as new events. No outbound webhooks, event subscriptions, delivery retries or live browser push in V1.

## 14. Imports, exports and portability

### 14.1 Data imports

Support CSV, XLSX and JSON, both to create a new table and populate an existing one. Parse data as data only: no formula execution, external workbook links, macros, network fetching or remote URL imports. XLSX imports may use cached formula results when explicitly documented and warn about unavailable results; export typed values without introducing formulas. Protect CSV/XLSX exports against spreadsheet formula injection from untrusted text; document any escaping/round-trip implications.

Flow: upload/select source (and sheet for XLSX), inspect headers/sample, infer suggested types, review/edit mapping and types, choose import mode, preview errors and affected counts, confirm and commit. Type detection is advisory, never silently alters existing schema. Preserve textual identifiers including leading zeros when chosen as text. Existing table imports map to immutable field identifiers, not ambiguous labels. Required fields, unique constraints, default generation and all validation apply exactly as normal writes.

Modes:

- **Append:** create all mapped rows; duplicates fail validation.
- **Replace:** delete current rows and insert supplied rows; destructive confirmation, current schema/data revision validation and audit batch. Preserve table identity, schema, grants and key integrations. Warn that attachments are not retained for rollback after deletion.
- **Upsert:** match on selected unique column, insert/update supplied fields, leave omitted existing rows untouched. No implicit deletion.

Return a bounded preview, row/column errors and counts; do not commit until validated. Revalidate preview against current data/schema at execution. Atomic DB mutations and audit events; no partial rows on errors. Bound import size, row/cell counts, archive decompression and temporary storage. Large workloads beyond safe limits are rejected with actionable advice, not silently chunked into a non-atomic import. Files are not embedded via arbitrary path/URL in CSV/XLSX/ordinary JSON; portable packages support attachment binaries.

### 14.2 Data exports

Export current table data as CSV, XLSX or JSON, optionally using the same authorised filters/sort/selected fields. Document encoding, data types, multi-select/JSON representation and file metadata handling. No file bytes in ordinary tabular exports. Bucket ZIP export preserves virtual paths and file names; include empty folders if represented. Enforce read permission and safe output sizes. Consistency of exports under concurrent updates must be documented; where a consistent snapshot is promised, implement it or reject the operation if impossible within runtime limits.

### 14.3 Portable resource packages and cloning

Export an entire table or bucket as a versioned ZIP package containing `manifest.json`, schema/settings, structured records and file binaries as appropriate. Preserve column definitions, validation, indexes, generated-field settings, record values and attached files; bucket packages preserve folder paths, file metadata and bytes. Include checksums and format version. Do not carry users, ownership grants, API keys, public access, sharing links, audit history or application configuration/secrets.

Import recreates a new private resource under the importing user's ownership (or the designated owner for an authorised API key). Choose a new non-conflicting slug, preserve column API identifiers and data values, allocate new resource identity, and establish valid row/file identities and counters. If record IDs are preserved within the new resource, document that they are scoped to that resource, not global identities. Reset audit history to the new import event; no inherited access. Clone uses the same package semantics without requiring a manual download/upload step.

Validate manifest version, referenced files, hashes, schema, identity conflicts and resource limits before activation. Block ZIP slip, symlinks, decompression bombs, duplicate paths, unexpected entries and arbitrary filesystem writes. Stage and clean up failures; a failed import must not expose a partially created resource. Esky handles full-instance restoration and migrations of users, keys and history. No scheduled imports or external connectors.

## 15. Audit, history and rollback

### 15.1 Audit and delta model

Use append-only logical audit events and associated field deltas, not a second copy of every table. Auditable operations include row create/update/delete, attachment changes, file/folder operations, bulk operations, imports, schema mutations, resource lifecycle, public access, sharing links, grants, key lifecycle and admin settings. Record actor type and stable ID (human, API key, system), UTC time, resource/record ID, operation, outcome for committed operations, batch ID, ordered event cursor and rollback source references. Do not confuse security/error logs with committed data change history.

Updates store only changed field values, keyed by immutable field IDs with before/after values and appropriate type metadata. Creation/deletion retains complete structured row state, system identity/revision and attachment metadata (not bytes). Schema edits record before/after definitions. File operations record metadata/checksums and action, not file contents. Store one logical batch ID across a bulk operation and constituent per-record events; distinguish event ordering from timestamp ordering. Row mutation, revision, counter and delta commit together wherever transactional; file/schema side effects follow the staging and reconciliation strategy in §2.3.

History must not contain API secrets, bearer links, credentials, raw auth headers, file binaries or unintended internal PBB fields. Historical values may themselves be sensitive; apply resource-level authorisation and retention, and document that deleting a row does not erase its retained history. Admins can view all relevant history. Authenticated users and keys with `read` can see data history and retained deleted records; `control_access` is required for grant/key-access history; global key management/security history is manager/admin scoped. Public and share-link access never grants history.

### 15.2 History UI

Resource History tab, record history drawer, global Activity page with filters for accessible resources, actor, operation, time and batch. Show changed fields, before/after, current revision, batch membership and restoration eligibility. Clearly distinguish structured rollback from irreversible file content loss. Audit retention configurable globally, **unlimited by default**. Optional pruning job must preserve correctness: no misleading restoration across pruned history; invalidate affected cursors and report unavailable versions. Do not implement editable history records or arbitrary user deletion of audit events.

### 15.3 Rollback semantics

Support restoring one field, an earlier structured row version, a deleted row, and an entire bulk operation/import. Rollback is a new forward mutation with a new event/revision referencing the original; never erase the original event or rewind the global cursor. No schema rollback, file binary rollback or whole-table point-in-time recovery outside reversal of a specific audited batch.

- Compute preview from retained deltas and immutable identities; validate current schema, required fields, unique constraints, generated IDs and appropriate permissions. Deleted or incompatible columns are identified. Do not silently perform a lossy schema conversion; reject restoration if the requested structured values cannot be safely represented.
- Field rollback changes only selected field; row-version rollback reconstructs the historical structured values, preserving immutable identity and current system metadata semantics. Require explicit confirmation and expected current revision; reject intervening changes. Recovery of deleted rows uses original identity if available, a monotonic revision and validated values; reject collision or invalid data. Recovery requires create; field/row changes require update; inverse of create requires delete.
- Bulk rollback inverts all affected record mutations as an atomic batch. Detect changes since the original batch, incompatible schema, duplicate keys or missing history; reject the entire rollback on conflicts, with actionable details. No force-overwrite switch in V1. For rollback of replace import, handle uniqueness and operation ordering transactionally. Preview should identify irreversible attachment differences and rows that cannot be recovered.
- **Final decision on attachments (Question 37 = A):** structured rollback leaves current attachments untouched, even if historic attachment bytes no longer exist. Warn explicitly that attachments are excluded. Recovery of a deleted row does not recreate missing attachments; only succeeds if the resulting row passes current validation, including mandatory attachments. If necessary the user may supply new required attachments as a separately validated recovery input where the API supports it; otherwise reject. Bulk rollback follows the same rule and must not silently produce invalid rows. Undoing a newly created row can remove its current attachments as an inherent consequence of row deletion; disclose this in preview and require confirmation. No historical binary retention solely for rollback. Esky backup restoration is the route to historic file contents.

## 16. Resource lifecycle and recycle bin

Delete resource is distinct from deleting rows/files. Requires `delete_resource` (owners/admins implicitly have it), explicit confirmation and immediate transition to recycle-bin state. Keep backing collection, bytes, resource slug, grants, history and publication/link settings until purge; block every normal/public/link API read/write while trashed. A key with create permission does not automatically receive resource-delete authority.

- Default recycle-bin retention: 30 days; globally configurable. Show deletion actor/time, owner, expiry and storage usage.
- Human owner or administrator (including admin key) can restore or permanently purge. Ordinary keys, including ones with delete_resource, cannot restore or purge. Restore same resource identity, slug, content and still-valid access settings. Explicitly warn that existing integrations/publication/links may reactivate. Disabled/expired/revoked credentials remain disabled/expired/revoked. Recheck owner eligibility and any mandatory limits before restore; define safe recovery for admin-managed orphans.
- Purge deletes backing collection, content, grants, share tokens and resource metadata, releases slug, and cleans temporary/native file artifacts. Retain minimal non-sensitive lifecycle audit and actor identity for the configured history period; no accessible old row data after permanent resource purge. Administrator-only global audit may retain lifecycle metadata, not purged resource data. Document deletion vs Esky backup retention.
- Scheduled cleanup is bounded, idempotent, audited and safe on interrupted execution. Never purge active or restored resources; check state under transaction/lock. No read-only archive state.

## 17. Global limits and usage

Administrator-configurable, unlimited quotas by default (not unlimited request sizes). Global settings for maximum tables/buckets per user, overall storage limit, default/hard upload size, history retention, recycle-bin retention and operational safety caps. No individual user/resource/key quota allocations or billing. Resource file-type/count/size constraints are distinct from quotas.

Show administrators total DB and file storage, row/file counts and per-resource consumption, audit/history storage, recycle-bin usage and temporary storage where measurable. SQLite physical storage cannot always be attributed precisely by collection; distinguish exact logical size from estimates and shared DB overhead. Include retained trash/history in global capacity accounting. Use conservative admission checks/reservations for concurrent writes and uploads; reject new growth near limit, permit cleanup/delete. Never claim strict byte-perfect capacity accounting if SQLite/WAL/staging overhead is estimated. Recovery and purge must remain possible when full.

Set safe non-unlimited defaults for maximum request/response bodies, uploads, import rows/cells, batch operations, JSON depth, filter complexity, path length, archive expansion, concurrency and query duration. Provide global rate/abuse protection, particularly for anonymous sharing and key authentication. Specific numerical caps are implementation defaults to establish through target-runtime tests, document and expose appropriately; do not invent per-key quota infrastructure. Log quota failures without sensitive content.

## 18. UI navigation and administration

Consistent PBB interface, responsive, keyboard-accessible and clear permission/error states. Left navigation: Tables, Buckets, API Keys, Activity, Recycle Bin, API Docs; admin-only Users and Settings. Tables/Buckets lists include search/sort and creation actions if permitted. No landing dashboard, resource tags, favourites or workspace hierarchy.

- **Tables:** Data, Schema, Access, History, Settings.
- **Buckets:** Files, Access, History, Settings.
- **Access:** owner, human grants, key grants, effective inherited global grants, permission presets, public switches and sharing links as applicable; explicit warnings for public/destructive actions.
- **API Keys:** accessible managed keys; create, global permissions (admin only), per-resource grants (subject to grantor authority), last used, expiry, disable/revoke/rotate, designated manager; administrator key flag restricted to human admins. Never display secret again after issuance. For a controller sharing a resource with an existing key, provide minimal authorised key discovery/selection without exposing unrelated grants or credentials; require deliberate key identification and audit grants.
- **Activity:** scoped history and event filters. No secrets.
- **Recycle Bin:** scoped recoverable resources, expiry, restore/purge according to authority.
- **API Docs:** interactive contract, examples, SKILL.md download; do not persist real API keys in docs/browser local storage unnecessarily.
- **Users/Settings:** PBB user/admin workflow, member capability grants, global limits, history/trash settings, usage. Authentication settings leverage PBB, not a separate implementation.

## 19. Security requirements and threat model

Stasharoo is a multi-user data service. Treat every request body, schema name, query, upload, archive, resource slug and API credential as untrusted. A user or agent with one table grant must never gain access to other resources or internal collections by manipulating identifiers or using native endpoints.

Mandatory controls:

1. Central authorisation guard for all routes, file streaming, public access, imports/exports, batch jobs and history. Verify principal, resource identity/type/state, effective permissions and exact target. No client-side-only enforcement. Never use arbitrary collection name from request directly.
2. Native collection/record/file APIs locked down; test bypass attempts through ordinary PBB user tokens, anonymous requests, API keys, expansion, guessed names, native endpoints and internal collection routes. No unrestricted superuser tokens in app clients or responses. Platform superusers/host operators remain outside this app's security boundary.
3. Separate admin flag issuance and ordinary delegation. Test horizontal/vertical privilege escalation, grant union, self-grants, create-only key isolation, cross-resource key management, public link leakage, stale revisions and account disable/removal. Admin keys are highly privileged and can publish/read/delete all application data; protect them accordingly. Human admins must understand independent keys remain active after account departure.
4. Cryptographic key/share token generation and digest storage; constant-time verification where supported; secret redaction; HTTPS via approved Esky/reverse proxy. PBB auth security, session expiry, CSRF protection for cookie-authenticated mutations, safe CORS defaults and same-origin UI. Do not expose tokens to third-party assets.
5. Structured validated query/schema builders, parameterised SQL where needed internally, no SQL/filter injection, identifier injection, arbitrary code execution, stored XSS or untrusted HTML rendering. Escape grid and audit values. Enforce payload depth/size limits.
6. File/ZIP safety, protected native routes, safe HTTP headers and caching, traversal prevention, archive expansion bounds, temporary-file cleanup. Verify permission before serving partial/conditional responses. Public link tokens may be visible to infrastructure logs if not redacted; document and configure reverse proxy accordingly.
7. Atomic DB changes, concurrency checks, staged file/schema operations and failure reconciliation. Fault-inject interrupted writes, cleanup, purge, restore, imports and rotations. Do not silently leave orphan collections or files accessible.
8. Audit retention and privacy: history inherits read for authenticated principals, so grant read only to consumers permitted to see retained historical values. Publication excludes history. This is not an immutable external compliance ledger. No malware scanner or regulatory certification implied.
9. No additional egress or third-party downloads at runtime without explicit administrator/deployment approval. Avoid TLS verification bypass. Validate dependencies, licences and package provenance; no unapproved installation on ambiguous instructions.
10. Hospital deployment requires organisational approval of hosting, access, retention and privacy/security controls; use dummy data in development. No clinical/patient data as an assumed initial use case.

## 20. Operational requirements

- Package and deploy using normal PBB/Esky conventions. Keep development and production separate. No additional container, PostgreSQL, Redis, external S3 service or external job queue.
- Startup migration is idempotent and preserves dynamic user collections and data. Never treat user-generated collections as disposable schema during application upgrades. Test old app release against compatible DB migrations; distinguish Esky code rollback from DB restore. Do not assume rolling back code reverses schema/data migrations.
- Scheduled retention cleanup, orphan reconciliation and optional usage accounting should work with Esky on-demand sleep/cron scheduling. Bounded work per run; recover after missed runs. No reliance on background execution after response if runtime may stop.
- Log structured operational failures, correlation IDs, startup/migration status and cleanup summaries through Esky/PocketBase logs. Redact keys, bearer links, values from sensitive fields and uploaded data. Provide useful admin error states without stack traces.
- Test restore from Esky backups of database, file storage, dynamic collections, counters, grants and history. Stasharoo does not implement an independent full-host backup system. Ensure file staging paths and data directory are covered by the approved backup approach.
- Establish and document practical performance bounds under target host resources; do not promise arbitrary table size, file size or concurrent users. Use native indexes, bounded pagination and efficient bulk writes. Measure overhead of audit storage and high-frequency last-used writes.

## 21. Delivery phases

The agreed V1 is substantial. Treat it as an overall scope ceiling, not an instruction to postpone real use until every item is complete. Release working slices with explicit capability documentation; no placeholder controls advertised as working. Each slice must pass its security and integrity tests before exposure.

### Phase 0 — Feasibility and foundation

Fork/derive from approved PBB baseline; verify Esky deployment, dynamic collections, schema/field mutations and rollback boundaries, native file protection and JS file/streaming support, transaction/audit APIs, archive/XLSX libraries. Establish versioned API and resource/permission model. Confirm package licences and target runtime. Resolve blockers before implementation commitments.

### Phase 1 — Useful core / first internal release

Tables, essential non-file types, basic validation/indexes, owner/shared/member/admin model, scoped/global/create/admin keys with lifecycle, simple grid and core REST operations, atomic bulk/upsert, revisions, audit/deltas from first real write, basic querying, CSV import/export, discovery/OpenAPI and agent skill. Include resource recycle bin and security tests before destructive administration is exposed. Demonstrate Gatemate's read-only integration using synthetic data. History must be stored correctly from the outset even if advanced restoration UI follows in a later phase.

### Phase 2 — Complete structured data experience

Spreadsheet-lite clipboard/keyboard features, full agreed validation and generated fields, XLSX/JSON import/export, advanced aggregates/grouping, destructive schema previews, change feed, field/row/deleted-row/batch rollback, portable table packages without files initially, UI and admin management polish. Test concurrent imports, changes, restoration and schema evolution.

### Phase 3 — File capabilities and complete portability

Buckets, virtual folders, attachment columns, secure downloads/range/cache/ETag/checksum, file limits, bulk upload/ZIP export, package/clone including attachments, and public read/sharing links (including table publication). Implement file staging and reconciliation before production use. Verify structured rollback exclusion of file bytes. No extra storage service.

### Phase 4 — V1 completion and hardening

Global usage/limits, retention/cleanup, all API/UI parity, documentation and skill consistency, performance and concurrency tests, backup/restore and on-demand Esky UAT, end-to-end security review. All agreed V1 features complete or explicitly listed as release blockers. No additional product features in this phase.

Phase sequencing is a suggested implementation plan, not a change to agreed V1 functionality. Do not start feature expansion while the core use case has not shipped.

## 22. Acceptance criteria and UAT

Use automated API/integration tests plus actual Esky deployment UAT. Test as anonymous, standard member, owner, delegated controller, read-only key, create-only key, global key and administrator key/human admin. Use fictional data and isolated test environments; do not run destructive tests against production.

| ID | Acceptance test |
|---|---|
| AC-01 | Single Esky app starts with no external service or egress; PBB login and account management work; core operations survive sleep/wake. |
| AC-02 | A permitted member creates a typed table; a member without capability cannot. Native collection is created and inaccessible through direct normal-user record/schema routes. |
| AC-03 | Table slug/ID and field API identifiers remain stable after display rename, reorder and ownership transfer. Slug conflicts and reserved names are rejected. |
| AC-04 | Owner shares with member using granular grants; Viewer can read but not mutate; Editor can edit but not alter schema; delegated controller cannot grant authority they lack or access unrelated resources. |
| AC-05 | One application key reads two granted resources and writes a third; ungranted resources cannot be listed/read/written by ID, slug, query or native route. |
| AC-06 | Global read key sees existing/future resources; removing an explicit grant does not negate global access; ordinary key cannot grant global permissions. |
| AC-07 | Create-only provisioning key creates a table and bucket (when flags granted), receives six resource grants, gains no unrelated access and lacks delete_resource by default. |
| AC-08 | Key rotation, expiry, disable/re-enable and revocation work; old secret fails; raw secrets never appear in DB audit/logs or later key reads; key remains active after manager account departure/reassignment. |
| AC-09 | Admin key performs application admin operations, but cannot mint/enable another admin key or obtain administrator credentials; cannot access Esky host/PocketBase superuser authority. |
| AC-10 | All agreed column types and validation rules behave consistently in UI/API/import/rollback; generated numbers are unique/non-reused and UUIDs immutable under concurrent creation. |
| AC-11 | Incompatible type conversion, invalid new uniqueness and stale destructive schema preview fail without data loss; column deletion requires confirmation and is audited. |
| AC-12 | Excel clipboard paste edits multiple cells atomically; invalid cell or stale row revision aborts all changes; keyboard navigation and sorting/filtering work. |
| AC-13 | Single create and unguarded PATCH work in one call; guarded PATCH rejects stale revision; changes/audit revisions and values reflect only committed mutations. |
| AC-14 | Concurrent upserts using same unique external key do not create duplicates; bulk mixed changes roll back completely on failure; write grants checked per action. |
| AC-15 | Structured filters, field selection, aggregate, distinct and group queries return correct bounded results; malformed/injected fields and query strings cannot escape resource scope. |
| AC-16 | CSV/XLSX/JSON create-table and append/replace/upsert flows preview errors; leading-zero codes preserved when typed as text; incompatible input does not partly import; export opens in appropriate client. |
| AC-17 | File and bucket upload limits enforced server-side; protected bytes cannot be downloaded via native API, guessed paths, expired links or other-resource credentials. |
| AC-18 | Bucket folder create/move/rename/delete, including nested/empty folders, preserve stable file IDs; collision/traversal/invalid paths rejected; ZIP export preserves logical paths. |
| AC-19 | Standard download GET/HEAD/range/ETag returns correct bytes/status, checksum matches; private/shared links cannot be shared-cache served; active content forced to download. |
| AC-20 | Public table/bucket settings disabled by default; public listing independent of downloads; public callers cannot access history, write, private metadata or trashed resources. |
| AC-21 | Individual file and bucket bearer links are unpredictable, one active per target, expire/revoke/regenerate correctly; token does not leak to app audit/logs; unrelated targets inaccessible. |
| AC-22 | Audit stores only actual changed values for updates; full structured state for create/delete; actor and batch attribution correct; history read inherits authenticated read, grant/key events remain restricted. |
| AC-23 | Field and row rollback create new revisions/events; deleted-row recovery validates current schema; bulk rollback either succeeds completely or fails on conflicts; pruned history returns explicit unavailability. |
| AC-24 | Structured rollback leaves current attachments unchanged, warns about missing history; deleted-row recovery fails if mandatory attachments absent; no historic binary store created. |
| AC-25 | Change feed returns ordered committed events, stable cursor/pagination, no unauthorised data; initial snapshot handoff and expired cursor behaviour tested. |
| AC-26 | Table/bucket recycle immediately blocks normal/public/share access; slug reserved; owner/admin restore returns same identity and valid grants; ordinary key cannot restore/purge; retention purges only expired trashed resources. |
| AC-27 | Resource package round trip preserves schema/data/attachments/folder structure, no grants/keys/public settings/history; malicious archives rejected; failed package import leaves no visible partial resource. |
| AC-28 | Global quotas are unlimited by default; configured caps reject growth safely, allow deletion, include trash/history; usage accurately labels estimates vs exact figures. |
| AC-29 | Schema/file failure injection leaves no live broken references or exposed partial resources; interrupted cleanup/recycle/restore safely reconciles. |
| AC-30 | REST API, UI and generated OpenAPI/SKILL.md agree; all UI operations have corresponding authorised API paths except deliberate human-only credential rules; errors are structured and redacted. |
| AC-31 | Backup and restore through Esky recovers dynamic collections, files, metadata, keys/grants, counters and audit history; no extra service required; documented code-vs-data rollback distinction verified. |
| AC-32 | Synthetic Gatemate integration provisions and imports cost-centre table with scoped setup key, reads manager by code using read-only application key, updates data through UI, and sees current assignment on next lookup. Application key cannot edit schema/rows or read unrelated resources. |

Record test environment, exact PBB/PocketBase/Esky versions, release commit, results, failures, and any limitations. Do not mark a test passed without executing it. Security bypass, unauthorised read/write, data loss, broken atomicity promises and inaccessible recovery are release blockers.

## 23. Explicit exclusions

No workspaces/groups, resource tags/favourites, access requests, extra roles, relationships, joins, formulas, rollups, computed columns, custom expression engine, arbitrary SQL, composite indexes, spreadsheet views/drag-fill/conditional formatting, dashboards, form builder, automation, webhook delivery, live subscriptions, dedicated sync engine, idempotency-key service, MCP server, official client SDKs, external connectors, S3 versioning/ACLs/tagging/bucket creation, mounts, per-file/folder ACLs, external storage, resumable uploads, image transformations, file processing, public writes, password-protected links, multiple named links per target, per-key quotas, billing, scheduled key rotation, historical file binaries, schema rollback, arbitrary table point-in-time rollback or separate full-instance backup system.

No unapproved expansion into Baserow/Nextcloud/MinIO clones. Reconsider additions only after a real user problem is demonstrated and core release is in use.

## 24. Decision register and implementation clarifications

This register captures all 37 decisions plus intermediate revisions. The normative sections above control implementation if abbreviated labels differ.

| Question | Agreed decision |
|---|---|
| 1 | B — User-owned tables, explicit sharing, no workspaces. |
| 2 | B — Granular permissions with presets; combine sharing and API key grants as Control access. |
| 3 | C — Independent named application keys, multiple resource grants. |
| 4 | B — Keys can create resources and receive resource grants; admins have global authority. Later Q33 excludes implicit delete_resource. |
| 5 | B — Granular global API permissions for existing/future resources, admin granted. |
| 6 | A — Native PocketBase collections, controlled API layer. |
| 7 | Essentials plus file attachments; no relationships or formulas. |
| 8 | C — Both independent buckets and table file attachments. |
| 9 | D — Immutable globally unique slugs per resource type plus immutable IDs and editable display name. |
| 10 | B — Virtual folders in buckets, no nested ACLs. |
| 11 | B — Managed keys, optional expiry, rotation, last used, hashed secrets. |
| 12 | B — Spreadsheet-lite editing. |
| 13 | B — CSV/XLSX/JSON, preview, mapping, append/replace/upsert; bucket bulk upload/ZIP. |
| 14 | B — Agent-first API, OpenAPI, interactive docs and SKILL.md. |
| 15 | C — Delta history, field/record/deleted-row/bulk rollback; unlimited history by default. |
| 16 | B — Revisions and pull change feed; API revision optional, UI automatic. |
| 17 | B — Flexible validated schema changes, immutable column API identifiers, destructive confirmation. |
| 18 | B — Recycle bin, 30-day default retention. |
| 19 | B — Optional global limits, unlimited quotas by default, usage reporting. |
| 20 | B plus random file and bucket bearer links — Optional public read, no anonymous writes. |
| 21 | A — One simple revocable/regenerable expiring link per file/bucket. |
| 22 | A — Pull only; no webhooks, zero egress by default. |
| 23 | B — Portable resource packages/clones, no grants/keys/history transfer. |
| 24 | A — Separate Tables/Buckets, simple PBB navigation. |
| 25 | Member and Admin only, granular member creation grants. |
| 26 | A — Designated managing human for independent keys, admin reassignment. |
| 27 | B — Advanced structured querying/aggregation, no SQL/joins. |
| 28 | A plus auto-increment and UUID generated fields. |
| 29 | A — Standard CRUD/bulk/upsert with client-supplied unique key; no extra ingestion engine. |
| 30 | A — Single-column uniqueness/indexes only. |
| 31 | A — Basic native validation, no expression engine. |
| 32 | A plus explicit Administrator API key flag, human-only issuance of admin keys. |
| 33 | C — Separate Delete resource grant, no implicit grant to ordinary provisioning keys. |
| 34 | A — History inherits authenticated Read; access history requires Control access. |
| 35 | A — Direct user sharing, no access requests/discovery of private resources. |
| 36 | B — Standard HTTP file serving, checksum, ranges, caching and safe inline preview. |
| 37 | A (final revision supersedes B) — Structured rollback preserves current attachments, warns, validates required attachments on recovery. |

### Clarifications introduced during consolidation (review before implementation)

The following are implementation decisions or safety defaults not separately voted on. They are included to make the specification executable without leaving ambiguous security behaviour:

- Use `/api/v1` as the versioned API prefix, reserve ambiguous slug/identifier names, and keep API route syntax illustrative until contract is frozen.
- Member resource-creation grants default to deny with an all-three invitation preset, consistent with PBB additive permissions. Earlier discussion mentioned enabling all three by default; either invitation default can be selected without changing the permission model. Do not implement per-user deny overrides.
- Extend human-only admin key issuance to prevent admin keys from obtaining other admin secrets or creating/promoting human administrators. Otherwise the agreed restriction is circumventable. These are deliberate exceptions to API parity; confirm if a truly unrestricted headless administrator is desired instead.
- Use explicit virtual folder records (including empty folders), canonical case-sensitive paths and file-ID-based links; revoke a file's link on content replacement to avoid accidental publication of new bytes. Bucket links include future contents. No folder ACLs.
- Restore a recycled resource's still-valid grants/publication/links; display reactivation warning. Purge removes resource data/history and preserves minimal lifecycle audit only. Sharing links and application keys remain independent of creator account status unless revoked.
- Generated column values are immutable for ordinary writes; preserve valid identities only in controlled recovery/package imports. Explicitly distinguish schema/data rollback from code rollback and protect against stale preview execution.
- Atomicity requirements apply to committed database state; file and DDL operations may require staged compensation and reconciliation. Target-runtime feasibility, numeric safety limits, library selection, file serving behaviour and physical storage accounting are not yet validated. No code or deployment has been performed as part of this specification.
- Implement in phases so the original reference-data use case can ship early; all voted features remain within V1. Do not create new external services to overcome runtime limitations without an explicit architecture decision.

