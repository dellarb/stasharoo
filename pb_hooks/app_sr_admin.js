const a = require(__hooks + "/app_sr_auth.js"),
  lib = require(__hooks + "/core_lib.js"),
  rt = require(__hooks + "/app_sr_routes.js")
const MAX_FILE = 1073741824
// One bucket file/object ceiling for REST and S3. Table attachments and archive imports keep a fixed 20 MiB cap.
const ATTACHMENT_MAX = 20971520
const defaults = {
  max_file_bytes: 268435456,
  max_tables_per_user: 0,
  max_buckets_per_user: 0,
  storage_limit_bytes: 0,
  history_days: 0,
  recycle_days: 30,
  s3_enabled: 0,
  s3_root_endpoint: 0,
}
function settings(app) {
  const saved = lib.getMeta(app, "stasharoo_settings") || {},
    out = { ...defaults }
  for (const k of Object.keys(defaults)) if (k in saved) out[k] = saved[k]
  return out
}
function requireAdmin(p) {
  if (!p.admin) a.fail(403, "Administrator required")
}
function size(app) {
  const fs = app.newFilesystem()
  let total = 0
  try {
    for (const f of fs.list("")) {
      total += Number(f.size) || 0
    }
  } finally {
    fs.close()
  }
  let db = 0
  for (const n of ["data.db", "data.db-wal", "data.db-shm", "auxiliary.db", "auxiliary.db-wal", "auxiliary.db-shm"]) {
    try {
      db += $os.stat(app.dataDir() + "/" + n).size()
    } catch {}
  }
  return {
    database_bytes: db,
    file_bytes: total,
    total_bytes: db + total,
    accounting:
      "Observed DB/WAL/shared overhead and native file sizes; excludes external backups and temporary files. Not a strict disk quota.",
  }
}
function enforceCreate(app, kind, owner) {
  const cfg = settings(app),
    limit = cfg["max_" + kind + "_per_user"]
  if (
    limit &&
    a.list(app, "sr_resources", "kind = {:k} && owner = {:u}", { k: kind, u: owner }, "", limit).length >= limit
  )
    a.fail(409, "Resource count limit reached (including trash)")
  enforceGrowth(app, 65536)
}
function enforceGrowth(app, bytes) {
  const cap = settings(app).storage_limit_bytes
  if (cap) {
    const current = size(app).total_bytes,
      reserve = Math.max(65536, Math.ceil(bytes * 2))
    if (current + reserve > cap) a.fail(409, "Storage quota would be exceeded")
  }
}
// Keep archive imports and table attachments on their previous limit.
function uploadLimit() {
  return ATTACHMENT_MAX
}
function objectLimit(app, r) {
  return Math.min(settings(app).max_file_bytes, a.json(r, "file_config", {}).max_size || Infinity)
}

function purge(app, p, r) {
  if (!r || !r.getString("trashed_at") || !a.humanOwner(p, r)) a.fail(404, "Resource not found")
  const c = a.backing(app, r)
  // PocketBase handles native file cleanup when deleting collections. The
  // integration tests must validate filesystem/transaction failure recovery.
  app.delete(c)
  for (const d of a.list(app, "sr_outbound", "resource = {:r}", { r: r.id }))
    require(__hooks + "/app_sr_outbound.js").remove(app, d)
  // History can be large: delete it in one statement instead of loading every record.
  app.db().newQuery("DELETE FROM sr_events WHERE resource = {:r}").bind({ r: r.id }).execute()
  for (const name of ["sr_grants", "sr_shares", "sr_inbound"]) {
    for (const row of a.list(app, name, "resource = {:r}", { r: r.id })) app.delete(row)
  }
  for (const row of a.list(app, "sr_counters", "counter_key ~ {:k}", { k: r.id })) {
    const k = row.getString("counter_key")
    if (k.startsWith("retired:" + r.id + ":") || k.startsWith("sequence:" + r.id + ":")) app.delete(row)
  }
  lib.audit(
    app,
    null,
    { id: r.id, email: "" },
    "stasharoo_resource_purged",
    p.kind + ":" + p.id + " " + r.getString("kind"),
  )
  app.delete(r)
  return { purged: true, id: r.id }
}
function route(e, op) {
  if (op === "settings")
    return rt.read(e, (app, p) => {
      requireAdmin(p)
      return settings(app)
    })
  if (op === "usage")
    return rt.read(e, (app, p) => {
      requireAdmin(p)
      const totals = size(app),
        rs = a.list(app, "sr_resources", "id != ''", {}, "label", 1001)
      if (rs.length > 1000) a.fail(413, "Usage resource count exceeds safe limit")
      const fs = app.newFilesystem()
      try {
        const resources = rs.map((r) => {
          const c = a.backing(app, r),
            objects = fs.list(c.id + "/")
          let files = 0
          for (const o of objects) files += Number(o.size) || 0
          const count = app.countRecords(c.id)
          return {
            id: r.id,
            kind: r.getString("kind"),
            name: r.getString("label"),
            trashed: !!r.getString("trashed_at"),
            records: count,
            file_bytes: files,
          }
        })
        return {
          ...totals,
          resources,
          audit_events: app.countRecords("sr_events"),
          trash_file_bytes: resources.filter((r) => r.trashed).reduce((n, r) => n + r.file_bytes, 0),
        }
      } finally {
        fs.close()
      }
    })
  return rt.write(e, (app, p, b) => {
    if (op === "purge") {
      const r = a.byId(app, "sr_resources", rt.path(e, "id"))
      if (!r || !a.humanOwner(p, r)) a.fail(404, "Resource not found")
      if (b.confirm !== r.getString("slug")) a.fail(422, "Confirm using slug")
      return purge(app, p, r)
    }
    requireAdmin(p)
    const cfg = settings(app)
    for (const [k, value] of Object.entries(b)) {
      if (!Number.isSafeInteger(value) || value < 0) a.fail(422, "Invalid setting: " + k)
      if (!Object.prototype.hasOwnProperty.call(defaults, k)) a.fail(422, "Invalid setting: " + k)
      if (k === "max_file_bytes" && (value < 1 || value > MAX_FILE)) a.fail(422, "Invalid file size limit")
      if ((k === "s3_enabled" || k === "s3_root_endpoint") && value > 1) a.fail(422, k + " must be 0 or 1")
      if (k.endsWith("_days") && value > 36500) a.fail(422, "Retention exceeds limit")
      cfg[k] = value
    }
    lib.setMeta(app, "stasharoo_settings", cfg)
    lib.audit(app, null, { id: "stasharoo_settings", email: "" }, "stasharoo_settings_changed", p.kind + ":" + p.id)
    return cfg
  })
}
function cleanup(app) {
  const cfg = settings(app),
    now = Date.now(),
    p = { kind: "system", id: "retention", admin: true }
  if (cfg.recycle_days > 0) {
    const cutoff = new Date(now - cfg.recycle_days * 86400000).toISOString()
    for (const r of a.list(
      app,
      "sr_resources",
      "trashed_at != '' && trashed_at <= {:cutoff}",
      { cutoff },
      "trashed_at",
      5,
    )) {
      try {
        app.runInTransaction((tx) => {
          const live = a.byId(tx, "sr_resources", r.id)
          if (live && live.getString("trashed_at") && live.getString("trashed_at") <= cutoff) purge(tx, p, live)
        })
      } catch {
        console.warn("Stasharoo retention purge failed")
      }
    }
  }
  if (cfg.history_days > 0) {
    const cutoff = new Date(now - cfg.history_days * 86400000).toISOString().replace("T", " ")
    const stop = Date.now() + 20000
    while (Date.now() < stop && prune(app, cutoff)) {}
  }
}
// Removes the oldest expired events, always a cursor prefix that ends on a batch boundary. That keeps
// every later event (and whole batches) available, so recent changes stay reversible.
function prune(app, cutoff) {
  let removed = false
  app.runInTransaction((tx) => {
    const events = a.list(tx, "sr_events", "created < {:cutoff}", { cutoff }, "cursor", 1000)
    if (!events.length) return
    const last = events[events.length - 1],
      batch = last.getString("batch")
    let boundary = last.getInt("cursor")
    if (batch)
      boundary = Math.max(
        boundary,
        a.list(tx, "sr_events", "batch = {:b}", { b: batch }, "-cursor", 1)[0].getInt("cursor"),
      )
    const floors = arrayOf(new DynamicModel({ resource: "", cursor: 0 }))
    tx.db()
      .newQuery("SELECT resource, MAX(cursor) AS cursor FROM sr_events WHERE cursor <= {:b} GROUP BY resource")
      .bind({ b: boundary })
      .all(floors)
    for (const f of floors) {
      const key = "history_floor:" + f.resource,
        rec = a.first(tx, "sr_counters", "counter_key = {:k}", { k: key })
      a.save(tx, "sr_counters", { counter_key: key, value: Math.max(f.cursor, rec ? rec.getInt("value") : 0) }, rec)
    }
    tx.db().newQuery("DELETE FROM sr_events WHERE cursor <= {:b}").bind({ b: boundary }).execute()
    removed = true
  })
  return removed
}
function activity(e) {
  return rt.read(e, (app, p) => {
    const q = e.request.url.query(),
      after = Number(q.get("after") || 0)
    if (!Number.isSafeInteger(after) || after < 0) a.fail(422, "Invalid cursor")
    const desc = q.get("order") === "desc",
      filter = ["cursor " + (desc ? (after ? "<" : ">") : ">") + " {:after}"],
      params = { after }
    for (const k of ["actor", "operation", "batch", "resource"]) {
      const v = q.get(k)
      if (v) {
        if (v.length > 100) a.fail(422, "Invalid filter")
        filter.push(k + " = {:" + k + "}")
        params[k] = v
      }
    }
    const block = a.list(app, "sr_events", filter.join(" && "), params, desc ? "-cursor" : "cursor", 500),
      out = []
    for (const ev of block) {
      const r = a.byId(app, "sr_resources", ev.getString("resource"))
      if (!r || r.getString("trashed_at")) continue
      const have = a.effective(app, p, r)
      if (!have.includes("read")) continue
      if (
        ["access_changed", "share_issued", "share_revoked", "publication_changed"].includes(
          ev.getString("operation"),
        ) &&
        !have.includes("control_access")
      )
        continue
      out.push({
        id: ev.id,
        resource: r.id,
        resource_name: r.getString("label"),
        kind: r.getString("kind"),
        actor: ev.getString("actor"),
        actor_name: a.actorName(app, ev.getString("actor")),
        operation: ev.getString("operation"),
        cursor: ev.getInt("cursor"),
        record_id: ev.getString("record_id"),
        created: ev.getString("created"),
        delta: a.json(ev, "delta", {}),
      })
    }
    return {
      events: out,
      next_cursor: block.length ? block[block.length - 1].getInt("cursor") : after,
      has_more: block.length === 500,
    }
  })
}
function transfer(e) {
  return rt.write(e, (app, p, b) => {
    const r = rt.ref(e, app, p)
    if (!a.humanOwner(p, r)) a.fail(403, "Owner or administrator required")
    if (b.confirm !== r.getString("slug")) a.fail(422, "Confirm using slug")
    const next = a.owner(app, b.owner),
      previous = r.getString("owner")
    if (next !== previous) {
      const limit = settings(app)["max_" + r.getString("kind") + "_per_user"]
      if (
        limit &&
        a.list(app, "sr_resources", "kind = {:k} && owner = {:u}", { k: r.getString("kind"), u: next }, "", limit)
          .length >= limit
      )
        a.fail(409, "New owner is at resource limit")
      a.save(app, "sr_resources", { owner: next }, r)
      a.event(app, p, r, "access_changed", "", { previous_owner: previous, owner: next })
    }
    return a.describe(app, p, r)
  })
}
module.exports = {
  objectLimit,
  settings,
  size,
  enforceCreate,
  enforceGrowth,
  uploadLimit,
  purge,
  route,
  cleanup,
  activity,
  transfer,
}
