// Poll feed: an authenticated GET the receiver makes, with a client-held checkpoint. Events are the same items webhooks queue.
const a = require(__hooks + "/app_sr_auth.js")
const HEADER = "X-Stasharoo-Feed-Key"
const RETAIN_MS = 86400000,
  HARD_CAP = 5000,
  MAX_WAIT = 25,
  DEFAULT_WAIT = 20,
  MAX_LIMIT = 200,
  DEFAULT_LIMIT = 100,
  MAX_BYTES = 1048576
const WAITS_PER_KEY = 2,
  WAITS_TOTAL = 6,
  MAX_RECEIVERS = 20
const env = (k) => String($os.getenv(k) || "")
// Tests may lower, never raise, the documented bounds.
function lowered(def, k) {
  const n = Number(env(k))
  return Number.isFinite(n) && n > 0 && n < def ? n : def
}
const retainMs = () => lowered(RETAIN_MS, "OUTBOUND_FEED_MAX_AGE_MS"),
  hardCap = () => lowered(HARD_CAP, "OUTBOUND_FEED_MAX_EVENTS")
function head(app) {
  const c = a.first(app, "sr_counters", "counter_key = {:k}", { k: "event_cursor" })
  return c ? c.getInt("value") : 0
}
function items(app, d, after, limit) {
  return a.list(app, "sr_outbound_items", "dest = {:d} && cursor > {:c}", { d: d.id, c: after }, "cursor", limit)
}
// ---- Retention (runs inside the writer's transaction, and lazily on read) ----
function trim(app, d) {
  // Start from the stored floor: an earlier trim's floor must not be lost when this pass deletes nothing
  // (the aged-out events' checkpoints have to stay expired).
  let floor = d.getInt("pruned_to")
  const cutoff = Date.now() - retainMs()
  for (;;) {
    const old = a.list(app, "sr_outbound_items", "dest = {:d} && at < {:t}", { d: d.id, t: cutoff }, "cursor", 200)
    if (!old.length) break
    for (const it of old) {
      floor = Math.max(floor, it.getInt("cursor"))
      app.delete(it)
    }
  }
  const over = app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id })) - hardCap()
  if (over > 0)
    for (const it of a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "cursor", over)) {
      floor = Math.max(floor, it.getInt("cursor"))
      app.delete(it)
    }
  if (floor > d.getInt("pruned_to")) {
    d.set("pruned_to", floor)
    app.save(d)
  }
}
// Settings that decide what a feed holds: changing them forgets old events, so older checkpoints are reported expired.
// The stored values are passed in (`before`, read before the edit was applied): the record being saved already
// carries the new ones and record.original() was observed to equal them while this update runs.
function changed(app, d, before) {
  if (
    ["events", "fields"].some((k) => before[k] !== d.getString(k)) ||
    !!before.enabled !== d.getBool("enabled")
  )
    reset(app, d)
}
function reset(app, d) {
  for (;;) {
    const l = a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "cursor", 500)
    if (!l.length) break
    for (const it of l) app.delete(it)
  }
  d.set("pruned_to", head(app))
}
function info(app, d) {
  const oldest = a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "cursor", 1)[0]
  const receivers = a
    .list(app, "sr_outbound_keys", "feed = {:d}", { d: d.id }, "created", 100)
    .map((k) => ({
      id: k.id,
      name: k.getString("label"),
      revoked: k.getBool("revoked"),
      last_used: k.getString("last_used"),
      created: k.getString("created"),
    }))
  return {
    path: "/outbound/v1/feed",
    header: HEADER,
    retained: app.countRecords("sr_outbound_items", $dbx.hashExp({ dest: d.id })),
    oldest_event: oldest ? oldest.getString("event_id") : "",
    retention: { max_hours: 24, max_events: HARD_CAP },
    receivers,
  }
}
// ---- Receiver keys -------------------------------------------------------------
function mintKey(app, d, name) {
  if (app.countRecords("sr_outbound_keys", $dbx.hashExp({ feed: d.id, revoked: false })) >= MAX_RECEIVERS)
    a.fail(409, "Too many active receivers on this feed")
  const secret = a.secret(),
    k = a.save(app, "sr_outbound_keys", { feed: d.id, label: name, digest: $security.sha256(secret), revoked: false })
  return { id: k.id, name, token: "srf_" + k.id + "." + secret }
}
function revokeKey(app, d, id) {
  const k = /^[a-z0-9]{15}$/.test(String(id)) ? a.byId(app, "sr_outbound_keys", String(id)) : null
  if (!k || k.getString("feed") !== d.id) a.fail(404, "Receiver not found")
  a.save(app, "sr_outbound_keys", { revoked: true, digest: $security.sha256(a.secret()) }, k)
  return { id: k.id, revoked: true }
}
// ---- Checkpoints: opaque, bound to the feed by an HMAC under the feed's own salt --------
function mac(d, cursor) {
  return $security.hs256("feed:" + d.id + ":" + cursor, d.getString("salt")).slice(0, 32)
}
function checkpoint(d, cursor) {
  return "c1." + cursor.toString(36) + "." + mac(d, cursor)
}
function parse(d, text) {
  const m = /^c1\.([0-9a-z]{1,12})\.([a-f0-9]{32})$/.exec(String(text))
  if (!m) return null
  const cursor = parseInt(m[1], 36)
  return Number.isSafeInteger(cursor) && $security.equal(mac(d, cursor), m[2]) ? cursor : null
}
// ---- Wait slots, shared by all VMs through the app store ------------------------------
function acquire(store, keyId) {
  const got = []
  const take = (name) => {
    let mine = false
    store.getOrSet(name, () => {
      mine = true
      return 1
    })
    if (mine) got.push(name)
    return mine
  }
  let ok = false
  for (let i = 0; i < WAITS_PER_KEY && !ok; i++) ok = take("outbound:wait:" + keyId + ":" + i)
  if (ok) {
    ok = false
    for (let i = 0; i < WAITS_TOTAL && !ok; i++) ok = take("outbound:wait:all:" + i)
  }
  if (!ok) {
    for (const n of got) store.remove(n)
    return null
  }
  return got
}
function activeWaits(app, keyId) {
  let n = 0
  for (let i = 0; i < WAITS_PER_KEY; i++) if (app.store().has("outbound:wait:" + keyId + ":" + i)) n++
  return n
}
function reply(e, status, body, headers) {
  e.response.header().set("Cache-Control", "no-store")
  for (const k of Object.keys(headers || {})) e.response.header().set(k, headers[k])
  return e.json(status, body)
}
function authenticate(app, e) {
  const token = String(e.request.header.get(HEADER) || ""),
    m = /^srf_([a-z0-9]{15})\.([a-f0-9]{64})$/.exec(token)
  const k = m ? a.byId(app, "sr_outbound_keys", m[1]) : null
  const good =
    $security.equal(k ? k.getString("digest") : "0".repeat(64), $security.sha256(m ? m[2] : "")) &&
    !!k &&
    !k.getBool("revoked")
  return good ? k : null
}
function intParam(q, name, def, min, max) {
  const raw = q.get(name)
  if (!raw) return def
  const n = Number(raw)
  if (!/^\d{1,6}$/.test(raw) || n < min || n > max) throw { status: 422, message: "Invalid " + name }
  return n
}
function feed(e) {
  const app = e.app
  if (e.request.method !== "GET") return reply(e, 405, { error: "GET required" }, { Allow: "GET" })
  const key = authenticate(app, e)
  if (!key) return reply(e, 401, { error: "Unauthorized", code: "unauthorized" })
  const feedId = key.getString("feed"),
    load = () => a.byId(app, "sr_outbound", feedId)
  let d = load(),
    r = d && a.byId(app, "sr_resources", d.getString("resource"))
  if (!d || d.getString("kind") !== "feed" || !r || r.getString("trashed_at"))
    return reply(e, 404, { error: "Feed unavailable", code: "feed_unavailable" })
  if (!d.getBool("enabled")) return reply(e, 409, { error: "Feed is paused", code: "feed_paused" })
  const q = e.request.url.query()
  let wait, limit, cursor
  try {
    const start = q.get("start") || null,
      cp = q.get("checkpoint") || null
    wait = intParam(q, "wait", DEFAULT_WAIT, 0, MAX_WAIT)
    limit = intParam(q, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT)
    if (start !== null && !["live", "catch_up"].includes(start))
      throw { status: 422, message: "start must be live or catch_up" }
    if (cp !== null) {
      if (start !== null) throw { status: 422, message: "Send start or checkpoint, not both" }
      cursor = parse(d, cp)
      if (cursor === null) return reply(e, 400, { error: "Invalid checkpoint", code: "invalid_checkpoint" })
    }
  } catch (err) {
    if (err && err.status) return reply(e, err.status, { error: err.message })
    throw err
  }
  const expired = () =>
    reply(e, 410, {
      error:
        "Checkpoint expired: events were removed before it was read. Restart with start=live (skip ahead) or start=catch_up (oldest retained event).",
      code: "checkpoint_expired",
    })
  // Age out first so an expired checkpoint is reported rather than served stale events.
  const oldest = a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "cursor", 1)[0]
  if (oldest && oldest.getInt("at") < Date.now() - retainMs()) {
    app.runInTransaction((tx) => trim(tx, tx.findRecordById("sr_outbound", d.id)))
    d = load()
  }
  if (cursor === undefined) {
    if (q.get("start") === "catch_up") {
      const first = a.list(app, "sr_outbound_items", "dest = {:d}", { d: d.id }, "cursor", 1)[0]
      cursor = first ? first.getInt("cursor") - 1 : head(app)
    } else cursor = head(app)
  } else if (cursor < d.getInt("pruned_to") || cursor > head(app)) return expired()
  const store = app.store(),
    slots = wait > 0 ? acquire(store, key.id) : []
  if (!slots)
    return reply(
      e,
      429,
      { error: "Too many waiting requests for this receiver or this server", code: "too_many_waits" },
      { "Retry-After": "2" },
    )
  try {
    const stopAt = Date.now() + wait * 1000,
      ctx = e.request.context()
    let checked = Date.now(),
      seen = store.get("outbound:seq")
    for (;;) {
      const h = head(app),
        found = items(app, d, cursor, limit + 1)
      if (found.length || Date.now() >= stopAt || (ctx && ctx.err())) {
        const out = []
        let bytes = 0,
          last = cursor
        for (const it of found.slice(0, limit)) {
          const p = a.json(it, "payload", {}),
            n = JSON.stringify(p).length
          if (out.length && bytes + n > MAX_BYTES) break
          out.push(p)
          bytes += n
          last = it.getInt("cursor")
        }
        const more = found.length > out.length
        app.runInTransaction((tx) => {
          const k = a.byId(tx, "sr_outbound_keys", key.id)
          if (k && (!k.getString("last_used") || Date.now() - Date.parse(k.getString("last_used")) > 60000)) {
            k.set("last_used", new Date().toISOString())
            tx.save(k)
          }
        })
        return reply(e, 200, {
          events: out,
          checkpoint: checkpoint(d, out.length ? last : Math.max(cursor, h)),
          has_more: more,
        })
      }
      // Wake on a committed event, or recheck once a second in case a wake-up was missed.
      let ticks = 0
      while (Date.now() < stopAt && ticks < 10 && store.get("outbound:seq") === seen && !(ctx && ctx.err())) {
        sleep(100)
        ticks++
      }
      seen = store.get("outbound:seq")
      if (Date.now() - checked >= 1000) {
        checked = Date.now()
        const k = a.byId(app, "sr_outbound_keys", key.id)
        d = load()
        if (!k || k.getBool("revoked")) return reply(e, 401, { error: "Unauthorized", code: "unauthorized" })
        if (!d || !d.getBool("enabled")) return reply(e, 409, { error: "Feed is paused", code: "feed_paused" })
        if (cursor < d.getInt("pruned_to")) return expired()
      }
    }
  } finally {
    for (const n of slots) store.remove(n)
  }
}
module.exports = { feed, trim, changed, reset, info, mintKey, revokeKey, head, activeWaits, HEADER }
