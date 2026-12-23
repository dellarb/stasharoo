const authSchemes = [{ apiKey: [] }, { userToken: [] }]
const routes = [
  ["GET", "/me", "Principal discovery"],
  ["GET", "/tables", "List tables"],
  ["POST", "/tables", "Create table"],
  ["GET", "/buckets", "List buckets"],
  ["POST", "/buckets", "Create bucket"],
  ["GET", "/{kind}/{ref}", "Resource metadata"],
  ["PATCH", "/{kind}/{ref}", "Update resource"],
  ["DELETE", "/{kind}/{ref}", "Recycle resource"],
  ["GET", "/tables/{ref}/schema", "Read column definitions"],
  ["POST", "/tables/{ref}/columns", "Add column"],
  ["POST", "/tables/{ref}/schema/preview", "Preview schema change"],
  ["PATCH", "/tables/{ref}/columns/{field}", "Update column"],
  ["DELETE", "/tables/{ref}/columns/{field}", "Delete column"],
  ["GET", "/tables/{ref}/rows", "Query rows"],
  ["POST", "/tables/{ref}/rows", "Create row"],
  ["GET", "/tables/{ref}/rows/{id}", "Read row"],
  ["PATCH", "/tables/{ref}/rows/{id}", "Update row"],
  ["DELETE", "/tables/{ref}/rows/{id}", "Delete row"],
  ["POST", "/tables/{ref}/rows/bulk", "Atomic batch"],
  ["POST", "/tables/{ref}/rows/upsert", "Atomic upsert"],
  ["GET", "/tables/{ref}/aggregate", "Aggregate query"],
  ["GET", "/buckets/{ref}/files", "List files"],
  ["POST", "/buckets/{ref}/files", "Upload file", "multipart"],
  ["POST", "/buckets/{ref}/folders", "Create folder"],
  ["GET", "/buckets/{ref}/files/{id}", "File metadata"],
  ["PATCH", "/buckets/{ref}/files/{id}", "Move or rename file/folder"],
  ["DELETE", "/buckets/{ref}/files/{id}", "Delete file or empty folder"],
  ["PUT", "/buckets/{ref}/files/{id}/content", "Replace file", "multipart"],
  ["GET", "/buckets/{ref}/files/{id}/content", "Download file", "binary"],
  ["HEAD", "/buckets/{ref}/files/{id}/content", "File headers"],
  ["GET", "/buckets/{ref}/content/{path}", "Download by logical path", "binary"],
  ["POST", "/tables/{ref}/rows/{id}/attachments/{field}", "Upload attachments", "multipart"],
  ["GET", "/tables/{ref}/rows/{id}/attachments/{field}/{file}", "Download attachment", "binary"],
  ["DELETE", "/tables/{ref}/rows/{id}/attachments/{field}/{file}", "Delete attachment"],
  ["GET", "/{kind}/{ref}/access", "List explicit grants"],
  ["PUT", "/{kind}/{ref}/access/{principal_kind}/{principal}", "Set grant"],
  ["DELETE", "/{kind}/{ref}/access/{principal_kind}/{principal}", "Revoke grant"],
  ["PUT", "/{kind}/{ref}/owner", "Transfer ownership"],
  ["PUT", "/{kind}/{ref}/publication", "Set public access"],
  ["POST", "/{kind}/{ref}/share-links", "Issue or regenerate share link"],
  ["DELETE", "/{kind}/{ref}/share-links", "Revoke share link"],
  ["GET", "/keys", "List managed keys"],
  ["POST", "/keys", "Create key"],
  ["PATCH", "/keys/{id}", "Update key"],
  ["DELETE", "/keys/{id}", "Revoke key"],
  ["POST", "/keys/{id}/rotate", "Rotate secret"],
  ["POST", "/keys/{id}/s3", "Issue or rotate S3 credentials (access_key_id, secret_access_key)"],
  ["DELETE", "/keys/{id}/s3", "Revoke S3 credentials"],
  ["GET", "/users", "Find users"],
  ["GET", "/inbound", "List inbound webhook sources"],
  ["POST", "/inbound", "Create source (secret shown once)"],
  ["GET", "/inbound/tables", "Tables compatible with capture"],
  ["POST", "/inbound/preview", "Preview schema additions"],
  ["PATCH", "/inbound/{id}", "Update name, mapping, pause, failure logging"],
  ["DELETE", "/inbound/{id}", "Delete source"],
  ["POST", "/inbound/{id}/rotate", "Rotate source secret or switch auth mode"],
  ["GET", "/outbound", "List outbound destinations"],
  ["POST", "/outbound", "Create webhook or poll-feed destination"],
  ["PATCH", "/outbound/{id}", "Update destination, pause, clear failures"],
  ["DELETE", "/outbound/{id}", "Delete destination"],
  ["POST", "/outbound/{id}/replay", "Retry a webhook's failed events"],
  ["POST", "/outbound/{id}/receivers", "Add poll-feed receiver key (shown once; poll feeds are experimental)"],
  ["DELETE", "/outbound/{id}/receivers/{key}", "Revoke receiver key"],
  ["GET", "/{kind}/{ref}/history", "Resource history"],
  ["GET", "/{kind}/{ref}/changes", "Change feed"],
  ["GET", "/tables/{ref}/rows/{id}/history", "Row history"],
  ["POST", "/tables/{ref}/rollback/preview", "Preview rollback"],
  ["POST", "/tables/{ref}/rollback", "Apply confirmed rollback"],
  ["GET", "/activity", "Scoped activity"],
  ["POST", "/imports/inspect", "Inspect CSV/JSON/XLSX"],
  ["POST", "/tables/{ref}/imports/inspect", "Inspect import for existing table"],
  ["POST", "/tables/import", "Create table from import"],
  ["POST", "/tables/{ref}/imports/preview", "Validate import"],
  ["POST", "/tables/{ref}/imports", "Apply import"],
  ["GET", "/tables/{ref}/exports", "Export data"],
  ["GET", "/buckets/{ref}/exports", "Bucket ZIP", "binary"],
  ["GET", "/{kind}/{ref}/package", "Resource ZIP", "binary"],
  ["POST", "/packages/import", "Import private resource ZIP", "multipart"],
  ["POST", "/{kind}/{ref}/clone", "Clone private resource"],
  ["GET", "/recycle-bin", "List recoverable resources"],
  ["POST", "/recycle-bin/{id}/restore", "Restore resource"],
  ["DELETE", "/recycle-bin/{id}", "Permanently purge"],
  ["GET", "/admin/settings", "Global settings"],
  ["PATCH", "/admin/settings", "Update settings"],
  ["GET", "/admin/usage", "Storage usage"],
]
const P = ["read", "create", "update", "delete", "manage_structure", "control_access", "delete_resource"],
  obj = { type: "object", additionalProperties: true },
  str = { type: "string" },
  boolean = { type: "boolean" },
  integer = { type: "integer" }
const schema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false })
const arr = (items) => ({ type: "array", items })
const col = schema(
  {
    key: str,
    label: str,
    type: {
      type: "string",
      enum: [
        "text",
        "long_text",
        "integer",
        "decimal",
        "boolean",
        "date",
        "datetime",
        "email",
        "url",
        "single_select",
        "multiple_select",
        "json",
        "file",
      ],
    },
    required: boolean,
    unique: boolean,
    indexed: boolean,
    generated: { type: "string", enum: ["increment", "uuid"] },
    values: arr(str),
    default: {},
    min: { type: "number" },
    max: { type: "number" },
    max_size: integer,
    max_files: integer,
    mime_types: arr(str),
  },
  ["type"],
)
const bodies = {
  "POST /tables": schema({ slug: str, name: str, description: str, owner: str, columns: arr(col) }, ["name"]),
  "POST /buckets": schema({ slug: str, name: str, description: str, owner: str, file_config: obj }, ["name"]),
  "POST /tables/{ref}/columns": col,
  "POST /tables/{ref}/schema/preview": schema(
    { operation: { type: "string", enum: ["update", "delete"] }, field: str, changes: obj },
    ["operation", "field"],
  ),
  "PATCH /tables/{ref}/columns/{field}": schema({ changes: obj, confirmation: str }, ["changes"]),
  "DELETE /tables/{ref}/columns/{field}": schema({ confirmation: str }, ["confirmation"]),
  "DELETE /{kind}/{ref}": schema({ confirm: str }, ["confirm"]),
  "POST /tables/{ref}/rows/bulk": schema(
    {
      operations: arr(
        schema({ operation: { type: "string", enum: ["create", "update", "delete"] }, id: str, data: obj }, [
          "operation",
        ]),
      ),
    },
    ["operations"],
  ),
  "POST /tables/{ref}/rows/upsert": schema({ match_by: str, rows: arr(obj) }, ["match_by", "rows"]),
  "PUT /{kind}/{ref}/access/{principal_kind}/{principal}": schema({ permissions: arr({ type: "string", enum: P }) }, [
    "permissions",
  ]),
  "PUT /{kind}/{ref}/publication": schema(
    { public_read: boolean, public_list: boolean, public_cache_seconds: integer, confirm: str },
    ["public_read", "confirm"],
  ),
  "POST /{kind}/{ref}/share-links": schema({ file_id: str, record_id: str, field: str, expires: str }),
  "POST /keys": schema(
    {
      name: str,
      manager: str,
      enabled: boolean,
      administrator: boolean,
      expires: str,
      global: obj,
      provision: arr(str),
    },
    ["name"],
  ),
  "POST /{kind}/{ref}/clone": schema({ slug: str, name: str }, []),
  "POST /recycle-bin/{id}/restore": schema({ confirm: str }, ["confirm"]),
  "DELETE /recycle-bin/{id}": schema({ confirm: str }, ["confirm"]),
  "POST /buckets/{ref}/folders": schema({ path: str, description: str }, ["path"]),
  "POST /tables/{ref}/rows": obj,
  "PATCH /tables/{ref}/rows/{id}": { type: "object", properties: { _revision: integer }, additionalProperties: true },
  "PATCH /{kind}/{ref}": schema({ name: str, description: str, file_config: obj }),
  "PUT /{kind}/{ref}/owner": schema({ owner: str, confirm: str }, ["owner", "confirm"]),
  "PATCH /keys/{id}": schema({
    name: str,
    manager: str,
    enabled: boolean,
    administrator: boolean,
    expires: str,
    global: obj,
    provision: arr(str),
  }),
  "PATCH /buckets/{ref}/files/{id}": schema({ path: str, description: str, _revision: integer }),
  "POST /tables/{ref}/rollback/preview": schema(
    {
      mode: { type: "string", enum: ["event", "field", "version", "deleted", "batch"] },
      event_id: str,
      record_id: str,
      field_id: str,
      batch: str,
    },
    ["mode"],
  ),
  "POST /tables/{ref}/rollback": schema(
    {
      mode: { type: "string", enum: ["event", "field", "version", "deleted", "batch"] },
      event_id: str,
      record_id: str,
      field_id: str,
      batch: str,
      confirmation: str,
    },
    ["mode", "confirmation"],
  ),
}
const ref = (name) => ({ $ref: "#/components/schemas/" + name })
const shape = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: true,
})
const models = {
  Error: { type: "object", properties: { error: str, code: str, message: str, request_id: str } },
  Principal: shape({ kind: str, id: str, admin: boolean, provision: arr(str) }),
  Resource: shape({
    id: str,
    kind: str,
    slug: str,
    name: str,
    description: str,
    owner: str,
    schema_revision: integer,
    permissions: arr(str),
    public_read: boolean,
    public_list: boolean,
  }),
  Column: shape({ id: str, key: str, label: str, type: str, required: boolean, unique: boolean }),
  Row: shape({ id: str, _revision: integer }),
  RowPage: shape({ page: integer, limit: integer, total: integer, has_more: boolean, rows: arr(ref("Row")) }),
  File: shape({
    id: str,
    path: str,
    folder: boolean,
    byte_size: integer,
    mime_type: str,
    sha256: str,
    _revision: integer,
  }),
  Key: shape({
    id: str,
    name: str,
    manager: str,
    enabled: boolean,
    administrator: boolean,
    expires: str,
    last_used: str,
    s3: boolean,
  }),
  Event: shape({
    id: str,
    cursor: integer,
    actor: str,
    actor_name: str,
    operation: str,
    record_id: str,
    batch: str,
    created: str,
    delta: obj,
  }),
  EventPage: shape({ events: arr(ref("Event")), next_cursor: integer, has_more: boolean }),
}
const responses = {
  "GET /me": ref("Principal"),
  "GET /tables": shape({ resources: arr(ref("Resource")) }),
  "GET /buckets": shape({ resources: arr(ref("Resource")) }),
  "POST /tables": ref("Resource"),
  "POST /buckets": ref("Resource"),
  "GET /{kind}/{ref}": ref("Resource"),
  "PATCH /{kind}/{ref}": ref("Resource"),
  "GET /tables/{ref}/schema": shape({ revision: integer, columns: arr(ref("Column")) }),
  "POST /tables/{ref}/columns": ref("Column"),
  "GET /tables/{ref}/rows": ref("RowPage"),
  "POST /tables/{ref}/rows": ref("Row"),
  "GET /tables/{ref}/rows/{id}": ref("Row"),
  "PATCH /tables/{ref}/rows/{id}": ref("Row"),
  "POST /tables/{ref}/rows/bulk": shape({ batch: str, rows: arr(ref("Row")) }),
  "POST /tables/{ref}/rows/upsert": shape({ batch: str, rows: arr(ref("Row")) }),
  "GET /tables/{ref}/aggregate": shape({ groups: arr(obj), matched: integer }),
  "GET /buckets/{ref}/files": shape({ files: arr(ref("File")), has_more: boolean, page: integer, limit: integer }),
  "POST /buckets/{ref}/files": ref("File"),
  "GET /buckets/{ref}/files/{id}": ref("File"),
  "PATCH /buckets/{ref}/files/{id}": ref("File"),
  "GET /keys": shape({ keys: arr(ref("Key")) }),
  "POST /keys": ref("Key"),
  "PATCH /keys/{id}": ref("Key"),
  "GET /{kind}/{ref}/history": ref("EventPage"),
  "GET /{kind}/{ref}/changes": ref("EventPage"),
  "GET /tables/{ref}/rows/{id}/history": ref("EventPage"),
}
function contract() {
  const paths = {}
  for (const [method, path, summary, format] of routes) {
    const params = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: m[1] === "kind" ? { type: "string", enum: ["tables", "buckets"] } : str,
    }))
    if (method === "GET" && path === "/tables/{ref}/rows")
      params.push(
        ...["query", "filter", "sort", "fields", "page", "limit"].map((name) => ({ name, in: "query", schema: str })),
      )
    if (path.endsWith("/aggregate")) params.push({ name: "query", in: "query", schema: str })
    if (path.endsWith("/exports") && path.startsWith("/tables"))
      params.push({ name: "format", in: "query", schema: { type: "string", enum: ["json", "csv", "xlsx"] } })
    if (path.endsWith("/history") || path.endsWith("/changes") || path === "/activity")
      params.push(
        { name: "after", in: "query", schema: integer },
        { name: "order", in: "query", schema: { type: "string", enum: ["asc", "desc"] } },
      )
    const op = {
      summary,
      operationId: (method + "_" + path).replace(/[^A-Za-z0-9_]+/g, "_"),
      security: authSchemes,
      parameters: params,
      responses: {
        200: {
          description: "Successful response",
          content:
            format === "binary"
              ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
              : { "application/json": { schema: responses[method + " " + path] || obj } },
        },
      },
    }
    for (const status of [401, 403, 404, 409, 413, 422, 429, 500])
      op.responses[status] = {
        description: "Request rejected",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      }
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
      const json = bodies[method + " " + path] || obj
      op.requestBody = { required: !["DELETE"].includes(method), content: { "application/json": { schema: json } } }
      if (format === "multipart" || /imports|\/import$/.test(path))
        op.requestBody.content["multipart/form-data"] = {
          schema: {
            type: "object",
            properties: {
              file: { type: "string", format: "binary" },
              path: str,
              slug: str,
              name: str,
              format: str,
              mode: str,
              sheet: str,
              mapping: str,
              columns: str,
              confirmation: str,
            },
            additionalProperties: true,
          },
        }
      if (format === "multipart") delete op.requestBody.content["application/json"]
    }
    const key = "/api/v1" + path
    if (!paths[key]) paths[key] = {}
    paths[key][method.toLowerCase()] = op
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Stasharoo",
      version: "0.0.1-dev",
      description: "Development contract. Row columns are dynamic: read them from the schema endpoint.",
    },
    servers: [{ url: "/" }],
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "apiKey", in: "header", name: "X-Stasharoo-Key" },
        userToken: { type: "apiKey", in: "header", name: "Authorization" },
      },
      schemas: models,
    },
  }
}
function skill() {
  return [
    "---",
    "name: stasharoo",
    "description: Provision and operate Stasharoo tables and buckets with a scoped API key.",
    "---",
    "",
    "# Stasharoo",
    "",
    "Send API keys in the X-Stasharoo-Key header. Never log or store credentials in row data. GET /api/v1/me and GET /openapi.json first. All API paths below have /api/v1 prefix.",
    "",
    "## Inbound webhooks",
    "Senders POST JSON (max 256 KiB) to /inbound/v1/{source} with the source secret in the X-Stasharoo-Inbound-Key header, or to /inbound/v1/{source}/{secret} for secret-URL sources. Rows land in an ordinary table: full JSON in payload, plus source and received_at; optional mappings copy values into existing typed columns and never create columns. Idempotency-Key makes retries safe per source (same payload returns the original id, different payload 409). Set up sources with POST /api/v1/inbound; the secret is returned once.",
    "",
    "## Outbound webhooks",
    'POST /outbound with {kind:"webhook",name,table,events:["row_added","row_updated"],fields:[...],url,token?} sends each committed eligible row change to your HTTPS endpoint as JSON {id,type,table,row_id,revision,time,data?}. data holds only the allowlisted fields, as they were at that revision; with no allowlist it is omitted. Delivery is attempted once the write has committed, before its response is returned (up to three events per write, in order; a failure holds later events for the next write): the write itself always succeeds. Deliveries are at-least-once: dedupe on id (also sent as Idempotency-Key). A 2xx acknowledges; a failure is retried by the next write to the same destination, and after 3 failed attempts the event is kept as failed (at most 500) until replayed with POST /outbound/{id}/replay. Redirects are not followed and private or internal addresses are refused.',
    "",
    'Poll feeds (kind "feed", experimental) need no inbound port on the receiver. POST /outbound/{id}/receivers gives each receiver its own feed-only key (srf_…, shown once). The receiver calls GET /outbound/v1/feed with header X-Stasharoo-Feed-Key. First request: start=live (default; only events from now) or start=catch_up (oldest retained event). Then send checkpoint=<the checkpoint you last processed> and optional wait (0–25 s, default 20) and limit (≤200). The response is {events,checkpoint,has_more}; store the new checkpoint only after processing the events. Repeats replay the same events with the same ids. 410 checkpoint_expired means events were removed (kept at most 24 hours and 5000 events per feed): restart with start=catch_up or start=live and accept the gap. 429 means too many waiting requests; retry after Retry-After. Example: curl -H "X-Stasharoo-Feed-Key: $KEY" "$BASE/outbound/v1/feed?checkpoint=$CP".',
    "",
    "## Table workflow",
    "POST /tables with name and columns [{label,type,unique,required}]. slug and column key are optional: when omitted they are derived from name and label (lowercase, hyphens for slugs, underscores for keys, de-duplicated). Slugs and keys are immutable once created, so send them explicitly if you need a specific one. GET /tables/{ref}/schema before writing. POST /tables/{ref}/rows/upsert with {match_by,rows}; use a unique client-supplied identifier for repeatable ingestion. PATCH a row with supplied fields and optional _revision. 409 means re-read and reconcile; do not blindly retry. Use bulk operations for atomic batches.",
    "",
    "## History and undo",
    'GET /tables/{ref}/history returns oldest first from after=<cursor>; add order=desc for newest first (then after pages backwards). To undo one change, POST /tables/{ref}/rollback/preview with {mode:"event",event_id}, then POST /tables/{ref}/rollback with the same body plus confirmation.',
    "",
    "## Filters",
    "GET /tables/{ref}/rows?filter=code.eq.4100 or URL-encode query JSON {filter:{and:[{field,op,value}]},sort,fields,page,limit}. Operators eq,ne,gt,ge,lt,le,contains,starts_with; aggregate query adds metrics [{op,field,as}] and group_by. Bounds: 500/page. Aggregates accept up to 10,000 matching rows and 500 groups; exports up to 50,000.",
    "",
    "## Permissions and destructive operations",
    "A resource grants read/create/update/delete/manage_structure/control_access/delete_resource independently. Standard keys cannot issue keys or grants. Admin keys cannot mint other admin keys. Recycle and purge require slug confirmation; schema changes and rollback require current preview confirmation. Public/share reads never grant history or mutation rights. History read can expose deleted values. Share tokens are transferable credentials; never log them.",
    "",
    "## Files, imports and backups",
    "Use multipart file uploads; buckets have canonical paths and immutable file IDs. XLSX/CSV/JSON imports validate before commit; replace needs confirmation. Imports accept up to 5,000 rows. Number and boolean columns have no empty state: a blank is stored as 0 or false. Dates are YYYY-MM-DD. ZIP packages and clone create new private resources; no keys, grants, or history are exported. Packages and clones hold up to 5,000 records. Archive limits: 8 MiB compressed, 16 MiB expanded, 1,000 entries; individual uploads bounded by global/bucket/column limits. Esky backup is full instance recovery. Structured rollback leaves current attachments untouched.",
    "",
    "## Route catalogue",
    ...routes.map((r) => "- " + r[0] + " /api/v1" + r[1] + " — " + r[2]),
    "",
    "This is a development build. Validate in a synthetic environment before use.",
  ].join("\n")
}
module.exports = { routes, contract, skill }
