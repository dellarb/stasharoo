const a = require(__hooks + "/app_sr_auth.js"),
  s = require(__hooks + "/app_sr_schema.js"),
  rows = require(__hooks + "/app_sr_rows.js"),
  routes = require(__hooks + "/app_sr_routes.js")
const MAX_BATCH = 5000
function eventsFor(app, r, id) {
  return a.list(app, "sr_events", "resource = {:r} && record_id = {:i}", { r: r.id, i: id }, "-cursor", 10001)
}
function delta(e) {
  return a.json(e, "delta", {})
}
function rowEvent(e) {
  return ["row_created", "row_updated", "row_deleted"].includes(e.getString("operation"))
}
function columnMap(r) {
  const cols = s.columns(r),
    out = Object.create(null)
  for (const c of cols) out[c.id] = c
  return out
}
function fieldValues(r, d, only) {
  const cols = columnMap(r),
    values = {}
  for (const id of Object.keys(d.fields || {})) {
    if (only && id !== only) continue
    const c = cols[id],
      f = d.fields[id]
    if (!c || c.key !== f.key || c.type === "file") a.fail(409, "Historical field no longer compatible")
    if (c.generated) a.fail(409, "Generated values cannot be changed")
    values[c.key] = f.before
  }
  return values
}
function deletedValues(r, d) {
  const current = s.columns(r),
    out = {}
  for (const k of Object.keys(d.before || {})) {
    const c = current.find((x) => x.key === k)
    if (!c || c.type === "file") a.fail(409, "Historical schema is incompatible")
    out[k] = d.before[k]
  }
  for (const c of current) {
    if (c.type === "file" && c.required) a.fail(409, "Required historical attachment unavailable")
    if (c.generated && !Object.prototype.hasOwnProperty.call(out, c.key))
      a.fail(409, "Historical generated identifier unavailable")
  }
  return out
}
function state(app, r, id) {
  const row = a.byId(app, a.backing(app, r).id, id)
  return { exists: !!row, revision: row ? row.getInt("revision") : rows.idRevision(app, r, id), row }
}
function same(c, x, y) {
  const norm = (v) => {
    if (typeof v === "string" && c.type === "date") return v.slice(0, 10)
    if (typeof v === "string" && c.type === "datetime") return v.replace(" ", "T")
    return v === undefined ? null : v
  }
  return JSON.stringify(norm(x)) === JSON.stringify(norm(y))
}
function undo(app, r, target) {
  const id = target.getString("record_id"),
    d = delta(target),
    op = target.getString("operation"),
    st = state(app, r, id)
  const changedSince = () => a.fail(409, "This row has changed since. Undo the newer change first.")
  if (op === "row_deleted") {
    if (st.exists || st.revision !== d.revision) changedSince()
    return { operation: "create", id, revision: st.revision, data: deletedValues(r, d) }
  }
  if (!st.exists) a.fail(409, "This row has since been deleted. Undo the deletion first.")
  const current = rows.dataOnly(r, st.row),
    cols = columnMap(r)
  if (op === "row_created") {
    if (
      s
        .columns(r)
        .some(
          (c) =>
            c.type !== "file" &&
            Object.prototype.hasOwnProperty.call(d.after || {}, c.key) &&
            !same(c, current[c.key], d.after[c.key]),
        )
    )
      changedSince()
    return { operation: "delete", id, revision: st.revision, data: {} }
  }
  const data = fieldValues(r, d)
  for (const key of Object.keys(d.fields || {})) {
    const c = cols[key]
    if (!same(c, current[c.key], d.fields[key].after)) changedSince()
  }
  return { operation: "update", id, revision: st.revision, data }
}
function plan(app, p, r, b) {
  a.requirePerm(app, p, r, "read")
  const steps = [],
    mode = b.mode
  if (mode === "batch") {
    if (typeof b.batch !== "string" || !/^[a-f0-9]{64}$/.test(b.batch)) a.fail(422, "Invalid batch ID")
    const events = a.list(
      app,
      "sr_events",
      "resource = {:r} && batch = {:b}",
      { r: r.id, b: b.batch },
      "-cursor",
      MAX_BATCH + 1,
    )
    if (!events.length || events.length > MAX_BATCH || events.some((e) => !rowEvent(e)))
      a.fail(409, "Batch not available for rollback")
    const seen = new Set()
    for (const e of events) {
      const id = e.getString("record_id"),
        d = delta(e),
        op = e.getString("operation")
      if (seen.has(id)) a.fail(409, "Multiple mutations of the same row in one batch require manual recovery")
      seen.add(id)
      const st = state(app, r, id)
      if (st.revision !== d.revision || (op === "row_deleted" ? st.exists : !st.exists))
        a.fail(409, "Row changed since batch: " + id)
      if (op === "row_created") steps.push({ operation: "delete", id, revision: st.revision, data: {} })
      if (op === "row_deleted")
        steps.push({ operation: "create", id, revision: st.revision, data: deletedValues(r, d) })
      if (op === "row_updated") steps.push({ operation: "update", id, revision: st.revision, data: fieldValues(r, d) })
    }
  } else if (mode === "event") {
    // Undo exactly one change, provided nothing it touched has changed since.
    const target = a.byId(app, "sr_events", b.event_id)
    if (!target || target.getString("resource") !== r.id || !rowEvent(target)) a.fail(404, "Historical event not found")
    steps.push(undo(app, r, target))
  } else {
    const id = String(b.record_id || ""),
      history = eventsFor(app, r, id),
      st = state(app, r, id)
    if (history.length > 10000) a.fail(413, "History exceeds rollback limit")
    const target = history.find((e) => e.id === b.event_id)
    if (!target || !rowEvent(target)) a.fail(404, "Historical event not found")
    const d = delta(target),
      op = target.getString("operation")
    if (mode === "deleted") {
      if (st.exists || op !== "row_deleted" || st.revision !== d.revision)
        a.fail(409, "Row is not at this deleted version")
      steps.push({ operation: "create", id, revision: st.revision, data: deletedValues(r, d) })
    } else {
      if (!st.exists) a.fail(409, "Recover deleted row first")
      if (mode === "field") {
        if (typeof b.field_id !== "string" || !d.fields || !d.fields[b.field_id] || op !== "row_updated")
          a.fail(422, "Historical field change not found")
        steps.push({ operation: "update", id, revision: st.revision, data: fieldValues(r, d, b.field_id) })
      } else if (mode === "version") {
        if (op === "row_deleted") a.fail(422, "Select an existing row version")
        const data = {}
        for (const e of history) {
          if (e.getInt("cursor") <= target.getInt("cursor")) break
          if (e.getString("operation") === "attachments_changed") continue
          if (e.getString("operation") !== "row_updated") a.fail(409, "History crosses a create/delete boundary")
          Object.assign(data, fieldValues(r, delta(e)))
        }
        steps.push({ operation: "update", id, revision: st.revision, data })
      } else a.fail(422, "Unknown rollback mode")
    }
  }
  for (const step of steps) a.requirePerm(app, p, r, step.operation)
  return {
    resource: r.id,
    schema_revision: r.getInt("schema_revision"),
    mode,
    steps,
    warnings: [
      "Historical file binaries are not retained. Structured updates leave current attachments untouched; undoing a create deletes its current attachments. Required missing attachments prevent deleted-row recovery.",
    ],
  }
}
function route(e, apply) {
  return routes.write(e, (app, p, b) => {
    const r = routes.ref(e, app, p, "tables"),
      preview = plan(app, p, r, b),
      hash = $security.sha256(JSON.stringify(preview))
    if (!apply) return { ...preview, confirmation: hash }
    if (b.confirmation !== hash) a.fail(409, "Preview changed; obtain a new confirmation")
    const batch = a.secret(),
      result = []
    if (preview.steps.some((x) => x.operation !== "delete"))
      require(__hooks + "/app_sr_admin.js").enforceGrowth(app, JSON.stringify(preview.steps).length)
    for (const step of preview.steps) {
      const current = state(app, r, step.id)
      if (current.revision !== step.revision) a.fail(409, "Revision conflict")
      const data = Object.assign({}, step.data)
      if (step.operation !== "create") data._revision = step.revision
      result.push(rows.mutate(app, p, r, step.operation, step.id, data, batch, step.operation === "create", true))
    }
    a.event(
      app,
      p,
      r,
      "rollback_applied",
      "",
      { original_batch: b.batch || "", original_event: b.event_id || "", new_batch: batch },
      batch,
    )
    return { batch, rows: result, warnings: preview.warnings }
  })
}
module.exports = { plan, route }
