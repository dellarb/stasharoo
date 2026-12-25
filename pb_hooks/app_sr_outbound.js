// Outbound: committed row-added/row-updated events delivered to a webhook (and, in app_sr_outbound_feed.js, a poll feed).
// Events are written inside the row's own transaction, only for tables with an enabled destination; delivery happens later.
const a = require(__hooks + "/app_sr_auth.js")
const s = require(__hooks + "/app_sr_schema.js")
const rt = require(__hooks + "/app_sr_routes.js")
// Webhook delivery is attempted inside the writing request, after its transaction commits and before the
// response is written; there is no scheduler or background retry. A failed event is retried by the next
// write that emits to the same destination, and fails permanently after MAX_ATTEMPTS failed attempts;
// failed events are kept (bounded) for an explicit replay.
const TYPES = ["row_added", "row_updated"],
  KINDS = ["webhook", "feed"]
const MAX_PENDING = 500,
  MAX_FAILED = 500,
  MAX_ATTEMPTS = 3,
  MAX_PASS = 3,
  MAX_DATA = 1048576,
  REQ_KEY = "outbound:req:key"
const env = (k) => String($os.getenv(k) || "")
// ---- Endpoint safety -------------------------------------------------------
function v4(h) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return null
  const o = m.slice(1).map(Number)
  return o.some((n, i) => n > 255 || String(n) !== m[i + 1]) ? null : o
}
function v6(h) {
  h = h.toLowerCase()
  if (!/^[0-9a-f:.]+$/.test(h) || h.indexOf(":::") >= 0) return null
  let tail = []
  const dot = h.lastIndexOf(".")
  if (dot >= 0) {
    const i = h.lastIndexOf(":"),
      q = v4(h.slice(i + 1))
    if (!q) return null
    tail = [(q[0] << 8) | q[1], (q[2] << 8) | q[3]]
    h = h.slice(0, i + 1) + "0:0"
  }
  const parts = h.split("::")
  if (parts.length > 2) return null
  const grp = (t) => (t === "" ? [] : t.split(":"))
  const head = grp(parts[0]),
    rest = parts.length === 2 ? grp(parts[1]) : []
  if (parts.length === 1 && head.length !== 8) return null
  if (parts.length === 2 && head.length + rest.length > 7) return null
  const all = parts.length === 1 ? head : head.concat(Array(8 - head.length - rest.length).fill("0"), rest)
  if (all.some((x) => !/^[0-9a-f]{1,4}$/.test(x))) return null
  const g = all.map((x) => parseInt(x, 16))
  if (tail.length) {
    g[6] = tail[0]
    g[7] = tail[1]
  }
  return g
}
function publicV4(o) {
  const [a1, b] = o
  if (a1 === 0 || a1 === 10 || a1 === 127 || a1 >= 224) return false
  if (a1 === 100 && b >= 64 && b <= 127) return false
  if (a1 === 169 && b === 254) return false
  if (a1 === 172 && b >= 16 && b <= 31) return false
  if (a1 === 192 && (b === 0 || b === 168 || (b === 88 && o[2] === 99))) return false
  if (a1 === 198 && (b === 18 || b === 19 || (b === 51 && o[2] === 100))) return false
  if (a1 === 203 && b === 0 && o[2] === 113) return false
  return true
}
function publicV6(g) {
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0xffff || g[5] === 0))
    return g[5] === 0xffff && publicV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255])
  if ((g[0] & 0xe000) !== 0x2000) return false
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return false
  if (g[0] === 0x2002 || g[0] === 0x3fff) return false
  return true
}
function publicIp(ip) {
  const o = v4(ip)
  if (o) return publicV4(o)
  const g = v6(ip)
  return !!g && publicV6(g)
}
function allowPrivate() {
  return env("OUTBOUND_ALLOW_PRIVATE") === "1"
}
function parseUrl(url) {
  if (typeof url !== "string" || url.length > 2000) a.fail(422, "Enter an https URL")
  const m = /^https:\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?((?:[\/?][^\s#@"\\]*)?)$/.exec(url)
  if (!m) a.fail(422, "Enter an https URL without credentials or fragment")
  let host = m[1]
  const port = m[2] ? Number(m[2]) : 443
  if (port < 1 || port > 65535) a.fail(422, "Invalid port")
  const literal = host[0] === "[" ? host.slice(1, -1) : host
  if (host[0] === "[") {
    if (!v6(literal)) a.fail(422, "Invalid address")
  } else if (/^[0-9.]+$/.test(host)) {
    if (!v4(host)) a.fail(422, "Invalid address")
  } else {
    const last = host.replace(/\.$/, "").split(".").pop()
    if (!/[a-zA-Z]/.test(last) || /^0x/i.test(last) || host.startsWith(".") || host.includes(".."))
      a.fail(422, "Invalid host name")
  }
  return { host: literal, bracket: host[0] === "[", port, path: m[3] || "/" }
}
// Addresses the endpoint resolves to; every one must be public unless the operator opted out.
function resolve(host) {
  if (v4(host) || v6(host)) return [host]
  let out = ""
  try {
    out = toString($os.cmd("timeout", "5", "getent", "ahosts", host).output())
  } catch (e) {
    return []
  }
  const ips = []
  for (const line of out.split("\n")) {
    const ip = line.split(/\s+/)[0]
    if (ip && (v4(ip) || v6(ip)) && !ips.includes(ip)) ips.push(ip)
  }
  return ips
}
function safeTarget(url) {
  const t = parseUrl(url),
    ips = resolve(t.host)
  if (!ips.length) a.fail(422, "Host does not resolve")
  if (!allowPrivate() && ips.some((ip) => !publicIp(ip)))
    a.fail(422, "Endpoint resolves to a private or internal address")
  t.ips = ips
  return t
}
// ---- Events ----------------------------------------------------------------
function hasDest(app, r) {
  return a.first(app, "sr_outbound", "resource = {:r} && enabled = true", { r: r.id })
}
function changedKeys(delta) {
  return new Set(Object.keys(delta || {}).map((k) => delta[k].key))
}
// Called from rows.mutate inside the row's transaction, so a rollback discards the event with the row.
function emit(app, r, ev, op, row, after, delta) {
  const dests = a.list(app, "sr_outbound", "resource = {:r} && enabled = true", { r: r.id }, "", 50)
  if (!dests.length) return
  const type = op === "create" ? "row_added" : "row_updated",
    defs = s.columns(r),
    changed = changedKeys(delta)
  for (const d of dests) {
    if (!a.json(d, "events", []).includes(type)) continue
    const keys = a.json(d, "fields", []).filter((k) => defs.some((c) => c.key === k && c.type !== "file"))
    if (type === "row_updated" && a.json(d, "fields", []).length && !keys.some((k) => changed.has(k))) continue
    const evt = {
      id: "evt_" + ev.id,
      type,
      table: r.getString("slug"),
      row_id: row.id,
      revision: row.getInt("revision"),
      time: new Date().toISOString(),
    }
    if (keys.length) {
      const data = {}
      for (const k of keys) data[k] = after[k] === undefined ? null : after[k]
      if (JSON.stringify(data).length > MAX_DATA) {
        evt.data_omitted = "too_large"
      } else evt.data = data
    }
    const kind = d.getString("kind")
    if (kind === "webhook") {
      if (app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id, failed: false })) >= MAX_PENDING) {
        d.set("dropped", d.getInt("dropped") + 1)
        d.set("last_failure", { at: evt.time, event_id: evt.id, error: "queue_full" })
        app.save(d)
        continue
      }
    }
    a.save(app, "sr_outbound_items", {
      dest: d.id,
      cursor: ev.getInt("cursor"),
      event_id: evt.id,
      payload: evt,
      attempts: 0,
      at: Date.now(),
    })
    if (kind === "feed") require(__hooks + "/app_sr_outbound_feed.js").trim(app, d)
    else enqueue(app, d.id)
  }
}
// Destinations whose events were written in this request; rt.write delivers them after the commit.
function enqueue(app, dest) {
  const store = app.store(),
    k = store.get(REQ_KEY)
  if (!k) return
  const list = store.get(k) || []
  if (!list.includes(dest)) list.push(dest)
  store.set(k, list)
}
// ---- Delivery --------------------------------------------------------------
function quote(v) {
  return '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'
}
function failClass(rc, code) {
  if (rc === 0) return code >= 300 && code < 400 ? "redirect_not_followed_" + code : "http_" + code
  return (
    {
      6: "dns",
      7: "connect",
      28: "timeout",
      35: "tls",
      51: "tls",
      58: "tls",
      60: "tls",
      56: "connection_reset",
      52: "empty_reply",
      47: "redirect_not_followed",
    }[rc] || "network_error"
  )
}
// One POST. curl is used because $http.send follows redirects and cannot pin the resolved address.
function post(d, payload) {
  let t
  try {
    t = safeTarget(d.getString("url"))
  } catch (e) {
    return { ok: false, error: "blocked_endpoint" }
  }
  const ip = t.ips[0],
    id = $security.randomStringWithAlphabet(16, "abcdefghijklmnop"),
    dir = $os.tempDir()
  const cfg = dir + "/sr-ob-" + id + ".cfg",
    body = dir + "/sr-ob-" + id + ".json"
  try {
    const token = a.unseal(d.getString("token"))
    $os.writeFile(body, JSON.stringify(payload), 0o600)
    $os.writeFile(
      cfg,
      [
        "url = " + quote("https://" + (t.bracket ? "[" + t.host + "]" : t.host) + ":" + t.port + t.path),
        'request = "POST"',
        'header = "Content-Type: application/json"',
        "header = " + quote("Idempotency-Key: " + payload.id),
        "header = " + quote("X-Stasharoo-Event-Id: " + payload.id),
        token ? "header = " + quote("Authorization: Bearer " + token) : "",
        "data-binary = " + quote("@" + body),
      ].join("\n"),
      0o600,
    )
    const args = [
      "-q",
      "--config",
      cfg,
      "--silent",
      "--max-time",
      "10",
      "--connect-timeout",
      "5",
      "--max-redirs",
      "0",
      "--proto",
      "=https",
      "--tlsv1.2",
      "--noproxy",
      "*",
      "--output",
      "/dev/null",
      "--write-out",
      "%{http_code}",
      "--resolve",
      t.host + ":" + t.port + ":" + ip,
    ]
    if (env("OUTBOUND_CA_FILE")) args.push("--cacert", env("OUTBOUND_CA_FILE"))
    const out = toString($os.cmd("sh", "-c", 'curl "$@"; echo " rc=$?"', "sh", ...args).output())
    const m = /^(\d{3})\s+rc=(\d+)/.exec(out.trim()) || /rc=(\d+)/.exec(out)
    const code = m && m.length === 3 ? Number(m[1]) : 0,
      rc = m ? Number(m[m.length - 1]) : 1
    if (rc === 0 && code >= 200 && code < 300) return { ok: true }
    return { ok: false, error: failClass(rc, code) }
  } catch (e) {
    return { ok: false, error: "network_error" }
  } finally {
    try {
      $os.remove(cfg)
    } catch (e) {}
    try {
      $os.remove(body)
    } catch (e) {}
  }
}
function recordFailure(app, d, item, error) {
  const n = item.getInt("attempts") + 1,
    now = new Date().toISOString()
  // An event fails permanently on its MAX_ATTEMPTS-th failed attempt; the bounded record is kept for replay.
  if (n < MAX_ATTEMPTS) {
    item.set("attempts", n)
    app.save(item)
    return
  }
  item.set("attempts", n)
  item.set("failed", true)
  app.save(item)
  const extra = app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id, failed: true })) - MAX_FAILED
  if (extra > 0)
    for (const old of a.list(app, "sr_outbound_items", "dest = {:d} && failed = true", { d: d.id }, "cursor", extra))
      app.delete(old)
  d.set("failed_total", d.getInt("failed_total") + 1)
  d.set("last_failure", { at: now, event_id: item.getString("event_id"), error, attempts: n })
  app.save(d)
  return true
}
// Up to MAX_PASS attempts per request per destination: pending events are tried in order; a failure stops
// delivery for this destination so order is kept, and later events wait for the next write.
function deliver(app, d) {
  for (const item of a.list(app, "sr_outbound_items", "dest = {:d} && failed = false", { d: d.id }, "cursor", MAX_PASS)) {
    const res = post(d, a.json(item, "payload", {}))
    if (!res.ok) {
      recordFailure(app, d, item, res.error)
      return
    }
    app.delete(item)
    d.set("last_success", new Date().toISOString())
    app.save(d)
  }
}
// Run by rt.write after the transaction committed, so only committed events are delivered, once per
// destination per request, before the response is returned. Never throws: the write has already succeeded.
function flush(app, key) {
  const store = app.store()
  store.remove(REQ_KEY)
  if (!key) return
  const list = store.get(key) || []
  store.remove(key)
  for (const id of list) {
    const d = a.byId(app, "sr_outbound", id)
    if (!d || d.getString("kind") !== "webhook" || !d.getBool("enabled")) continue
    const r = a.byId(app, "sr_resources", d.getString("resource"))
    if (!r || r.getString("trashed_at")) continue
    try {
      app.runInTransaction((tx) => deliver(tx, tx.findRecordById("sr_outbound", id)))
    } catch (e) {
      console.warn("Stasharoo webhook delivery failed")
    }
  }
}
// ---- Management API --------------------------------------------------------
function info(app, d, r) {
  const o = {
    id: d.id,
    kind: d.getString("kind"),
    name: d.getString("label"),
    table: { id: r.id, slug: r.getString("slug"), name: r.getString("label") },
    enabled: d.getBool("enabled"),
    events: a.json(d, "events", []),
    fields: a.json(d, "fields", []),
    created: d.getString("created"),
  }
  const fail = a.json(d, "last_failure", null)
  if (d.getString("kind") === "webhook") {
    Object.assign(o, {
      url: d.getString("url"),
      has_token: !!d.getString("token"),
      pending: app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id, failed: false })),
      replayable: app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id, failed: true })),
      failed_total: d.getInt("failed_total"),
      dropped: d.getInt("dropped"),
      last_failure: fail,
      last_success: d.getString("last_success"),
    })
  } else Object.assign(o, require(__hooks + "/app_sr_outbound_feed.js").info(app, d))
  return o
}
function own(app, p, id) {
  const d = /^[a-z0-9]{15}$/.test(String(id)) ? a.byId(app, "sr_outbound", String(id)) : null,
    r = d && a.byId(app, "sr_resources", d.getString("resource"))
  if (!r || r.getString("trashed_at")) a.fail(404, "Destination not found")
  a.requirePerm(app, p, r, "manage_structure", "read")
  return { d, r }
}
function remove(app, d) {
  for (;;) {
    const items = a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "", 500)
    if (!items.length) break
    for (const it of items) app.delete(it)
  }
  let hasKeys = true
  try {
    app.findCollectionByNameOrId("sr_outbound_keys")
  } catch (e) {
    hasKeys = false
  }
  if (hasKeys) for (const k of a.list(app, "sr_outbound_keys", "feed = {:d}", { d: d.id }, "", 1000)) app.delete(k)
  app.delete(d)
}
function parseEvents(v) {
  if (!Array.isArray(v) || !v.length || v.some((x) => !TYPES.includes(x)))
    a.fail(422, "Choose row_added and/or row_updated")
  return TYPES.filter((x) => v.includes(x))
}
function parseFields(r, v) {
  if (v === undefined || v === null) return []
  const defs = s.columns(r)
  if (
    !Array.isArray(v) ||
    v.length > 100 ||
    v.some((k) => typeof k !== "string" || !defs.some((c) => c.key === k && c.type !== "file"))
  )
    a.fail(422, "Fields must be existing non-file columns")
  return [...new Set(v)]
}
function parseToken(v) {
  if (v === "" || v === null) return ""
  if (typeof v !== "string" || !/^[-A-Za-z0-9._~+=/]{1,512}$/.test(v))
    a.fail(422, "Token must be 1–512 URL-safe characters")
  return v
}
function name(v) {
  if (typeof v !== "string" || !v.trim() || v.length > 200) a.fail(422, "Invalid name")
  return v.trim()
}
function manage(e, op) {
  // Stored feed settings, read before an edit changes them: see outbound_feed.changed().
  const before = () => {
    const id = rt.path(e, "id"),
      d = /^[a-z0-9]{15}$/.test(id) ? a.byId(e.app, "sr_outbound", id) : null
    return d ? { events: d.getString("events"), fields: d.getString("fields"), enabled: d.getBool("enabled") } : {}
  }
  if (op === "list")
    return rt.read(e, (app, p) => ({
      destinations: a
        .list(app, "sr_outbound", "id != ''", {}, "label", 1000)
        .map((d) => [d, a.byId(app, "sr_resources", d.getString("resource"))])
        .filter(
          ([d, r]) =>
            r &&
            !r.getString("trashed_at") &&
            a.effective(app, p, r).includes("manage_structure") &&
            a.effective(app, p, r).includes("read"),
        )
        .map(([d, r]) => info(app, d, r)),
    }))
  return rt.write(e, (app, p, b) => {
    if (op === "create") {
      if (!KINDS.includes(b.kind)) a.fail(422, "Invalid kind")
      if (typeof b.table !== "string") a.fail(422, "Choose a table")
      const r = a.resource(app, p, "tables", b.table)
      a.requirePerm(app, p, r, "manage_structure", "read")
      const label = name(b.name)
      if (a.first(app, "sr_outbound", "resource = {:r} && label = {:l}", { r: r.id, l: label }))
        a.fail(409, "A destination with this name already exists on the table")
      const v = {
        kind: b.kind,
        resource: r.id,
        label,
        enabled: b.enabled !== false,
        events: parseEvents(b.events),
        fields: parseFields(r, b.fields),
        failed_total: 0,
        dropped: 0,
      }
      if (b.kind === "webhook") {
        safeTarget(b.url)
        v.url = b.url
        v.token = b.token === undefined ? "" : a.seal(parseToken(b.token))
      } else {
        if ("url" in b || "token" in b) a.fail(422, "Only webhooks have a URL or token")
        v.salt = a.secret()
        v.pruned_to = require(__hooks + "/app_sr_outbound_feed.js").head(app)
      }
      const d = a.save(app, "sr_outbound", v)
      a.event(app, p, r, "outbound_created", "", { destination: d.id, kind: d.getString("kind"), name: label })
      return info(app, d, r)
    }
    const { d, r } = own(app, p, rt.path(e, "id")),
      feedMod = () => {
        if (d.getString("kind") !== "feed") a.fail(422, "Only poll feeds have receivers")
        return require(__hooks + "/app_sr_outbound_feed.js")
      }
    if (op === "replay") {
      if (d.getString("kind") !== "webhook" || !d.getBool("enabled"))
        a.fail(422, "Only an active webhook can replay failed events")
      const failed = a.list(app, "sr_outbound_items", "dest = {:d} && failed = true", { d: d.id }, "cursor", MAX_FAILED)
      for (const item of failed) {
        item.set("failed", false)
        item.set("attempts", 0)
        app.save(item)
      }
      d.set("failed_total", Math.max(0, d.getInt("failed_total") - failed.length))
      d.set("last_failure", null)
      app.save(d)
      a.event(app, p, r, "outbound_replayed", "", { destination: d.id, events: failed.length })
      enqueue(app, d.id)
      return info(app, d, r)
    }
    if (op === "receiver_create") {
      const k = feedMod().mintKey(app, d, name(b.name))
      a.event(app, p, r, "outbound_receiver_added", "", { destination: d.id, receiver: k.id, name: k.name })
      return k
    }
    if (op === "receiver_revoke") {
      const x = feedMod().revokeKey(app, d, rt.path(e, "key"))
      a.event(app, p, r, "outbound_receiver_revoked", "", { destination: d.id, receiver: x.id })
      return x
    }
    if (op === "delete") {
      a.event(app, p, r, "outbound_deleted", "", { destination: d.id, name: d.getString("label") })
      remove(app, d)
      return { id: d.id, deleted: true }
    }
    if ("name" in b) {
      const label = name(b.name)
      if (a.first(app, "sr_outbound", "resource = {:r} && label = {:l} && id != {:i}", { r: r.id, l: label, i: d.id }))
        a.fail(409, "A destination with this name already exists on the table")
      d.set("label", label)
    }
    if ("events" in b) d.set("events", parseEvents(b.events))
    if ("fields" in b) d.set("fields", parseFields(r, b.fields))
    if ("url" in b) {
      if (d.getString("kind") !== "webhook") a.fail(422, "Only webhooks have a URL")
      safeTarget(b.url)
      d.set("url", b.url)
    }
    if ("token" in b) {
      if (d.getString("kind") !== "webhook") a.fail(422, "Only webhooks have a token")
      d.set("token", a.seal(parseToken(b.token)))
    }
    if ("enabled" in b) {
      if (typeof b.enabled !== "boolean") a.fail(422, "Invalid enabled flag")
      d.set("enabled", b.enabled)
    }
    if (b.clear_failures === true) {
      d.set("failed_total", 0)
      d.set("dropped", 0)
      d.set("last_failure", null)
      for (const it of a.list(app, "sr_outbound_items", "dest = {:d} && failed = true", { d: d.id }, "", MAX_FAILED))
        app.delete(it)
    }
    if (d.getString("kind") === "feed") require(__hooks + "/app_sr_outbound_feed.js").changed(app, d, before())
    else if (!d.getBool("enabled"))
      for (const it of a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "", 100000)) app.delete(it)
    app.save(d)
    a.event(app, p, r, "outbound_updated", "", {
      destination: d.id,
      name: d.getString("label"),
      enabled: d.getBool("enabled"),
    })
    return info(app, d, r)
  })
}
module.exports = {
  remove,
  manage,
  emit,
  flush,
  REQ_KEY,
  safeTarget,
  publicIp,
  parseUrl,
  hasDest,
  info,
}
