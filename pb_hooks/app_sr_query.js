const a = require(__hooks + "/app_sr_auth.js"),
  s = require(__hooks + "/app_sr_schema.js"),
  rows = require(__hooks + "/app_sr_rows.js")
// Filters and sorting run in SQLite. Column keys are validated identifiers; values are always bound parameters.
const like = (v) => v.replace(/[\\%_]/g, "\\$&")
const OPS = { eq: "=", ne: "!=", gt: ">", ge: ">=", lt: "<", le: "<=" }
const SCAN_ROWS = 10000,
  EXPORT_ROWS = 50000,
  EXPORT_BYTES = 32000000
function querySpec(e, r, pub) {
  const q = e.request.url.query()
  let i = {}
  const raw = q.get("query")
  if (raw) {
    if (raw.length > 16384) a.fail(413, "Query too large")
    try {
      i = JSON.parse(raw)
    } catch {
      a.fail(422, "Invalid query")
    }
  }
  if (!i || typeof i !== "object" || Array.isArray(i)) a.fail(422, "Invalid query")
  const cols = s.columns(r),
    map = Object.create(null)
  for (const c of cols) map[c.key] = c
  map.id = { type: "text" }
  if (!pub) {
    map.created = { type: "datetime" }
    map.updated = { type: "datetime" }
  }
  function col(k) {
    if (typeof k !== "string" || !map[k] || ["file", "json", "multiple_select"].includes(map[k].type))
      a.fail(422, "Unsupported query field")
    return map[k]
  }
  let predicates = 0,
    bound = 0
  const params = {},
    bind = (v) => {
      const name = "q" + bound++
      params[name] = v
      return "{:" + name + "}"
    }
  function pred(n, depth = 0) {
    if (!n || typeof n !== "object" || Array.isArray(n) || depth > 5 || ++predicates > 40) a.fail(422, "Invalid filter")
    if (n.and !== undefined || n.or !== undefined) {
      const and = n.and !== undefined,
        x = and ? n.and : n.or
      if (Object.keys(n).length !== 1 || !Array.isArray(x) || !x.length || x.length > 20)
        a.fail(422, "Invalid filter group")
      return "(" + x.map((y) => pred(y, depth + 1)).join(and ? " AND " : " OR ") + ")"
    }
    const c = col(n.field),
      op = n.op,
      num = ["integer", "decimal"].includes(c.type),
      date = ["date", "datetime"].includes(c.type)
    let v = n.value
    if (!["eq", "ne", "gt", "ge", "lt", "le", "contains", "starts_with"].includes(op)) a.fail(422, "Invalid operator")
    if (
      num
        ? typeof v !== "number" || !Number.isFinite(v)
        : c.type === "boolean"
          ? typeof v !== "boolean"
          : typeof v !== "string" || v.length > 2048
    )
      a.fail(422, "Invalid filter value")
    if (["contains", "starts_with"].includes(op) && (num || date || c.type === "boolean"))
      a.fail(422, "Text operator required")
    if (["gt", "ge", "lt", "le"].includes(op) && !num && !date) a.fail(422, "Number/date comparison required")
    if (date) {
      const t = Date.parse(v.replace(" ", "T"))
      if (!Number.isFinite(t)) a.fail(422, "Invalid date")
      v = new Date(t).toISOString().replace("T", " ")
    }
    const name = "[[" + n.field + "]]"
    if (op === "contains" || op === "starts_with")
      return name + " LIKE " + bind((op === "contains" ? "%" : "") + like(v) + "%") + " ESCAPE '\\'"
    const sql = name + " " + OPS[op] + " " + bind(v)
    // An empty date is neither before nor after anything.
    return date && ["lt", "le"].includes(op) ? "(" + name + " != '' AND " + sql + ")" : sql
  }
  let f = i.filter
  const legacy = q.get("filter")
  if (legacy) {
    if (f) a.fail(422, "Use one filter syntax")
    const parts = legacy.split("."),
      field = parts.shift(),
      op = parts.shift(),
      c = col(field)
    let value = parts.join(".")
    if (["integer", "decimal"].includes(c.type)) {
      if (!value.trim()) a.fail(422, "Invalid number")
      value = Number(value)
    }
    if (c.type === "boolean") {
      if (!["true", "false"].includes(value)) a.fail(422, "Invalid boolean")
      value = value === "true"
    }
    f = { field, op, value }
  }
  const where = f ? pred(f) : "",
    sort = i.sort || q.get("sort") || "id"
  if (typeof sort !== "string") a.fail(422, "Invalid sort")
  const order = sort.split(",")
  if (order.length > 5) a.fail(422, "Too many sort fields")
  const sortFields = order.map((x) => {
    const key = x.replace(/^[+-]/, "")
    col(key)
    return { key, desc: x.startsWith("-") }
  })
  if (!sortFields.some((x) => x.key === "id")) sortFields.push({ key: "id", desc: false })
  const page = Number(i.page || q.get("page") || 1),
    limit = Number(i.limit || q.get("limit") || 100)
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > (pub ? 100 : 500)
  )
    a.fail(422, "Invalid pagination")
  const fields = i.fields || (q.get("fields") ? q.get("fields").split(",") : null)
  if (
    fields &&
    (!Array.isArray(fields) ||
      fields.some(
        (k) =>
          !cols.some((c) => c.key === k) &&
          !(pub ? ["id"] : ["id", "created", "updated", "created_by", "updated_by", "_revision"]).includes(k),
      ))
  )
    a.fail(422, "Unknown selected field")
  return {
    i,
    cols,
    col,
    where,
    params,
    order: sortFields.map((x) => "[[" + x.key + "]] " + (x.desc ? "DESC" : "ASC")),
    page,
    limit,
    fields,
  }
}
function count(app, c, q) {
  return q.where ? app.countRecords(c.id, $dbx.exp(q.where, q.params)) : app.countRecords(c.id)
}
function select(app, c, q, limit, offset) {
  const out = arrayOf(new Record())
  let sel = app.recordQuery(c)
  if (q.where) sel = sel.andWhere($dbx.exp(q.where, q.params))
  sel
    .orderBy(...q.order)
    .limit(limit)
    .offset(offset)
    .all(out)
  return out
}
// Every matching row, for aggregates and exports, which are bounded.
function scan(app, r, q, cap = EXPORT_ROWS, maxBytes = EXPORT_BYTES) {
  const c = a.backing(app, r),
    total = count(app, c, q),
    out = []
  let bytes = 0
  if (total > cap) a.fail(413, total + " rows match; the limit here is " + cap + ". Add a filter.")
  for (let off = 0; off < total; off += 1000)
    for (const row of select(app, c, q, 1000, off)) {
      const d = rows.snapshot(r, row)
      bytes += JSON.stringify(d).length
      if (bytes > maxBytes) a.fail(413, "Result too large. Add a filter.")
      out.push(d)
    }
  return out
}
function query(e, app, p, r, pub = false) {
  if (!pub) a.requirePerm(app, p, r, "read")
  const q = querySpec(e, r, pub),
    c = a.backing(app, r),
    total = count(app, c, q),
    from = (q.page - 1) * q.limit,
    fields = q.fields || (pub ? ["id", ...q.cols.map((c) => c.key)] : null)
  const output = select(app, c, q, q.limit, from).map((record) => {
    const row = rows.snapshot(r, record)
    if (!fields) return row
    const o = { id: row.id }
    if (!pub) o._revision = row._revision
    for (const k of fields) o[k] = row[k]
    return o
  })
  if (JSON.stringify(output).length > 4000000) a.fail(413, "Page too large")
  return { page: q.page, limit: q.limit, total, has_more: from + q.limit < total, rows: output }
}
function aggregate(e, app, p, r) {
  a.requirePerm(app, p, r, "read")
  const q = querySpec(e, r, false),
    metrics = q.i.metrics || [{ op: "count", as: "count" }],
    groups = q.i.group_by || []
  if (
    !Array.isArray(metrics) ||
    !metrics.length ||
    metrics.length > 12 ||
    !Array.isArray(groups) ||
    groups.length > 3 ||
    new Set(groups).size !== groups.length
  )
    a.fail(422, "Invalid aggregate")
  groups.forEach(q.col)
  const aliases = new Set()
  for (const m of metrics) {
    if (
      !m ||
      !["count", "distinct", "sum", "avg", "min", "max"].includes(m.op) ||
      typeof m.as !== "string" ||
      !/^[a-z][a-z0-9_]{0,47}$/.test(m.as) ||
      aliases.has(m.as) ||
      ["constructor", "prototype", "__proto__", "group"].includes(m.as)
    )
      a.fail(422, "Invalid metric")
    aliases.add(m.as)
    if (m.op !== "count" || m.field !== undefined) {
      const c = q.col(m.field)
      if (["sum", "avg"].includes(m.op) && !["integer", "decimal"].includes(c.type))
        a.fail(422, "Numeric metric required")
    }
  }
  const all = scan(app, r, q, SCAN_ROWS, 16000000),
    map = new Map()
  if (!groups.length) map.set("[]", { keys: [], values: [] })
  for (const row of all) {
    const keys = groups.map((k) => row[k]),
      key = JSON.stringify(keys)
    if (!map.has(key)) {
      if (map.size >= 500) a.fail(413, "Too many groups")
      map.set(key, { keys, values: [] })
    }
    map.get(key).values.push(row)
  }
  const result = []
  for (const g of map.values()) {
    const item = { group: Object.fromEntries(groups.map((k, j) => [k, g.keys[j]])) }
    for (const m of metrics) {
      const v = g.values.map((r) => r[m.field]).filter((x) => x !== null && x !== undefined && x !== "")
      if (m.op === "count") item[m.as] = m.field === undefined ? g.values.length : v.length
      else if (m.op === "distinct") {
        const unique = [...new Set(v)]
        if (unique.length > 1000) a.fail(413, "Too many distinct values")
        item[m.as] = unique
      } else if (m.op === "sum" || m.op === "avg") {
        const sum = v.reduce((a, b) => a + b, 0)
        if (!Number.isFinite(sum)) a.fail(422, "Aggregate overflow")
        item[m.as] = m.op === "sum" ? sum : v.length ? sum / v.length : null
      } else item[m.as] = v.length ? v.reduce((a, b) => (m.op === "min" ? (a < b ? a : b) : a > b ? a : b)) : null
    }
    result.push(item)
  }
  return { groups: result, matched: all.length }
}
module.exports = { querySpec, scan, count, query, aggregate }
