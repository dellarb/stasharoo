// Inbound webhooks: append-only JSON capture into ordinary tables.
// Setup records (sr_inbound) hold only name, mapping, mode, a secret digest and switches.
const a = require(__hooks + "/app_sr_auth.js")
const s = require(__hooks + "/app_sr_schema.js")
const rows = require(__hooks + "/app_sr_rows.js")
const rt = require(__hooks + "/app_sr_routes.js")
const MAX = 262144,
  HEADER = "X-Stasharoo-Inbound-Key"
const CAP = [
  { key: "payload", label: "Payload", type: "json" },
  { key: "source", label: "Source", type: "text" },
  { key: "received_at", label: "Received at", type: "datetime" },
  { key: "note", label: "Note", type: "text" },
  { key: "idempotency_key", label: "Idempotency key", type: "text" },
]
const STATUS = { key: "status", label: "Status", type: "single_select", values: ["received", "failed"] }
const CAPKEYS = CAP.concat([STATUS]).map((c) => c.key)
const now = () => new Date().toISOString()
function actor(src) {
  return { kind: "inbound", id: src.id, admin: true, manager: "", global: {}, provision: [] }
}
function hasStatus(defs) {
  const c = defs.find((x) => x.key === "status")
  return !!c && c.type === "single_select" && ["received", "failed"].every((v) => (c.values || []).includes(v))
}
// What the table needs for capture: missing columns and reasons it cannot be used.
function check(r, log) {
  const have = r ? s.columns(r) : [],
    additions = [],
    problems = []
  for (const w of CAP.concat(log ? [STATUS] : [])) {
    const c = have.find((x) => x.key === w.key)
    if (!c) {
      additions.push(w)
      continue
    }
    if (c.type !== w.type || c.generated) problems.push("Column " + w.key + " must be of type " + w.type)
    else if (w.values && !hasStatus(have)) problems.push("Column status needs the choices received and failed")
    else if (c.required && (w.key === "note" || w.key === "idempotency_key" || (w.key === "payload" && log)))
      problems.push("Column " + w.key + " cannot be required")
  }
  for (const c of have) {
    if (CAPKEYS.includes(c.key)) continue
    if (c.unique && !c.generated)
      problems.push("Column " + c.key + " is unique; a capture with an unmapped value would be rejected")
    else if (c.required && !c.generated && !("default" in c))
      problems.push("Required column " + c.key + " needs a default")
    else if ("default" in c)
      try {
        rows.validate(c, c.default)
      } catch (x) {
        problems.push("Column " + c.key + " has an invalid default")
      }
  }
  return { additions, problems }
}
// Dry run: would the table accept a capture whose mappings all failed?
function dry(app, r, log) {
  const out = []
  const defs = s.columns(r),
    have = (k) => defs.some((x) => x.key === k)
  for (const kind of log ? ["received", "failed"] : ["received"]) {
    try {
      const rec = new Record(a.backing(app, r))
      for (const d of defs) {
        if (d.generated) rec.set(d.key, d.generated === "uuid" ? rows.uuid() : 1)
        else if ("default" in d) rec.set(d.key, d.default)
      }
      if (have("source")) rec.set("source", "source")
      if (have("received_at")) rec.set("received_at", now())
      if (kind === "received" && have("payload")) rec.set("payload", "{}")
      if (have("status")) rec.set("status", kind)
      if (kind === "failed" && have("note")) rec.set("note", "Invalid JSON")
      rec.set("id", "a".repeat(15))
      app.validate(rec)
    } catch (x) {
      out.push("Table rules would reject a " + kind + " capture without mappings")
    }
  }
  return out
}
function plan(app, r, log) {
  const c = check(r, log)
  if (r && !c.problems.length) c.problems.push(...dry(app, r, log))
  return c
}
function ensureIndex(app, r) {
  const c = a.backing(app, r),
    name = "idx_" + c.name + "_idem"
  if (!c.indexes.some((i) => i.includes(name))) {
    c.addIndex(name, true, "idempotency_key", "idempotency_key != ''")
    app.save(c)
  }
}
function parseMapping(r, list) {
  if (list === undefined || list === null) return []
  if (!Array.isArray(list) || list.length > 25) a.fail(422, "Mapping must be a list of at most 25 fields")
  const defs = s.columns(r),
    seen = new Set()
  return list.map((m) => {
    if (
      !m ||
      typeof m !== "object" ||
      typeof m.from !== "string" ||
      typeof m.to !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}(\.[A-Za-z0-9_-]{1,64}){0,7}$/.test(m.from) ||
      m.from.split(".").some((k) => ["__proto__", "constructor", "prototype"].includes(k))
    )
      a.fail(422, "Invalid mapping path")
    const d = defs.find((x) => x.key === m.to)
    if (!d || CAPKEYS.includes(d.key) || d.type === "file" || d.generated)
      a.fail(422, "Cannot map to column " + m.to.slice(0, 48))
    if (seen.has(m.to)) a.fail(422, "Column mapped twice: " + m.to)
    seen.add(m.to)
    return { from: m.from, to: m.to }
  })
}
function info(app, src, r) {
  const mode = src.getString("mode")
  return {
    id: src.id,
    name: src.getString("label"),
    table: { id: r.id, slug: r.getString("slug"), name: r.getString("label") },
    auth: mode,
    paused: src.getBool("paused"),
    log_failures: src.getBool("log_failures"),
    mapping: a.json(src, "mapping", []),
    path: "/inbound/v1/" + src.id,
    header: mode === "header" ? HEADER : "",
    last_received: src.getString("last_received"),
    created: src.getString("created"),
  }
}
function mint(src, mode) {
  const secret = "srw_" + a.secret()
  src.set("mode", mode)
  src.set("digest", $security.sha256(secret))
  return secret
}
function reveal(src, secret) {
  return {
    secret,
    url: src.getString("mode") === "url" ? "/inbound/v1/" + src.id + "/" + secret : "/inbound/v1/" + src.id,
  }
}
function ownSource(app, p, id) {
  const src = /^[a-z0-9]{15}$/.test(String(id)) ? a.byId(app, "sr_inbound", String(id)) : null,
    r = src && a.byId(app, "sr_resources", src.getString("resource"))
  if (!r || r.getString("trashed_at")) a.fail(404, "Source not found")
  a.requirePerm(app, p, r, "manage_structure")
  return { src, r }
}
function name(b) {
  if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) a.fail(422, "Invalid source name")
  return b.name.trim()
}
function target(app, p, b, log) {
  if (b.new_table !== undefined) {
    if (typeof b.new_table !== "string" || !b.new_table.trim()) a.fail(422, "Invalid table name")
    a.provision(p, "tables")
    return null
  }
  if (typeof b.table !== "string") a.fail(422, "Choose a table")
  const r = a.resource(app, p, "tables", b.table)
  a.requirePerm(app, p, r, "manage_structure")
  return r
}
function apply(app, p, r, log, newName) {
  const pl = plan(app, r, log)
  if (pl.problems.length)
    a.fail(422, pl.problems[0] + (pl.problems.length > 1 ? " (+" + (pl.problems.length - 1) + " more)" : ""))
  if (!r) r = s.create(app, p, "tables", { name: newName.trim(), columns: pl.additions })
  else for (const d of pl.additions) s.add(app, p, r, d)
  ensureIndex(app, r)
  return r
}
function manage(e, op) {
  if (op === "list")
    return rt.read(e, (app, p) => ({
      sources: a
        .list(app, "sr_inbound", "id != ''", {}, "label", 1000)
        .map((x) => [x, a.byId(app, "sr_resources", x.getString("resource"))])
        .filter(([x, r]) => r && !r.getString("trashed_at") && a.effective(app, p, r).includes("manage_structure"))
        .map(([x, r]) => info(app, x, r)),
    }))
  if (op === "tables")
    return rt.read(e, (app, p) => ({
      tables: a
        .list(app, "sr_resources", "kind = 'tables' && trashed_at = ''", {}, "label", 1000)
        .filter((r) => a.effective(app, p, r).includes("manage_structure"))
        .map((r) => {
          const c = plan(app, r, false)
          return {
            id: r.id,
            slug: r.getString("slug"),
            name: r.getString("label"),
            ok: !c.problems.length,
            problems: c.problems,
            additions: c.additions,
          }
        }),
    }))
  return rt.write(e, (app, p, b) => {
    if (op === "preview") {
      const log = b.log_failures === true,
        r = target(app, p, b, log),
        c = plan(app, r, log)
      return {
        table: r ? { id: r.id, slug: r.getString("slug"), name: r.getString("label") } : null,
        additions: c.additions,
        problems: c.problems,
        ok: !c.problems.length,
      }
    }
    if (op === "create") {
      const label = name(b),
        mode = b.auth === undefined ? "header" : b.auth,
        log = b.log_failures === true
      if (!["header", "url"].includes(mode)) a.fail(422, "Invalid auth mode")
      const r0 = target(app, p, b, log)
      const r = apply(app, p, r0, log, b.new_table)
      if (a.first(app, "sr_inbound", "resource = {:r} && label = {:l}", { r: r.id, l: label }))
        a.fail(409, "A source with this name already exists on the table")
      const src = new Record(app.findCollectionByNameOrId("sr_inbound")),
        secret = mint(src, mode)
      src.set("resource", r.id)
      src.set("label", label)
      src.set("paused", b.paused === true)
      src.set("log_failures", log)
      src.set("mapping", parseMapping(r, b.mapping))
      app.save(src)
      a.event(app, p, r, "inbound_created", "", { source: src.id, name: label })
      return Object.assign(info(app, src, r), reveal(src, secret))
    }
    const { src, r } = ownSource(app, p, rt.path(e, "id"))
    if (op === "delete") {
      app.delete(src)
      a.event(app, p, r, "inbound_deleted", "", { source: src.id, name: src.getString("label") })
      return { id: src.id, deleted: true }
    }
    if (op === "rotate") {
      const mode = b.auth === undefined ? src.getString("mode") : b.auth
      if (!["header", "url"].includes(mode)) a.fail(422, "Invalid auth mode")
      const secret = mint(src, mode)
      app.save(src)
      a.event(app, p, r, "inbound_rotated", "", { source: src.id, name: src.getString("label") })
      return Object.assign(info(app, src, r), reveal(src, secret))
    }
    if ("name" in b) {
      const label = name(b),
        dup = a.first(app, "sr_inbound", "resource = {:r} && label = {:l} && id != {:i}", {
          r: r.id,
          l: label,
          i: src.id,
        })
      if (dup) a.fail(409, "A source with this name already exists on the table")
      src.set("label", label)
    }
    if ("paused" in b) {
      if (typeof b.paused !== "boolean") a.fail(422, "Invalid paused flag")
      src.set("paused", b.paused)
    }
    if ("log_failures" in b) {
      if (typeof b.log_failures !== "boolean") a.fail(422, "Invalid flag")
      if (b.log_failures) apply(app, p, r, true)
      src.set("log_failures", b.log_failures)
    }
    if ("mapping" in b) src.set("mapping", parseMapping(r, b.mapping))
    app.save(src)
    a.event(app, p, r, "inbound_updated", "", {
      source: src.id,
      name: src.getString("label"),
      paused: src.getBool("paused"),
    })
    return info(app, src, r)
  })
}
// ---- Public receiver -------------------------------------------------------
function pick(v, path) {
  for (const k of path.split(".")) {
    if (v === null || typeof v !== "object") return undefined
    if (Array.isArray(v)) {
      if (!/^\d+$/.test(k)) return undefined
      v = v[Number(k)]
    } else {
      if (!Object.prototype.hasOwnProperty.call(v, k)) return undefined
      v = v[k]
    }
  }
  return v
}
function canon(v) {
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]"
  if (v && typeof v === "object")
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canon(v[k]))
        .join(",") +
      "}"
    )
  return JSON.stringify(v)
}
function bytes(t) {
  let n = 0
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i)
    if (c < 128) n += 1
    else if (c < 2048) n += 2
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}
function coerce(c, v) {
  if (v === null || v === undefined) throw new Error("empty")
  if (["text", "long_text"].includes(c.type) && (typeof v === "number" || typeof v === "boolean")) v = String(v)
  if (c.type === "json") return v
  rows.validate(c, v)
  if (["text", "long_text"].includes(c.type) && (v.length > 65536 || (c.min !== undefined && v.length < c.min)))
    throw new Error("length")
  if (
    ["integer", "decimal"].includes(c.type) &&
    ((c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max))
  )
    throw new Error("range")
  if (c.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error("email")
  if (c.type === "url" && !/^https?:\/\/\S+$/.test(v)) throw new Error("url")
  return v
}
function mapValues(r, src, payload) {
  const defs = s.columns(r),
    vals = {},
    bad = []
  for (const m of a.json(src, "mapping", [])) {
    const d = defs.find((x) => x.key === m.to)
    if (!d) {
      bad.push(m.to)
      continue
    }
    try {
      vals[m.to] = coerce(d, pick(payload, m.from))
    } catch (x) {
      bad.push(m.to)
    }
  }
  return { vals, bad }
}
function warning(bad, rejected) {
  if (rejected) return "Mappings were rejected by the table; payload saved"
  return bad.length ? ("Mapping skipped for " + bad.join(", ")).slice(0, 500) : ""
}
function store(app, src, r, raw, payload, key, vals, warn) {
  let out
  app.runInTransaction((tx) => {
    const c = a.backing(tx, r),
      defs = s.columns(r)
    if (key) {
      const old = a.first(tx, c.id, "idempotency_key = {:k}", { k: src.id + ":" + key })
      if (old) {
        out =
          canon(a.json(old, "payload", null)) === canon(payload) ? { id: old.id, duplicate: true } : { conflict: true }
        return
      }
    }
    const b = Object.assign({}, vals, { payload: raw, source: src.getString("label"), received_at: now() })
    if (key) b.idempotency_key = src.id + ":" + key
    if (hasStatus(defs)) b.status = "received"
    if (warn) b.note = warn
    out = { id: rows.mutate(tx, actor(src), r, "create", "", b).id }
  })
  // Deliver webhook events of the captured row now that it committed.
  if (out.id) require(__hooks + "/app_sr_routes.js").afterCommit(app)
  return out
}
function recordFailure(app, src, r, reason) {
  try {
    if (!hasStatus(s.columns(r))) return false
    app.runInTransaction((tx) => {
      rows.mutate(tx, actor(src), r, "create", "", {
        source: src.getString("label"),
        received_at: now(),
        status: "failed",
        note: reason,
      })
    })
    return true
  } catch (x) {
    return false
  }
}
function receive(e) {
  e.response.header().set("Cache-Control", "no-store")
  const id = String(e.request.pathValue("source") || ""),
    secret = e.request.pathValue("secret") || ""
  // Keep the secret out of PocketBase's request log, which reads the URL after the handler returns.
  e.request.url.path = "/inbound/v1/" + (/^[a-z0-9]{15}$/.test(id) ? id : "x") + (secret ? "/redacted" : "")
  e.request.url.rawPath = ""
  e.request.url.rawQuery = ""
  e.request.requestURI = e.request.url.path
  if (e.request.method !== "POST") {
    e.response.header().set("Allow", "POST")
    return e.json(405, { error: "POST required" })
  }
  const app = e.app,
    src = /^[a-z0-9]{15}$/.test(id) ? a.byId(app, "sr_inbound", id) : null
  const supplied = secret || String(e.request.header.get(HEADER) || "")
  const good =
    $security.equal(src ? src.getString("digest") : "0".repeat(64), $security.sha256(supplied)) &&
    !!src &&
    src.getString("mode") === (secret ? "url" : "header")
  if (!good) return e.json(401, { error: "Unauthorized" })
  const r = a.byId(app, "sr_resources", src.getString("resource"))
  if (!r || r.getString("trashed_at")) return e.json(404, { error: "Table unavailable" })
  if (src.getBool("paused")) return e.json(423, { error: "Source paused" })
  const log = src.getBool("log_failures")
  const reject = (status, reason) =>
    e.json(status, log ? { error: reason, logged: recordFailure(app, src, r, reason) } : { error: reason })
  require(__hooks + "/app_sr_routes.js").begin(app)
  try {
    const c = check(r, log)
    if (c.additions.length || c.problems.length) return reject(409, "Table no longer fits this source")
    const len = e.request.contentLength
    if (len > MAX) return reject(413, "Payload too large")
    let raw = readerToString(e.request.body, MAX + 1)
    if (bytes(raw) > MAX) return reject(413, "Payload too large")
    raw = raw.trim()
    let payload
    try {
      payload = JSON.parse(raw)
    } catch (x) {
      return reject(400, "Body is not valid JSON")
    }
    const key = String(e.request.header.get("Idempotency-Key") || "")
    if (key && !/^[\x21-\x7e]{1,200}$/.test(key)) return reject(400, "Invalid Idempotency-Key")
    const m = mapValues(r, src, payload)
    let out
    try {
      out = store(app, src, r, raw, payload, key, m.vals, warning(m.bad, false))
    } catch (err) {
      if (!Object.keys(m.vals).length) throw err
      out = store(app, src, r, raw, payload, key, {}, warning(m.bad, true))
      m.bad = ["*"]
    }
    if (out.conflict) return reject(409, "Idempotency key reused with a different payload")
    if (!src.getString("last_received") || Date.now() - Date.parse(src.getString("last_received")) > 60000)
      try {
        src.set("last_received", now())
        app.save(src)
      } catch (x) {}
    const body = { id: out.id }
    if (out.duplicate) body.duplicate = true
    if (m.bad.length && !out.duplicate)
      body.warning = m.bad[0] === "*" ? "Mappings rejected" : "Mapping skipped for " + m.bad.join(", ")
    return e.json(out.duplicate ? 200 : 201, body)
  } catch (err) {
    const st = err && err.status
    if (st && st >= 400 && st < 500) return reject(st, String(err.message).slice(0, 200))
    return reject(503, "Storage unavailable")
  }
}
module.exports = { manage, receive, plan, check }
