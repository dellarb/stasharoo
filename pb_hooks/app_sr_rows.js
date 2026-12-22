const a = require(__hooks + "/app_sr_auth.js")
const s = require(__hooks + "/app_sr_schema.js")
// Dates leave the API in the same shape they are accepted in (YYYY-MM-DD, or ISO 8601 with a T).
function val(row, c) {
  if (c.type === "json") return a.json(row, c.key, null)
  if (c.type === "date") return row.getString(c.key).slice(0, 10)
  if (c.type === "datetime") return row.getString(c.key).replace(" ", "T")
  return row.get(c.key)
}
function dateOnly(v) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T]00:00(?::00(?:\.0+)?)?Z?)?$/.exec(v)
  if (!m) return null
  const d = new Date(m[1] + "T00:00:00Z")
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === m[1] ? m[1] : null
}
// The form a value takes in the database, for equality lookups.
function stored(c, v) {
  if (typeof v !== "string" || !v) return v
  if (c.type === "date") {
    const d = dateOnly(v)
    return d ? d + " 00:00:00.000Z" : v
  }
  if (c.type === "datetime") {
    const t = Date.parse(v.replace(" ", "T"))
    return Number.isFinite(t) ? new Date(t).toISOString().replace("T", " ") : v
  }
  return v
}
function snapshot(r, row) {
  const out = {
    id: row.id,
    _revision: row.getInt("revision"),
    created: row.getString("created"),
    updated: row.getString("updated"),
    created_by: row.getString("created_by"),
    updated_by: row.getString("updated_by"),
  }
  for (const c of s.columns(r)) out[c.key] = val(row, c)
  return out
}
function dataOnly(r, row) {
  const out = {}
  for (const c of s.columns(r)) if (c.type !== "file") out[c.key] = val(row, c)
  return out
}
function rowBy(app, r, id) {
  const row = a.byId(app, a.backing(app, r).id, id)
  if (!row) a.fail(404, "Row not found")
  return row
}
function equal(x, y) {
  return JSON.stringify(x) === JSON.stringify(y)
}
function uuid() {
  const h = a.secret()
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-4" +
    h.slice(13, 16) +
    "-" +
    (8 + (parseInt(h[16], 16) % 4)).toString(16) +
    h.slice(17, 20) +
    "-" +
    h.slice(20, 32)
  )
}
function validate(c, v) {
  if (v === null) {
    if (c.required) a.fail(422, "Required column: " + c.key)
    return v
  }
  if (
    ["integer", "decimal"].includes(c.type) &&
    (!Number.isFinite(v) || (c.type === "integer" && !Number.isSafeInteger(v)))
  )
    a.fail(422, "Invalid number: " + c.key)
  if (c.type === "boolean" && typeof v !== "boolean") a.fail(422, "Invalid boolean: " + c.key)
  if (
    ["text", "long_text", "email", "url", "date", "datetime", "single_select"].includes(c.type) &&
    typeof v !== "string"
  )
    a.fail(422, "Invalid text: " + c.key)
  if (c.type === "date" || c.type === "datetime") {
    if (v === "") {
      if (c.required) a.fail(422, "Required column: " + c.key)
      return v
    }
    if (c.type === "date") {
      const d = dateOnly(v)
      if (!d) a.fail(422, "Invalid date (use YYYY-MM-DD): " + c.key)
      return d
    }
    if (!Number.isFinite(Date.parse(v.replace(" ", "T")))) a.fail(422, "Invalid datetime: " + c.key)
  }
  if (c.type === "file") a.fail(422, "Use the attachment endpoint")
  if (c.type === "multiple_select" && (!Array.isArray(v) || v.some((x) => !c.values.includes(x))))
    a.fail(422, "Invalid choices: " + c.key)
  if (c.type === "single_select" && !c.values.includes(v) && v !== "") a.fail(422, "Invalid choice: " + c.key)
  if ((c.type === "json" && typeof v === "string" ? v.length : JSON.stringify(v).length) > 262144)
    a.fail(413, "Cell too large")
  return v
}
// Bulk callers check the storage quota once for the whole request and pass checked=true.
function mutate(app, p, r, op, id, b, batch = "", restore = false, checked = false) {
  a.requirePerm(app, p, r, op)
  const c = a.backing(app, r),
    defs = s.columns(r),
    actor = p.kind + ":" + p.id
  let row = op === "create" ? new Record(c) : rowBy(app, r, id)
  const before = op === "create" ? null : dataOnly(r, row),
    rev = op === "create" ? 0 : row.getInt("revision")
  if (b._revision !== undefined && b._revision !== rev) a.fail(409, "Revision conflict")
  if (op === "delete") {
    a.event(app, p, r, "row_deleted", row.id, { before, after: null, revision: rev + 1 }, batch)
    app.delete(row)
    return { id: row.id, _revision: rev + 1, deleted: true }
  }
  if (!checked) require(__hooks + "/app_sr_admin.js").enforceGrowth(app, JSON.stringify(b).length)
  if (op === "create") {
    row.set("created_by", actor)
    if (restore && id) row.id = id
  }
  for (const k of Object.keys(b)) {
    if (k === "_revision") continue
    const d = defs.find((x) => x.key === k)
    if (!d || (!restore && d.generated)) a.fail(422, "Unknown or immutable column: " + k)
    row.set(k, validate(d, b[k]))
  }
  if (op === "create")
    for (const d of defs) {
      if (d.generated && !restore)
        row.set(d.key, d.generated === "uuid" ? uuid() : a.counter(app, "sequence:" + r.id + ":" + d.id))
      else if (!Object.prototype.hasOwnProperty.call(b, d.key) && "default" in d) row.set(d.key, validate(d, d.default))
    }
  if (op === "update" && equal(before, dataOnly(r, row)))
    return a.effective(app, p, r).includes("read") ? snapshot(r, row) : { id: row.id, _revision: rev }
  row.set("updated_by", actor)
  row.set("revision", restore && op === "create" ? idRevision(app, r, id) + 1 : rev + 1)
  app.save(row)
  const after = dataOnly(r, row),
    delta = {}
  for (const d of defs) {
    if (d.type === "file") continue
    const old = before && before[d.key],
      next = after[d.key]
    if (!before || !equal(old, next)) delta[d.id] = { key: d.key, before: old, after: next }
  }
  const ev = a.event(
    app,
    p,
    r,
    op === "create" ? "row_created" : "row_updated",
    row.id,
    op === "create" ? { after, revision: row.getInt("revision") } : { fields: delta, revision: row.getInt("revision") },
    batch,
  )
  require(__hooks + "/app_sr_outbound.js").emit(app, r, ev, op, row, after, delta)
  return a.effective(app, p, r).includes("read") ? snapshot(r, row) : { id: row.id, _revision: row.getInt("revision") }
}
function idRevision(app, r, id) {
  const ev = a.list(app, "sr_events", "resource = {:r} && record_id = {:i}", { r: r.id, i: id }, "-cursor", 1)[0]
  return ev ? a.json(ev, "delta", {}).revision || 0 : 0
}
function bulk(app, p, r, ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 500) a.fail(422, "Batch must contain 1–500 operations")
  const batch = a.secret()
  if (ops.some((x) => x && x.operation !== "delete"))
    require(__hooks + "/app_sr_admin.js").enforceGrowth(app, JSON.stringify(ops).length)
  const rows = ops.map((x) => {
    if (!["create", "update", "delete"].includes(x.operation)) a.fail(422, "Invalid operation")
    return mutate(app, p, r, x.operation, x.id, x.data || {}, batch, false, true)
  })
  return { batch, rows }
}
function upsert(app, p, r, b, max = 500) {
  const col = s.columns(r).find((x) => x.key === b.match_by && x.unique && !x.generated)
  if (b.match_by !== "id" && !col) a.fail(422, "match_by must be a unique non-generated column or id")
  if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > max) a.fail(422, "Supply 1–" + max + " rows")
  require(__hooks + "/app_sr_admin.js").enforceGrowth(app, JSON.stringify(b.rows).length)
  const seen = new Set(),
    batch = a.secret(),
    c = a.backing(app, r)
  const result = b.rows.map((data) => {
    const value = data[b.match_by]
    if (value === undefined || value === null || value === "") a.fail(422, "Missing match value")
    const encoded = JSON.stringify(value)
    if (seen.has(encoded)) a.fail(422, "Duplicate match value")
    seen.add(encoded)
    const row = a.first(app, c.id, b.match_by + " = {:v}", { v: col ? stored(col, value) : value })
    const values = Object.assign({}, data)
    if (b.match_by === "id") delete values.id
    if (b.match_by === "id" && !row) {
      a.fail(422, "Use a unique external identifier to create missing rows")
    }
    return mutate(app, p, r, row ? "update" : "create", row ? row.id : "", values, batch, false, true)
  })
  return { batch, rows: result }
}
module.exports = { val, stored, dateOnly, validate, uuid, snapshot, dataOnly, rowBy, mutate, bulk, upsert, idRevision }
