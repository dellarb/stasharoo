// Outbound webhook delivery, against stock PocketBase and isolated local HTTPS receivers.
// Run with PB_BIN=/path/to/pocketbase RELEASE_DIR=/path/to/release node --test ...
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
import https from "node:https"
import { DatabaseSync } from "node:sqlite"
const PB = process.env.PB_BIN,
  release = resolve(process.env.RELEASE_DIR || "release")
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms, what) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail("timeout: " + what)
    await delay(200)
  }
}
const free = () =>
  new Promise((r) => {
    const s = createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port
      s.close(() => r(p))
    })
  })
function pki(dir) {
  const sh = (...a) => assert.equal(spawnSync("openssl", a, { cwd: dir, encoding: "utf8" }).status, 0, a.join(" "))
  sh(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "2",
    "-subj",
    "/CN=Test CA",
  )
  writeFileSync(join(dir, "san.cnf"), "subjectAltName=IP:127.0.0.1\n")
  sh("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=127.0.0.1")
  sh(
    "x509",
    "-req",
    "-in",
    "srv.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "srv.pem",
    "-days",
    "2",
    "-extfile",
    "san.cnf",
  )
  sh(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "rogue.key",
    "-out",
    "rogue.pem",
    "-days",
    "2",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
  )
}
// A receiver records every request; mode decides the answer.
async function receiver(dir, kind = "srv") {
  const r = { mode: "ok", hits: [], port: await free() }
  r.server = https.createServer(
    { key: readFileSync(join(dir, kind + ".key")), cert: readFileSync(join(dir, kind + ".pem")) },
    (q, s) => {
      let b = ""
      q.on("data", (d) => (b += d))
      q.on("end", () => {
        r.hits.push({ url: q.url, method: q.method, headers: q.headers, body: b })
        if (r.mode === "hang") return
        if (r.mode === "redirect") {
          s.writeHead(302, { Location: r.target })
          return s.end()
        }
        s.writeHead(r.mode === "ok" ? 200 : 503)
        s.end("{}")
      })
    },
  )
  await new Promise((ok) => r.server.listen(r.port, "127.0.0.1", ok))
  r.url = "https://127.0.0.1:" + r.port + "/hook"
  r.events = () => r.hits.map((h) => JSON.parse(h.body))
  return r
}
test(
  "outbound webhooks: eligibility, isolation, inline delivery, failures, replay, restart, endpoint safety",
  { skip: !PB, timeout: 420000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-out-")),
      certs = mkdtempSync(join(tmpdir(), "stasharoo-pki-")),
      p = await free()
    pki(certs)
    const base = "http://127.0.0.1:" + p
    const dirs = [
      "--dir=" + data,
      "--hooksDir=" + join(release, "pb_hooks"),
      "--migrationsDir=" + join(release, "pb_migrations"),
      "--publicDir=" + join(release, "pb_public"),
      "--encryptionEnv=PB_ENCRYPTION_KEY",
    ]
    let child,
      log = ""
    const rec = []
    const envFor = (extra) => ({
      ...process.env,
      APP_ENV: "development",
      PB_PUBLIC_URL: base,
      PB_ENCRYPTION_KEY: "stasharoo-runtime-test-key-12345",
      AUTH_METHODS: "password",
      SMTP_REQUIRED: "0",
      RATE_LIMITS: "off",
      BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
      BOOTSTRAP_ADMIN_PASSWORD: "admin-password-test",
      ...extra,
    })
    async function boot(extra) {
      child = spawn(PB, ["serve", "--http=127.0.0.1:" + p, ...dirs], { env: envFor(extra) })
      child.stdout.on("data", (d) => (log += d))
      child.stderr.on("data", (d) => (log += d))
      await until(
        async () => {
          try {
            return (await fetch(base + "/api/health")).ok
          } catch {
            return false
          }
        },
        30000,
        "pb ready",
      )
    }
    async function stop() {
      const c = child
      child = null
      c.kill("SIGTERM")
      await new Promise((r) => c.once("exit", r))
    }
    async function api(path, method = "GET", body, token, expected = 200) {
      const r = await fetch(base + path, {
        method,
        headers: {
          ...(token ? { Authorization: token } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const result = await r.json().catch(() => null)
      assert.equal(r.status, expected, method + " " + path + " " + JSON.stringify(result) + "\n" + log.slice(-1500))
      return result
    }
    const v = "/api/v1",
      R = []
    try {
      assert.equal(
        spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
          env: envFor({}),
          encoding: "utf8",
          timeout: 30000,
        }).status,
        0,
      )
      // ---- Endpoint safety, default configuration ------------------------------
      await boot({})
      const admin = (
        await api("/api/collections/users/auth-with-password", "POST", {
          identity: "admin@example.com",
          password: "admin-password-test",
        })
      ).token
      await api(
        v + "/tables",
        "POST",
        {
          slug: "orders",
          name: "Orders",
          columns: [
            { key: "amount", type: "integer" },
            { key: "email", type: "email" },
            { key: "note", type: "text" },
          ],
        },
        admin,
      )
      const mk = (b, expected = 200) =>
        api(v + "/outbound", "POST", { kind: "webhook", table: "orders", events: ["row_added"], ...b }, admin, expected)
      for (const [i, url] of [
        "https://127.0.0.1/x",
        "https://localhost/x",
        "https://[::1]/x",
        "https://10.1.2.3/x",
        "https://169.254.169.254/latest",
        "https://192.168.0.1/",
        "https://172.16.0.9/",
        "https://100.64.0.1/",
        "https://0.0.0.0/",
        "https://[::ffff:127.0.0.1]/",
        "https://[fd00::1]/",
        "https://[fe80::1]/",
        "https://2130706433/",
        "https://0x7f.0.0.1/",
        "https://127.1/",
      ].entries()) {
        const e = await mk({ name: "bad" + i, url }, 422)
        assert.ok(e.error, url)
      }
      for (const [i, url] of [
        "http://example.com/x",
        "ftp://example.com",
        "https://user:pw@example.com/",
        "https://example.com/#frag",
        "example.com",
        "https://exa mple.com/",
      ].entries())
        await mk({ name: "shape" + i, url }, 422)
      await mk({ name: "noevents", url: "https://example.com/", events: [] }, 422)
      await mk({ name: "badtok", url: "https://example.com/", token: "a b" }, 422)
      await mk({ name: "badfield", url: "https://example.com/", fields: ["nope"] }, 422)
      assert.equal((await api(v + "/outbound", undefined, undefined, admin)).destinations.length, 0)
      await stop()
      // ---- Delivery ------------------------------------------------------------
      const db0 = new DatabaseSync(join(data, "data.db"), { readOnly: true })
      const items = () => db0.prepare("select count(*) n from sr_outbound_items").get().n
      await boot({
        OUTBOUND_ALLOW_PRIVATE: "1",
        OUTBOUND_CA_FILE: join(certs, "ca.pem"),
      })
      const info = async (id) =>
        (await api(v + "/outbound", undefined, undefined, admin)).destinations.find((d) => d.id === id)
      const A = await receiver(certs),
        B = await receiver(certs),
        C = await receiver(certs),
        D = await receiver(certs, "rogue"),
        E = await receiver(certs),
        T = await receiver(certs)
      R.push(A, B, C, D, E, T)
      const wa = await mk({
        name: "Amounts",
        url: A.url,
        token: "tok-secret-123",
        events: ["row_added", "row_updated"],
        fields: ["amount"],
      })
      const wb = await mk({ name: "Emails", url: B.url, fields: ["email"] })
      const wc = await mk({ name: "Bare", url: C.url, events: ["row_updated"] })
      assert.equal(wa.has_token, true)
      assert.ok(!JSON.stringify(wa).includes("tok-secret"))
      assert.equal(wb.has_token, false)
      assert.ok(!JSON.stringify(await api(v + "/outbound", undefined, undefined, admin)).includes("tok-secret"))
      await mk({ name: "Amounts", url: A.url }, 409)
      // Non-managers cannot see or create destinations.
      const key = await api(v + "/keys", "POST", { name: "reader" }, admin)
      await api(v + "/tables/orders/access/key/" + key.id, "PUT", { permissions: ["read"] }, admin)
      const kreq = (m, b) =>
        fetch(base + v + "/outbound", {
          method: m,
          headers: { "X-Stasharoo-Key": key.token, "Content-Type": "application/json" },
          body: b && JSON.stringify(b),
        }).then((r) => r.json().then((j) => ({ s: r.status, j })))
      assert.equal((await kreq("GET")).j.destinations.length, 0)
      assert.equal(
        (await kreq("POST", { kind: "webhook", table: "orders", name: "x", events: ["row_added"], url: A.url })).s,
        403,
      )
      const r1 = await api(
        v + "/tables/orders/rows",
        "POST",
        { amount: 5, email: "a@example.com", note: "private" },
        admin,
      )
      // Delivery is attempted once per request, after the transaction committed: already done when the
      // response arrives, and no queue row is left behind.
      assert.equal(A.hits.length, 1, "A delivered during the write request")
      assert.equal(B.hits.length, 1, "B delivered during the write request")
      assert.equal(items(), 0, "delivered items are not queued")
      const ea = A.events()[0],
        eb = B.events()[0]
      assert.equal(ea.type, "row_added")
      assert.equal(ea.table, "orders")
      assert.equal(ea.row_id, r1.id)
      assert.equal(ea.revision, 1)
      assert.match(ea.id, /^evt_[a-z0-9]{15}$/)
      assert.ok(Math.abs(Date.parse(ea.time) - Date.now()) < 120000)
      assert.deepEqual(ea.data, { amount: 5 })
      assert.deepEqual(eb.data, { email: "a@example.com" })
      assert.ok(!JSON.stringify(ea).includes("private") && !JSON.stringify(eb).includes("private"))
      assert.equal(A.hits[0].headers.authorization, "Bearer tok-secret-123")
      assert.equal(B.hits[0].headers.authorization, undefined)
      assert.equal(A.hits[0].method, "POST")
      assert.equal(A.hits[0].headers["content-type"], "application/json")
      assert.equal(A.hits[0].headers["idempotency-key"], ea.id)
      // Updates: only destinations whose events and allowlist match.
      await api(v + "/tables/orders/rows/" + r1.id, "PATCH", { note: "changed" }, admin) // not allowlisted for A; B and C ... C has no allowlist
      await api(v + "/tables/orders/rows/" + r1.id, "PATCH", { amount: 6 }, admin)
      assert.equal(A.hits.length, 2, "A updated")
      await until(() => C.hits.length >= 2, 30000, "updates")
      assert.deepEqual(A.events()[1], { ...A.events()[1], type: "row_updated", revision: 3, data: { amount: 6 } })
      assert.equal(C.hits.length, 2)
      assert.equal(C.events()[0].data, undefined, "no allowlist means no values")
      assert.deepEqual(
        C.events().map((e) => e.revision),
        [2, 3],
      )
      assert.equal(B.hits.length, 1, "row_updated not selected")
      // Rolled-back bulk: a later invalid operation discards every event of the batch.
      const before = [A.hits.length, B.hits.length, C.hits.length]
      await api(
        v + "/tables/orders/rows/bulk",
        "POST",
        {
          operations: [
            { operation: "create", data: { amount: 1, email: "x@example.com" } },
            { operation: "create", data: { amount: "bad" } },
          ],
        },
        admin,
        422,
      )
      await delay(1500)
      assert.deepEqual([A.hits.length, B.hits.length, C.hits.length], before)
      // Committed bulk: one event per row, in order.
      await api(
        v + "/tables/orders/rows/bulk",
        "POST",
        {
          operations: [
            { operation: "create", data: { amount: 11 } },
            { operation: "create", data: { amount: 12 } },
            { operation: "create", data: { amount: 13 } },
          ],
        },
        admin,
      )
      assert.equal(A.hits.length, 5)
      assert.deepEqual(
        A.events()
          .slice(2)
          .map((e) => e.data.amount),
        [11, 12, 13],
      )
      assert.equal(new Set(A.events().map((e) => e.id)).size, 5)
      // Upsert, import-style writes and deletes: delete emits nothing.
      assert.equal(B.hits.length, 4)
      const del = A.hits.length + B.hits.length + C.hits.length
      await api(v + "/tables/orders/rows/" + r1.id, "DELETE", {}, admin)
      await delay(1500)
      assert.equal(A.hits.length + B.hits.length + C.hits.length, del)
      // Tables without a destination collect nothing.
      await api(
        v + "/tables",
        "POST",
        { slug: "plain", name: "Plain", columns: [{ key: "n", type: "integer" }] },
        admin,
      )
      const n0 = db0.prepare("select count(*) n from sr_outbound_items").get().n
      await api(v + "/tables/plain/rows", "POST", { n: 1 }, admin)
      await api(v + "/tables/plain/rows/bulk", "POST", { operations: [{ operation: "create", data: { n: 2 } }] }, admin)
      assert.equal(db0.prepare("select count(*) n from sr_outbound_items").get().n, n0)
      // Inbound writes are ordinary row writes: envelope only, no row values.
      const inb = await api(v + "/inbound", "POST", { name: "Feed in", new_table: "Captured" }, admin)
      const cap = await api(
        v + "/outbound",
        "POST",
        { kind: "webhook", name: "Cap", table: "captured", events: ["row_added"], url: E.url },
        admin,
      )
      const sent = await fetch(base + inb.url, {
        method: "POST",
        headers: { [inb.header]: inb.secret, "Content-Type": "application/json" },
        body: JSON.stringify({ hello: "world" }),
      })
      assert.equal(sent.status, 201)
      assert.equal(E.hits.length, 1, "inbound event delivered during the capture request")
      assert.equal(E.events()[0].type, "row_added")
      assert.equal(E.events()[0].data, undefined)
      assert.equal(E.events()[0].table, "captured")
      assert.ok(!E.hits[0].body.includes("world"))
      // ---- Disabled destinations collect nothing; pending data is removed ------------
      const bb = B.hits.length
      await api(v + "/outbound/" + wb.id, "PATCH", { enabled: false }, admin)
      await api(v + "/tables/orders/rows", "POST", { amount: 20, email: "b@example.com" }, admin)
      assert.equal(A.hits.length, 6, "A delivered during the write request")
      assert.equal(B.hits.length, bb)
      await api(v + "/outbound/" + wb.id, "PATCH", { enabled: true }, admin)
      // ---- Receiver downtime never fails saves; a failure is recorded, not retried on a timer ----
      T.mode = "fail"
      const wt = await mk({ name: "Flaky", url: T.url, fields: ["amount"] })
      const tStart = Date.now()
      await api(v + "/tables/orders/rows", "POST", { amount: 77 }, admin)
      assert.ok(Date.now() - tStart < 12000, "save returns after the single attempt")
      assert.equal(T.hits.length, 1, "one attempt per write")
      await delay(1500)
      assert.equal(T.hits.length, 1, "no retry without another write")
      assert.equal((await info(wt.id)).pending, 1, "failed event kept as pending for the next write")
      // Another write retries the earlier event first; its failure holds back the new one, in order.
      await api(v + "/tables/orders/rows", "POST", { amount: 79 }, admin)
      assert.equal(T.hits.length, 2, "one retry of 77; 79 waits behind it")
      assert.deepEqual(
        T.events().map((e) => e.data.amount),
        [77, 77],
      )
      assert.equal(T.events()[1].id, T.events()[0].id, "retry keeps the event id")
      // The third failed attempt makes 77 fail permanently; 80 (created by the same write) waits behind 79.
      await api(v + "/tables/orders/rows", "POST", { amount: 80 }, admin)
      const failed77 = await info(wt.id)
      assert.equal(failed77.failed_total, 1, "77 failed after three failed attempts")
      assert.equal(failed77.replayable, 1)
      assert.match(failed77.last_failure.error, /^http_503$/)
      assert.match(failed77.last_failure.event_id, /^evt_/)
      assert.equal(failed77.pending, 2, "79 and 80 are still pending")
      T.mode = "ok"
      await api(v + "/tables/orders/rows", "POST", { amount: 81 }, admin)
      // 79 and 80 were both created before 81 was written; the write tries three items in queue order.
      const wtAfter = await info(wt.id)
      assert.equal(wtAfter.pending, 0, "queue drained on the next write (up to three deliveries)")
      assert.deepEqual(
        T.events().slice(-3).map((e) => e.data.amount),
        [79, 80, 81],
      )
      // ---- Restart: attempt counts persist with the items ----
      T.mode = "fail"
      await api(v + "/tables/orders/rows", "POST", { amount: 82 }, admin)
      assert.equal((await info(wt.id)).pending, 1)
      await stop()
      T.mode = "ok"
      await boot({
        OUTBOUND_ALLOW_PRIVATE: "1",
        OUTBOUND_CA_FILE: join(certs, "ca.pem"),
      })
      const tBefore = T.hits.length
      await api(v + "/tables/orders/rows", "POST", { amount: 83 }, admin)
      // The restarted process retries 82 and then delivers the new 83 in the same write.
      assert.equal(T.hits.length, tBefore + 2, "retry after restart")
      assert.deepEqual(
        T.events().slice(-2).map((e) => e.data.amount),
        [82, 83],
      )
      assert.equal((await info(wt.id)).pending, 0)
      // ---- Terminal failure surfaces on the destination -------------------------------
      const wr = await mk({ name: "Redirecting", url: A.url.replace("/hook", "/redir"), fields: ["amount"] })
      // Point the redirecting destination at its own receiver so redirects are observable.
      const RD = await receiver(certs)
      R.push(RD)
      RD.mode = "redirect"
      RD.target = A.url
      await api(v + "/outbound/" + wr.id, "PATCH", { url: RD.url }, admin)
      const aBefore = A.hits.length
      for (let i = 0; i < 3; i++) await api(v + "/tables/orders/rows", "POST", { amount: 99 }, admin)
      const failed = await info(wr.id)
      assert.match(failed.last_failure.error, /^redirect_not_followed_302$/)
      assert.match(failed.last_failure.event_id, /^evt_/)
      // A failed event at the head holds back later ones: the first three writes attempted 99 three times.
      assert.equal(failed.pending, 2)
      assert.equal(failed.failed_total, 1)
      assert.equal(RD.hits.length, 3, "three writes, one bounded attempt each")
      assert.equal(
        A.hits.filter((h, i) => i >= aBefore && h.url === "/hook" && JSON.parse(h.body).data.amount === 99).length,
        3,
        "only the Amounts destination saw 99 (once per write), redirect not followed",
      )
      // Untrusted TLS is a failure with a class, nothing leaked (it fails permanently on the third write).
      const wd = await mk({ name: "Rogue", url: D.url, fields: ["amount"] })
      for (let i = 0; i < 3; i++) await api(v + "/tables/orders/rows", "POST", { amount: 100 }, admin)
      const tls = await info(wd.id)
      assert.equal(tls.last_failure.error, "tls")
      assert.equal(D.hits.length, 0)
      assert.ok(!JSON.stringify(tls).includes("tok-secret"))
      await api(v + "/outbound/" + wd.id, "PATCH", { clear_failures: true }, admin)
      assert.equal((await info(wd.id)).failed_total, 0)
      // ---- Failed events are kept and replayed once the receiver is fixed ----------------
      const stuck = await info(wr.id)
      assert.ok(stuck.replayable >= 1)
      RD.mode = "ok"
      const sentBefore = RD.hits.length
      await api(v + "/outbound/" + wr.id + "/replay", "POST", {}, admin)
      // Replay clears the failure and re-queues the event; the same request delivers it and the next two
      // items (three per request), leaving the remaining ones for a later write or another replay.
      assert.equal(RD.hits.length, sentBefore + 3, "three items delivered during the replay request")
      for (let i = 0; i < 4 && (await info(wr.id)).pending > 0; i++)
        await api(v + "/outbound/" + wr.id + "/replay", "POST", {}, admin)
      assert.equal((await info(wr.id)).pending, 0, "repeated replay drained the queue")
      const replayed = RD.events().slice(sentBefore)
      assert.ok(
        replayed.some((e) => e.id === failed.last_failure.event_id),
        "same event id on replay",
      )
      const clean = await info(wr.id)
      assert.equal(clean.replayable, 0)
      assert.equal(clean.failed_total, 0)
      // ---- Bounded queue: a stalled receiver cannot grow storage or fail saves --------
      const H = await receiver(certs)
      R.push(H)
      H.mode = "hang"
      const wh = await mk({ name: "Hang", url: H.url, fields: ["amount"] })
      // A stalled receiver times out each write after the POST timeout; two bulk writes of 260 rows fill the
      // 500 pending cap, so the single row after them is dropped and counted.
      for (let b = 0; b < 2; b++)
        await api(
          v + "/tables/orders/rows/bulk",
          "POST",
          { operations: Array.from({ length: 260 }, (_, i) => ({ operation: "create", data: { amount: b * 260 + i } })) },
          admin,
        )
      await api(v + "/tables/orders/rows", "POST", { amount: 1000 }, admin)
      const full = await info(wh.id)
      assert.ok(full.pending <= 500)
      assert.ok(full.dropped >= 1)
      assert.equal(full.last_failure.error, "queue_full")
      db0.close()
      // ---- Credentials stay out of diagnostics ------------------------------------
      await stop()
      assert.ok(!log.includes("tok-secret-123"), "token in stdout")
      const logs = new DatabaseSync(join(data, "auxiliary.db"), { readOnly: true })
      assert.ok(!JSON.stringify(logs.prepare("select data,message from _logs").all()).includes("tok-secret-123"))
      logs.close()
      const db = new DatabaseSync(join(data, "data.db"), { readOnly: true })
      const ev = JSON.stringify(db.prepare("select delta from sr_events").all())
      assert.ok(!ev.includes("tok-secret-123"))
      db.close()
    } finally {
      child?.kill()
      for (const r of R) (r.server.closeAllConnections?.(), r.server.close())
      await delay(300)
      rmSync(data, { recursive: true, force: true })
      rmSync(certs, { recursive: true, force: true })
    }
  },
)
