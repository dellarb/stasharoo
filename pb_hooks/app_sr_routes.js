const a = require(__hooks + "/app_sr_auth.js")
const s = require(__hooks + "/app_sr_schema.js")
const rows = require(__hooks + "/app_sr_rows.js")
const lib = require(__hooks + "/core_lib.js")
function body(e) {
  const b = lib.bodyOf(e)
  if (!b || typeof b !== "object" || Array.isArray(b)) a.fail(422, "Object body required")
  return b
}
function response(e, fn) {
  try {
    e.response.header().set("Cache-Control", "no-store")
    return e.json(200, fn())
  } catch (err) {
    const status = err && err.status
    if (status && status >= 400 && status < 500) return e.json(status, { error: err.message })
    if (status === 500) return e.json(500, { error: "Internal resource error" })
    return e.json(422, { error: "Operation failed validation or persistence" })
  }
}
// Deliver webhook events queued by this request's committed writes. Never throws: the write is done.
function afterCommit(app) {
  try {
    require(__hooks + "/app_sr_outbound.js").flush(app, app.store().get("outbound:req:key"))
  } catch (err) {}
}
function path(e, k) {
  return e.request.pathValue(k)
}
function kind(e) {
  const k = path(e, "kind")
  if (!["tables", "buckets"].includes(k)) a.fail(404, "Resource not found")
  return k
}
function ref(e, app, p, k = kind(e)) {
  return a.resource(app, p, k, path(e, "ref"))
}
function read(e, fn) {
  return response(e, () => fn(e.app, a.principal(e)))
}
// SQLite has one writer. Authenticate, then read and parse the whole request (and anything prepare() does with it)
// before opening the transaction, so a slow upload cannot stall every other write. Permissions are re-checked inside.
// Queue of webhook destinations written by this request; see app_sr_outbound.js flush().
function begin(app) {
  const store = app.store()
  if (store.get("outbound:req:key")) return
  const k = "outbound:req:" + $security.randomString(12)
  store.set("outbound:req:key", k)
  store.set(k, [])
}
function write(e, fn, prepare) {
  return response(e, () => {
    begin(e.app)
    const who = a.principal(e),
      input = body(e),
      extra = prepare ? prepare(input, who) : undefined
    let result
    e.app.runInTransaction((app) => {
      result = fn(app, a.principal(e, app), input, extra)
    })
    // Committed writes that queued webhook events deliver them now, once the lock is released.
    afterCommit(e.app)
    return result
  })
}
function collection(e, op) {
  if (op === "list")
    return read(e, (app, p) => ({
      resources: a
        .list(app, "sr_resources", "kind = {:k} && trashed_at = ''", { k: kind(e) }, "label", 1000)
        .filter((r) => a.effective(app, p, r).length)
        .map((r) => a.describe(app, p, r)),
    }))
  return write(e, (app, p, b) => a.describe(app, p, s.create(app, p, kind(e), b)))
}
function resource(e, op) {
  if (op === "get") return read(e, (app, p) => a.describe(app, p, ref(e, app, p)))
  return write(e, (app, p, b) => {
    const r = ref(e, app, p)
    if (op === "delete") {
      a.requirePerm(app, p, r, "delete_resource")
      if (b.confirm !== r.getString("slug")) a.fail(422, "Confirm using resource slug")
      a.save(app, "sr_resources", { trashed_at: new Date().toISOString() }, r)
      a.event(app, p, r, "resource_trashed", "", {})
      return { id: r.id, trashed: true }
    }
    a.requirePerm(app, p, r, "manage_structure")
    const changes = {}
    if ("name" in b) {
      if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) a.fail(422, "Invalid name")
      changes.label = b.name
    }
    if ("description" in b) changes.description = String(b.description).slice(0, 4000)
    if ("file_config" in b) {
      if (r.getString("kind") !== "buckets") a.fail(422, "Bucket settings only")
      changes.file_config = require(__hooks + "/app_sr_file_meta.js").parse(b.file_config)
    }
    a.save(app, "sr_resources", changes, r)
    a.event(app, p, r, "resource_updated", "", changes)
    return a.describe(app, p, r)
  })
}
function schema(e, op) {
  if (op === "get")
    return read(e, (app, p) => {
      const r = ref(e, app, p, "tables")
      a.requirePerm(app, p, r, "read")
      return { revision: r.getInt("schema_revision"), columns: s.columns(r) }
    })
  return write(e, (app, p, b) => s.add(app, p, ref(e, app, p, "tables"), b))
}
function row(e, op) {
  if (op === "list")
    return read(e, (app, p) => require(__hooks + "/app_sr_query.js").query(e, app, p, ref(e, app, p, "tables")))
  if (op === "get")
    return read(e, (app, p) => {
      const r = ref(e, app, p, "tables")
      a.requirePerm(app, p, r, "read")
      return rows.snapshot(r, rows.rowBy(app, r, path(e, "id")))
    })
  return write(e, (app, p, b) => {
    const r = ref(e, app, p, "tables")
    if (op === "bulk") return rows.bulk(app, p, r, b.operations)
    if (op === "upsert") return rows.upsert(app, p, r, b)
    return rows.mutate(app, p, r, op, path(e, "id"), b)
  })
}
function principalName(app, kind, id) {
  const x = a.byId(app, kind === "key" ? "sr_keys" : "users", id)
  if (!x) return ""
  return kind === "key" ? x.getString("label") : x.getString("full_name") || x.getString("email")
}
function access(e, op) {
  if (op === "get")
    return read(e, (app, p) => {
      const r = ref(e, app, p)
      a.requirePerm(app, p, r, "control_access")
      return {
        owner: { id: r.getString("owner"), name: principalName(app, "user", r.getString("owner")) },
        grants: a
          .list(app, "sr_grants", "resource = {:r}", { r: r.id }, "", 1000)
          .map((g) => ({
            kind: g.getString("principal_kind"),
            id: g.getString("principal_id"),
            name: principalName(app, g.getString("principal_kind"), g.getString("principal_id")),
            permissions: a.json(g, "permissions", []),
          })),
      }
    })
  return write(e, (app, p, b) => {
    const r = ref(e, app, p),
      have = a.requirePerm(app, p, r, "control_access")
    if (p.kind === "key" && !p.admin) a.fail(403, "Human controller or admin key required")
    const target = path(e, "principal"),
      k = path(e, "principal_kind")
    if (!["user", "key"].includes(k) || target === p.id) a.fail(422, "Invalid grant target")
    if (k === "user") a.owner(app, target)
    else if (!a.byId(app, "sr_keys", target)) a.fail(404, "Key not found")
    const perms = op === "delete" ? [] : a.permissions(b.permissions)
    if (perms.some((x) => !have.includes(x))) a.fail(403, "Cannot delegate permission")
    a.grant(app, r, k, target, perms)
    a.event(app, p, r, "access_changed", "", { kind: k, id: target, permissions: perms })
    return { permissions: perms }
  })
}
function keys(e, op) {
  if (op === "list")
    return read(e, (app, p) => {
      if (p.kind === "key" && !p.admin) a.fail(403, "Key management not permitted")
      return {
        keys: a
          .list(app, "sr_keys", p.admin ? "id != ''" : "manager = {:id}", p.admin ? {} : { id: p.id }, "label", 1000)
          .map(a.keyInfo),
      }
    })
  return write(e, (app, p, b) => {
    if (p.kind === "key" && !p.admin) a.fail(403, "Key management not permitted")
    if (op === "create") {
      a.provision(p, "keys")
      const options = a.keyOptions(p, b)
      if (!options.label) a.fail(422, "Name required")
      const manager = a.owner(app, p.admin && b.manager ? b.manager : p.manager),
        secret = a.secret()
      const k = a.save(
        app,
        "sr_keys",
        Object.assign(
          {
            manager,
            digest: $security.sha256(secret),
            enabled: true,
            administrator: false,
            global_grants: {},
            provision: [],
          },
          options,
        ),
      )
      return Object.assign(a.keyInfo(k), { token: "srk_" + k.id + "." + secret })
    }
    const k = a.byId(app, "sr_keys", path(e, "id"))
    a.keyAccess(p, k)
    if (op === "rotate") {
      const secret = a.secret()
      a.save(app, "sr_keys", { digest: $security.sha256(secret) }, k)
      return Object.assign(a.keyInfo(k), { token: "srk_" + k.id + "." + secret })
    }
    if (op === "s3") {
      const secret = a.secret().slice(0, 40)
      a.save(app, "sr_keys", { s3_secret: a.seal(secret) }, k)
      lib.audit(app, null, { id: k.id, email: "" }, "stasharoo_s3_credentials_issued", p.kind + ":" + p.id)
      return Object.assign(a.keyInfo(k), { access_key_id: k.id, secret_access_key: secret })
    }
    if (op === "s3_revoke") {
      a.save(app, "sr_keys", { s3_secret: "" }, k)
      lib.audit(app, null, { id: k.id, email: "" }, "stasharoo_s3_credentials_revoked", p.kind + ":" + p.id)
      return a.keyInfo(k)
    }
    if (op === "delete") {
      a.save(app, "sr_keys", { enabled: false, s3_secret: "", digest: $security.sha256(a.secret()) }, k)
      return a.keyInfo(k)
    }
    const options = a.keyOptions(p, b)
    if ("manager" in b) {
      if (!p.admin) a.fail(403, "Admin required")
      options.manager = a.owner(app, b.manager)
    }
    a.save(app, "sr_keys", options, k)
    return a.keyInfo(k)
  })
}
function history(e, byRow = false) {
  return read(e, (app, p) => {
    const r = ref(e, app, p, byRow ? "tables" : kind(e)),
      have = a.requirePerm(app, p, r, "read"),
      q = e.request.url.query(),
      after = Number(q.get("after") || 0)
    if (!Number.isSafeInteger(after) || after < 0) a.fail(422, "Invalid cursor")
    const desc = q.get("order") === "desc"
    const floor = a.first(app, "sr_counters", "counter_key = {:k}", { k: "history_floor:" + r.id })
    if (!desc && after && floor && after < floor.getInt("value"))
      a.fail(409, "History cursor expired; resynchronise current state")
    let filter = "resource = {:r} && cursor " + (desc ? (after ? "<" : ">") : ">") + " {:after}",
      params = { r: r.id, after }
    if (byRow) {
      filter += " && record_id = {:i}"
      params.i = path(e, "id")
    }
    if (!have.includes("control_access"))
      filter +=
        " && operation != 'access_changed' && operation != 'share_issued' && operation != 'share_revoked' && operation != 'publication_changed'"
    const events = a.list(app, "sr_events", filter, params, desc ? "-cursor" : "cursor", 101),
      out = events
        .slice(0, 100)
        .map((ev) => ({
          id: ev.id,
          cursor: ev.getInt("cursor"),
          actor: ev.getString("actor"),
          actor_name: a.actorName(app, ev.getString("actor")),
          operation: ev.getString("operation"),
          record_id: ev.getString("record_id"),
          batch: ev.getString("batch"),
          created: ev.getString("created"),
          delta: a.json(ev, "delta", {}),
        }))
    return { events: out, next_cursor: out.length ? out[out.length - 1].cursor : after, has_more: events.length > 100 }
  })
}
function recycle(e, op) {
  if (op === "list")
    return read(e, (app, p) => ({
      resources: a
        .list(app, "sr_resources", "trashed_at != ''", {}, "-trashed_at", 1000)
        .filter((r) => a.humanOwner(p, r))
        .map((r) => a.describe(app, p, r)),
    }))
  return write(e, (app, p, b) => {
    const r = a.byId(app, "sr_resources", path(e, "id"))
    if (!r || !r.getString("trashed_at") || !a.humanOwner(p, r)) a.fail(404, "Resource not found")
    if (b.confirm !== r.getString("slug")) a.fail(422, "Confirm using slug")
    if (op === "restore") {
      a.owner(app, r.getString("owner"))
      a.save(app, "sr_resources", { trashed_at: "" }, r)
      a.event(app, p, r, "resource_restored", "", {})
      return a.describe(app, p, r)
    }
    a.fail(501, "Permanent purge is not enabled pending filesystem recovery testing")
  })
}
function users(e) {
  return read(e, (app, p) => {
    if (p.kind === "key" && !p.admin) a.fail(403, "User lookup not permitted")
    const q = String(e.request.url.query().get("q") || "")
    if (!p.admin && q.length < 3) return { users: [] }
    return {
      users: a
        .list(
          app,
          "users",
          "suspended = false && deleted_at = '' && (email ~ {:q} || full_name ~ {:q})",
          { q },
          "full_name",
          30,
        )
        .map((u) => ({ id: u.id, email: u.getString("email"), name: u.getString("full_name") })),
    }
  })
}
module.exports = {
  begin,
  afterCommit,
  response,
  read,
  write,
  body,
  path,
  kind,
  ref,
  collection,
  resource,
  schema,
  row,
  access,
  keys,
  history,
  recycle,
  users,
}
