// Outbound poll feed, against stock PocketBase.
// Run with PB_BIN=/path/to/pocketbase RELEASE_DIR=/path/to/release node --test ...
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
const PB = process.env.PB_BIN,
  release = resolve(process.env.RELEASE_DIR || "release")
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const free = () =>
  new Promise((r) => {
    const s = createServer()
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port
      s.close(() => r(p))
    })
  })
test(
  "outbound poll feed: live/catch-up, checkpoints, restart, expiry, auth isolation, bounds",
  { skip: !PB, timeout: 240000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-feed-")),
      p = await free(),
      base = "http://127.0.0.1:" + p
    const dirs = [
      "--dir=" + data,
      "--hooksDir=" + join(release, "pb_hooks"),
      "--migrationsDir=" + join(release, "pb_migrations"),
      "--publicDir=" + join(release, "pb_public"),
      "--encryptionEnv=PB_ENCRYPTION_KEY",
    ]
    let child,
      log = ""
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
      for (let i = 0; i < 150; i++) {
        try {
          if ((await fetch(base + "/api/health")).ok) return
        } catch {}
        await delay(200)
      }
      assert.fail("pb not ready")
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
    // The receiver side: one GET with its own key.
    async function poll(token, qs = "", { signal, header = "X-Stasharoo-Feed-Key" } = {}) {
      const t = Date.now(),
        r = await fetch(base + "/outbound/v1/feed" + (qs ? "?" + qs : ""), {
          headers: token ? { [header]: token } : {},
          signal,
        })
      const json = await r.json().catch(() => null)
      return {
        status: r.status,
        json,
        ms: Date.now() - t,
        retry: r.headers.get("retry-after"),
        cache: r.headers.get("cache-control"),
      }
    }
    const v = "/api/v1",
      ok = async (token, qs) => {
        const r = await poll(token, qs)
        assert.equal(r.status, 200, JSON.stringify(r.json))
        return r.json
      }
    try {
      assert.equal(
        spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
          env: envFor({}),
          encoding: "utf8",
          timeout: 30000,
        }).status,
        0,
      )
      const small = { OUTBOUND_FEED_MAX_EVENTS: "20" }
      await boot(small)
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
      const before = await api(
        v + "/tables/orders/rows",
        "POST",
        { amount: 1, email: "old@example.com", note: "before the feed existed" },
        admin,
      )
      const mk = (b, expected = 200) =>
        api(
          v + "/outbound",
          "POST",
          { kind: "feed", table: "orders", events: ["row_added", "row_updated"], ...b },
          admin,
          expected,
        )
      await mk({ name: "bad", url: "https://example.com/" }, 422)
      await mk({ name: "bad", events: [] }, 422)
      const F = await mk({ name: "Amounts", fields: ["amount"] }),
        G = await mk({ name: "Emails", events: ["row_added"], fields: ["email"] })
      assert.equal(F.kind, "feed")
      assert.equal(F.path, "/outbound/v1/feed")
      assert.equal(F.retention.max_hours, 24)
      assert.ok(F.retention.max_events > 0)
      const rcv = async (feed, name) => {
        const k = await api(v + "/outbound/" + feed.id + "/receivers", "POST", { name }, admin)
        assert.match(k.token, /^srf_[a-z0-9]{15}\.[a-f0-9]{64}$/)
        return k
      }
      const k1 = await rcv(F, "one"),
        k2 = await rcv(F, "two"),
        k3 = await rcv(G, "emails")
      const listed = JSON.stringify(await api(v + "/outbound", undefined, undefined, admin))
      for (const k of [k1, k2, k3]) assert.ok(!listed.includes(k.token.split(".")[1]), "receiver secret is shown once")
      assert.equal(
        (await api(v + "/outbound", undefined, undefined, admin)).destinations.find((d) => d.id === F.id).receivers
          .length,
        2,
      )
      // ---- Auth ----------------------------------------------------------------
      assert.equal((await poll(null, "wait=0")).status, 401)
      assert.equal((await poll("srf_aaaaaaaaaaaaaaa." + "0".repeat(64), "wait=0")).status, 401)
      assert.equal(
        (await poll(k1.token, "wait=0", { header: "Authorization" })).status,
        401,
        "feed key is not a bearer token",
      )
      assert.equal(
        (
          await poll(
            k1.token.replace(/.$/, (c) => (c === "0" ? "1" : "0")),
            "wait=0",
          )
        ).status,
        401,
      )
      assert.equal((await poll(admin, "wait=0")).status, 401, "a user session is not a feed key")
      const asKey = await fetch(base + v + "/outbound", { headers: { "X-Stasharoo-Key": k1.token } })
      assert.equal(asKey.status, 401)
      const asBearer = await fetch(base + v + "/tables/orders/rows", { headers: { "X-Stasharoo-Key": k1.token } })
      assert.equal(asBearer.status, 401, "feed key has no table permissions")
      const first = await poll(k1.token, "wait=0")
      assert.equal(first.status, 200)
      assert.equal(first.cache, "no-store")
      // ---- Live start: nothing from before, checkpoint at now ---------------------------
      assert.deepEqual(first.json.events, [])
      assert.match(first.json.checkpoint, /^c1\./)
      assert.equal((await poll(k1.token, "start=bogus&wait=0")).status, 422)
      assert.equal((await poll(k1.token, "start=live&checkpoint=" + first.json.checkpoint)).status, 422)
      assert.equal((await poll(k1.token, "wait=99")).status, 422)
      assert.equal((await poll(k1.token, "limit=0&wait=0")).status, 422)
      assert.equal((await poll(k1.token, "checkpoint=garbage&wait=0")).status, 400)
      const r1 = await api(
        v + "/tables/orders/rows",
        "POST",
        { amount: 5, email: "a@example.com", note: "secret note" },
        admin,
      )
      const got = await ok(k1.token, "checkpoint=" + first.json.checkpoint + "&wait=0")
      assert.equal(got.events.length, 1)
      const e1 = got.events[0]
      assert.deepEqual(
        { ...e1, id: "", time: "" },
        { id: "", type: "row_added", table: "orders", row_id: r1.id, revision: 1, time: "", data: { amount: 5 } },
      )
      assert.match(e1.id, /^evt_[a-z0-9]{15}$/)
      assert.ok(!JSON.stringify(got).includes("secret note") && !JSON.stringify(got).includes("a@example.com"))
      // Replaying the same checkpoint repeats the same events with the same ids.
      const again = await ok(k1.token, "checkpoint=" + first.json.checkpoint + "&wait=0")
      assert.deepEqual(again.events, got.events)
      assert.equal(again.checkpoint, got.checkpoint)
      // Nothing new: empty batch, checkpoint still usable.
      const idle = await ok(k1.token, "checkpoint=" + got.checkpoint + "&wait=0")
      assert.deepEqual(idle.events, [])
      assert.equal(idle.has_more, false)
      // Update that changes only a non-allowlisted column is not an event; an allowlisted change is.
      await api(v + "/tables/orders/rows/" + r1.id, "PATCH", { note: "changed" }, admin)
      await api(v + "/tables/orders/rows/" + r1.id, "PATCH", { amount: 6 }, admin)
      const upd = await ok(k1.token, "checkpoint=" + got.checkpoint + "&wait=0")
      assert.deepEqual(
        upd.events.map((e) => [e.type, e.revision, e.data.amount]),
        [["row_updated", 3, 6]],
      )
      // ---- Catch-up: oldest retained eligible event, no snapshot ---------------------
      const cu = await ok(k2.token, "start=catch_up&wait=0")
      assert.deepEqual(
        cu.events.map((e) => e.type),
        ["row_added", "row_updated"],
        "rows from before the feed are not replayed",
      )
      assert.ok(!cu.events.some((e) => e.row_id === before.id))
      // ---- Independent receivers: k2's progress does not depend on k1's -------------------
      const k2a = await ok(k2.token, "checkpoint=" + cu.checkpoint + "&wait=0")
      assert.deepEqual(k2a.events, [])
      // ---- Allowlist and event isolation between feeds ------------------------------------
      const g1 = await ok(k3.token, "start=catch_up&wait=0")
      assert.deepEqual(
        g1.events.map((e) => [e.type, e.data]),
        [["row_added", { email: "a@example.com" }]],
      )
      assert.equal(
        (await poll(k3.token, "checkpoint=" + got.checkpoint + "&wait=0")).status,
        400,
        "a checkpoint from another feed is rejected",
      )
      assert.equal((await poll(k1.token, "checkpoint=" + g1.checkpoint + "&wait=0")).status, 400)
      // ---- Rolled-back writes emit nothing ------------------------------------------
      await api(
        v + "/tables/orders/rows/bulk",
        "POST",
        {
          operations: [
            { operation: "create", data: { amount: 2 } },
            { operation: "create", data: { amount: "x" } },
          ],
        },
        admin,
        422,
      )
      assert.deepEqual((await ok(k1.token, "checkpoint=" + upd.checkpoint + "&wait=0")).events, [])
      // ---- Long poll: prompt on arrival, clean empty on timeout ---------------------------------
      const idleWait = await poll(k1.token, "checkpoint=" + upd.checkpoint + "&wait=2")
      assert.equal(idleWait.status, 200)
      assert.deepEqual(idleWait.json.events, [])
      assert.ok(idleWait.ms >= 1800 && idleWait.ms < 4500, String(idleWait.ms))
      const pending = poll(k1.token, "checkpoint=" + idleWait.json.checkpoint + "&wait=20")
      await delay(700)
      await api(v + "/tables/orders/rows", "POST", { amount: 7 }, admin)
      const prompt = await pending
      assert.equal(prompt.json.events.length, 1)
      assert.ok(prompt.ms < 3500, "woken by the commit: " + prompt.ms)
      // Live mode waits for the first event too.
      const live = poll(k2.token, "start=live&wait=20")
      await delay(500)
      await api(v + "/tables/orders/rows", "POST", { amount: 8 }, admin)
      const lv = await live
      assert.equal(lv.json.events.length, 1)
      assert.equal(lv.json.events[0].data.amount, 8)
      // ---- Restart: a client-held checkpoint survives the server ------------------------------
      const keep = prompt.json.checkpoint
      await api(v + "/tables/orders/rows", "POST", { amount: 9 }, admin)
      await stop()
      await boot(small)
      const afterRestart = await ok(k1.token, "checkpoint=" + keep + "&wait=0")
      assert.deepEqual(
        afterRestart.events.map((e) => e.data.amount),
        [8, 9],
      )
      assert.equal(new Set(afterRestart.events.map((e) => e.id)).size, 2)
      // ---- Receiver keys: limits, revocation ------------------------------------------------------
      // Per-receiver and whole-server wait bounds; disconnecting releases the slot.
      const extra = []
      for (let i = 0; i < 3; i++) extra.push(await rcv(F, "x" + i))
      const aborts = [],
        holds = [],
        cp = afterRestart.checkpoint
      const hold = (k) => {
        const c = new AbortController()
        aborts.push(c)
        const pr = poll(k.token, "checkpoint=" + cp + "&wait=25", { signal: c.signal }).catch(() => ({ aborted: true }))
        holds.push(pr)
        return pr
      }
      hold(k1)
      hold(k1)
      await delay(400)
      const third = await poll(k1.token, "checkpoint=" + cp + "&wait=25")
      assert.equal(third.status, 429)
      assert.equal(third.json.code, "too_many_waits")
      assert.equal(third.retry, "2")
      assert.equal(
        (await poll(k1.token, "checkpoint=" + cp + "&wait=0")).status,
        200,
        "a non-waiting request is never refused",
      )
      for (const k of [k2, extra[0]]) (hold(k), hold(k))
      await delay(400)
      ;(hold(extra[1]), hold(extra[1]))
      await delay(400) // 6 in total now
      const seventh = await poll(extra[2].token, "checkpoint=" + cp + "&wait=25")
      assert.equal(seventh.status, 429, "server-wide wait bound")
      const health = Date.now()
      assert.ok((await fetch(base + "/api/health")).ok)
      assert.ok(Date.now() - health < 1000, "server stays responsive with all waits in use")
      // Disconnecting releases resources.
      aborts[0].abort()
      aborts[1].abort()
      await delay(800)
      const freed = poll(k1.token, "checkpoint=" + cp + "&wait=25")
      await delay(300)
      const again2 = poll(k1.token, "checkpoint=" + cp + "&wait=25")
      await delay(300)
      await api(v + "/tables/orders/rows", "POST", { amount: 10 }, admin)
      const [f1, f2] = await Promise.all([freed, again2])
      assert.equal(f1.status, 200)
      assert.equal(f2.status, 200)
      assert.equal(f1.json.events.length >= 1, true)
      for (const c of aborts) c.abort()
      await Promise.all(holds)
      await delay(800)
      // Revoking ends a waiting request and stops the key, without touching other receivers.
      const latest = (await ok(k1.token, "checkpoint=" + cp + "&wait=0&limit=200")).checkpoint
      const waiting = poll(k2.token, "checkpoint=" + latest + "&wait=25")
      await delay(500)
      await api(v + "/outbound/" + F.id + "/receivers/" + k2.id, "DELETE", {}, admin)
      const ended = await waiting
      assert.equal(ended.status, 401)
      assert.ok(ended.ms < 4000, "revocation ends a wait: " + ended.ms)
      assert.equal((await poll(k2.token, "wait=0")).status, 401)
      assert.equal((await poll(k1.token, "wait=0")).status, 200)
      await api(v + "/outbound/" + F.id + "/receivers/" + k3.id, "DELETE", {}, admin, 404)
      // ---- Cap: events beyond the hard cap are dropped oldest-first, and old checkpoints say so --------------
      const stale = (await ok(k1.token, "wait=0")).checkpoint
      await api(
        v + "/tables/orders/rows/bulk",
        "POST",
        { operations: Array.from({ length: 30 }, (_, i) => ({ operation: "create", data: { amount: 100 + i } })) },
        admin,
      )
      const expired = await poll(k1.token, "checkpoint=" + stale + "&wait=0")
      assert.equal(expired.status, 410)
      assert.equal(expired.json.code, "checkpoint_expired")
      assert.ok(!expired.json.events)
      const rest = await ok(k1.token, "start=catch_up&wait=0&limit=200")
      assert.equal(rest.events.length, 20)
      assert.deepEqual(
        rest.events.map((e) => e.data.amount),
        Array.from({ length: 20 }, (_, i) => 110 + i),
      )
      // A checkpoint inside the retained range keeps working; limits page through the backlog in order.
      const p1 = await ok(k1.token, "start=catch_up&wait=0&limit=7"),
        p2 = await ok(k1.token, "checkpoint=" + p1.checkpoint + "&wait=0&limit=7")
      assert.equal(p1.has_more, true)
      assert.deepEqual(
        [...p1.events, ...p2.events].map((e) => e.data.amount),
        Array.from({ length: 14 }, (_, i) => 110 + i),
      )
      const info = (await api(v + "/outbound", undefined, undefined, admin)).destinations.find((d) => d.id === F.id)
      assert.equal(info.retained, 20)
      // ---- Settings changes forget old events: old checkpoints are expired, not silently skipped ----------------
      await api(v + "/outbound/" + F.id, "PATCH", { enabled: false }, admin)
      assert.equal((await poll(k1.token, "wait=0")).json.code, "feed_paused")
      await api(v + "/outbound/" + F.id, "PATCH", { enabled: true }, admin)
      assert.equal((await poll(k1.token, "checkpoint=" + p2.checkpoint + "&wait=0")).status, 410)
      const fresh = await ok(k1.token, "wait=0")
      assert.deepEqual(fresh.events, [])
      await api(v + "/tables/orders/rows", "POST", { amount: 3 }, admin)
      await api(v + "/outbound/" + F.id, "PATCH", { fields: ["amount", "email"] }, admin)
      assert.equal((await poll(k1.token, "checkpoint=" + fresh.checkpoint + "&wait=0")).status, 410)
      // ---- Secrets stay out of diagnostics ----------------------------------------------------------------------
      for (const k of [k1, k2, k3]) assert.ok(!log.includes(k.token.split(".")[1]), "feed secret in stdout")
      // ---- Age: events older than the retention are removed and reported -----------------------------------------------
      await stop()
      await boot({ OUTBOUND_FEED_MAX_AGE_MS: "3000" })
      const admin2 = (
        await api("/api/collections/users/auth-with-password", "POST", {
          identity: "admin@example.com",
          password: "admin-password-test",
        })
      ).token
      const start = await ok(k1.token, "wait=0")
      await api(v + "/tables/orders/rows", "POST", { amount: 500 }, admin2)
      const young = await ok(k1.token, "checkpoint=" + start.checkpoint + "&wait=0")
      assert.equal(young.events.length, 1)
      await delay(3600)
      const old = await poll(k1.token, "checkpoint=" + start.checkpoint + "&wait=0")
      assert.equal(old.status, 410)
      assert.equal(old.json.code, "checkpoint_expired")
      const cuEmpty = await ok(k1.token, "start=catch_up&wait=0")
      assert.deepEqual(cuEmpty.events, [])
      assert.equal(
        (await poll(k1.token, "checkpoint=" + young.checkpoint + "&wait=0")).status,
        200,
        "a checkpoint past the removed event is fine",
      )
      // Every retained event ages out, then another write trims them: the earlier checkpoint is still expired.
      await api(v + "/tables/orders/rows", "POST", { amount: 501 }, admin2)
      await api(v + "/tables/orders/rows", "POST", { amount: 502 }, admin2)
      const caughtUp = await ok(k1.token, "checkpoint=" + young.checkpoint + "&wait=0")
      await delay(3600)
      await api(v + "/tables/orders/rows", "POST", { amount: 503 }, admin2)
      assert.equal((await poll(k1.token, "checkpoint=" + young.checkpoint + "&wait=0")).status, 410)
      // A receiver that had already read them lost nothing and carries on.
      const next = await ok(k1.token, "checkpoint=" + caughtUp.checkpoint + "&wait=0")
      assert.deepEqual(
        next.events.map((e) => e.data.amount),
        [503],
      )
    } finally {
      child?.kill()
      await delay(300)
      rmSync(data, { recursive: true, force: true })
    }
  },
)
