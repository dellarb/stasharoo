const a = require(__hooks + "/app_sr_auth.js"),
  s = require(__hooks + "/app_sr_schema.js"),
  rows = require(__hooks + "/app_sr_rows.js"),
  rt = require(__hooks + "/app_sr_routes.js")
function field(r, ref) {
  const c = s.columns(r).find((c) => c.id === ref || c.key === ref)
  if (!c) a.fail(404, "Column not found")
  return c
}
function convert(old, next, value) {
  if (old.type === next.type) return value
  if (old.type === "file" || next.type === "file") a.fail(422, "File type conversion is unsupported")
  if (value === null || value === undefined || value === "") return value
  if (next.type === "single_select" && old.type === "multiple_select" && Array.isArray(value) && value.length <= 1)
    return value[0] || ""
  if (["text", "long_text", "email", "url", "single_select"].includes(next.type)) {
    if (typeof value === "string") return value
    if (typeof value === "number" || typeof value === "boolean") return String(value)
    a.fail(422, "Value cannot be converted to text without ambiguity")
  }
  if (["integer", "decimal"].includes(next.type)) {
    if (typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
      const n = Number(value)
      if (String(n) !== value && !(value === "-0" && n === 0))
        a.fail(422, "Conversion would change textual representation")
      value = n
    }
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (next.type === "integer" && !Number.isSafeInteger(value))
    )
      a.fail(422, "Value cannot be converted to number")
    return value
  }
  if (next.type === "boolean") {
    if (value === true || value === "true") return true
    if (value === false || value === "false") return false
    a.fail(422, "Value cannot be converted to boolean")
  }
  if (next.type === "datetime" && old.type === "date") return value
  if (next.type === "date" && old.type === "datetime") {
    const d = new Date(value)
    if (!Number.isFinite(d.getTime()) || !d.toISOString().endsWith("T00:00:00.000Z"))
      a.fail(422, "Conversion would discard time")
    return d.toISOString().slice(0, 10)
  }
  if (next.type === "multiple_select" && old.type === "single_select") return value ? [value] : []
  if (next.type === "single_select" && old.type === "multiple_select" && Array.isArray(value) && value.length <= 1)
    return value[0] || ""
  if (next.type === "json") return value
  a.fail(422, "Unsupported conversion")
}
// Only type and constraint changes need every row read and re-validated.
const MAX_VALIDATE = 10000
function constraints(old, next) {
  return (
    next.type !== old.type ||
    next.required !== old.required ||
    next.unique !== old.unique ||
    JSON.stringify(next.values) !== JSON.stringify(old.values) ||
    next.min !== old.min ||
    next.max !== old.max ||
    next.max_files !== old.max_files ||
    next.max_size !== old.max_size ||
    JSON.stringify(next.mime_types) !== JSON.stringify(old.mime_types)
  )
}
function plan(app, p, r, b) {
  a.requirePerm(app, p, r, "manage_structure")
  const old = field(r, b.field),
    defs = s.columns(r),
    op = b.operation
  if (!["update", "delete"].includes(op)) a.fail(422, "Invalid schema operation")
  let next = null,
    order = defs.map((c) => c.id)
  if (op === "update") {
    const changes = b.changes || {}
    if ("key" in changes || "id" in changes) a.fail(422, "Column identity is immutable")
    if ("generated" in changes && changes.generated !== old.generated) a.fail(422, "Generated identity is immutable")
    next = s.parse(Object.assign({}, old, changes), old)
    if (old.generated && next.type !== old.type) a.fail(422, "Generated type is immutable")
    if ("position" in changes) {
      if (!Number.isInteger(changes.position) || changes.position < 0 || changes.position >= defs.length)
        a.fail(422, "Invalid position")
      order = order.filter((x) => x !== old.id)
      order.splice(changes.position, 0, old.id)
    }
  }
  const c = a.backing(app, r),
    total = app.countRecords(c.id),
    validate = op === "update" && constraints(old, next)
  const filled = () => app.countRecords(c.id, $dbx.exp("[[" + old.key + "]] != '' AND [[" + old.key + "]] != '[]'"))
  let affected = 0,
    seen = new Set(),
    bytes = 0
  const values = []
  if (op === "delete") {
    affected = filled()
    if (old.type === "file" && affected)
      a.fail(409, "Remove attachments explicitly before deleting or converting the file column")
  } else if (validate) {
    if (total > MAX_VALIDATE)
      a.fail(413, "Type and constraint changes are limited to tables of " + MAX_VALIDATE + " rows")
    if (old.type === "file" && next.type !== old.type && filled())
      a.fail(409, "Remove attachments explicitly before deleting or converting the file column")
    for (const row of a.list(app, c.id, "id != ''", {}, "id", MAX_VALIDATE)) {
      const value = old.type === "file" ? row.getStringSlice(old.key) : rows.val(row, old)
      const v = convert(old, next, value)
      if (next.unique) {
        const key = JSON.stringify(v)
        if (seen.has(key)) a.fail(409, "Duplicate existing values for unique column")
        seen.add(key)
      }
      if (next.required && (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)))
        a.fail(422, "Existing row fails required constraint: " + row.id)
      if (next.values) {
        const arr = Array.isArray(v) ? v : [v]
        if (arr.some((x) => x !== "" && !next.values.includes(x)))
          a.fail(422, "Existing choice is not allowed: " + row.id)
      }
      if (
        typeof v === "number" &&
        ((next.min !== undefined && v < next.min) || (next.max !== undefined && v > next.max))
      )
        a.fail(422, "Existing number outside bounds: " + row.id)
      if (
        typeof v === "string" &&
        ["text", "long_text"].includes(next.type) &&
        ((next.min !== undefined && v.length < next.min) || (next.max !== undefined && v.length > next.max))
      )
        a.fail(422, "Existing text outside bounds: " + row.id)
      if (JSON.stringify(v) !== JSON.stringify(value)) affected++
      if (next.type !== old.type) {
        bytes += JSON.stringify(v).length
        if (bytes > 16000000) a.fail(413, "Conversion exceeds safe size")
        values.push({ id: row.id, value: v })
      }
    }
  }
  const last = a.list(app, "sr_events", "resource = {:r}", { r: r.id }, "-cursor", 1)[0]
  const destructive = op === "delete" || constraints(old, next)
  const publicPlan = {
    operation: op,
    field: old.id,
    before: old,
    after: next,
    order,
    affected,
    total,
    destructive,
    schema_revision: r.getInt("schema_revision"),
    cursor: last ? last.getInt("cursor") : 0,
  }
  return { publicPlan, values, validate, confirmation: $security.sha256(JSON.stringify(publicPlan)) }
}
function apply(app, p, r, b) {
  const planResult = plan(app, p, r, b),
    q = planResult.publicPlan
  if (q.destructive && b.confirmation !== planResult.confirmation)
    a.fail(409, "Obtain and confirm a current schema preview")
  const c = a.backing(app, r),
    old = q.before,
    next = q.after,
    defs = s.columns(r)
  c.removeIndex("idx_" + c.name + "_" + old.id)
  if (q.operation === "delete") {
    c.fields.removeByName(old.key)
    a.save(app, "sr_counters", { counter_key: "retired:" + r.id + ":" + old.key, value: 1 })
  } else {
    const f = s.native(next),
      native = c.fields.getByName(old.key)
    f.id = native.id
    c.fields.addMarshaledJSON(JSON.stringify(f))
    if (next.indexed || next.unique) c.addIndex("idx_" + c.name + "_" + next.id, next.unique, next.key, "")
  }
  app.save(c)
  for (const v of planResult.values) {
    const row = rows.rowBy(app, r, v.id)
    row.set(next.key, v.value)
    app.save(row)
  }
  // Validate the complete resulting dataset, not just converted cells.
  if (planResult.validate) for (const row of a.list(app, c.id, "id != ''", {}, "id", MAX_VALIDATE)) app.validate(row)
  const after =
    q.operation === "delete"
      ? defs.filter((d) => d.id !== old.id)
      : q.order.map((id) => (id === old.id ? next : defs.find((d) => d.id === id)))
  a.save(app, "sr_resources", { columns: after, schema_revision: q.schema_revision + 1 }, r)
  a.event(app, p, r, "schema_changed", "", { before: defs, after, affected: q.affected })
  return { columns: after, revision: q.schema_revision + 1 }
}
function route(e, op) {
  return rt.write(e, (app, p, b) => {
    const r = rt.ref(e, app, p, "tables")
    if (op === "preview") {
      const q = plan(app, p, r, b)
      return { ...q.publicPlan, confirmation: q.confirmation }
    }
    return apply(app, p, r, { ...b, operation: op, field: rt.path(e, "field") })
  })
}
module.exports = { convert, plan, apply, route }
