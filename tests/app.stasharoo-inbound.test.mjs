// Run with PB_BIN=/path/to/pocketbase RELEASE_DIR=/path/to/release node --test ...
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
import http from "node:http"
import { DatabaseSync } from "node:sqlite"
const PB = process.env.PB_BIN,
  release = resolve(process.env.RELEASE_DIR || "release")
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
test(
  "inbound webhooks: capture, auth modes, mappings, idempotency, limits, failure logging",
  { skip: !PB, timeout: 180000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-inb-")),
      server = createServer()
    await new Promise((r) => server.listen(0, "127.0.0.1", r))
    const port = server.address().port
    await new Promise((r) => server.close(r))
    const base = "http://127.0.0.1:" + port,
      env = {
        ...process.env,
        APP_ENV: "development",
        PB_PUBLIC_URL: base,
        PB_ENCRYPTION_KEY: "stasharoo-runtime-test-key-12345",
        AUTH_METHODS: "password",
        SMTP_REQUIRED: "0",
        RATE_LIMITS: "off",
        BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
        BOOTSTRAP_ADMIN_PASSWORD: "admin-password-test",
      }
    const dirs = [
      "--dir=" + data,
      "--hooksDir=" + join(release, "pb_hooks"),
      "--migrationsDir=" + join(release, "pb_migrations"),
      "--publicDir=" + join(release, "pb_public"),
      "--encryptionEnv=PB_ENCRYPTION_KEY",
    ]
    let child,
      log = ""
    async function api(path, method = "GET", body, token, expected = 200) {
      const h = {
        ...(token ? (token.startsWith("srk_") ? { "X-Stasharoo-Key": token } : { Authorization: token }) : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      }
      const r = await fetch(base + path, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const result = await r.json().catch(() => null)
      assert.equal(r.status, expected, method + " " + path + " " + JSON.stringify(result) + "\n" + log.slice(-1500))
      return result
    }
    // Sender side: no session, only the source credential.
    async function send(
      src,
      body,
      { key, expected = 201, header = src.header ? src.secret : undefined, headers = {} } = {},
    ) {
      const h = {
        "Content-Type": "application/json",
        ...(header ? { [src.header]: header } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
        ...headers,
      }
      const r = await fetch(base + src.url, {
        method: "POST",
        headers: h,
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
      const result = await r.json()
      assert.equal(r.status, expected, JSON.stringify(result))
      return result
    }
    const rowsOf = async (slug, t) =>
      (await api("/api/v1/tables/" + slug + "/rows?limit=500&sort=created,id", "GET", undefined, t)).rows
    try {
      assert.equal(
        spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
          env,
          encoding: "utf8",
          timeout: 30000,
        }).status,
        0,
      )
      child = spawn(PB, ["serve", "--http=127.0.0.1:" + port, ...dirs], { env })
      child.stdout.on("data", (d) => (log += d))
      child.stderr.on("data", (d) => (log += d))
      let ready = false
      for (let i = 0; i < 100; i++) {
        try {
          if ((await fetch(base + "/api/health")).ok) {
            ready = true
            break
          }
        } catch {}
        await delay(200)
      }
      assert.ok(ready, log)
      const admin = (
        await api("/api/collections/users/auth-with-password", "POST", {
          identity: "admin@example.com",
          password: "admin-password-test",
        })
      ).token
      const v = "/api/v1"
      // Candidate tables: compatible, and rejected for reasons that would make a failed mapping lose the payload.
      await api(
        v + "/tables",
        "POST",
        {
          slug: "orders",
          name: "Orders",
          columns: [
            { key: "amount", type: "integer", min: 0, max: 1000 },
            { key: "email", type: "email" },
            { key: "tier", type: "single_select", values: ["gold", "basic"] },
            { key: "region", type: "text", required: true, default: "eu" },
            { key: "customer", type: "text" },
          ],
        },
        admin,
      )
      await api(
        v + "/tables",
        "POST",
        { slug: "strict", name: "Strict", columns: [{ key: "code", type: "text", required: true }] },
        admin,
      )
      await api(
        v + "/tables",
        "POST",
        { slug: "uniq", name: "Uniq", columns: [{ key: "ext", type: "text", unique: true }] },
        admin,
      )
      await api(
        v + "/tables",
        "POST",
        { slug: "clash", name: "Clash", columns: [{ key: "payload", type: "text" }] },
        admin,
      )
      await api(
        v + "/tables",
        "POST",
        { slug: "badbound", name: "Bad bound", columns: [{ key: "n", type: "integer", min: 5 }] },
        admin,
      )
      const cand = Object.fromEntries(
        (await api(v + "/inbound/tables", undefined, undefined, admin)).tables.map((t) => [t.slug, t]),
      )
      assert.equal(cand.orders.ok, true)
      assert.deepEqual(
        cand.orders.additions.map((c) => c.key),
        ["payload", "source", "received_at", "note", "idempotency_key"],
      )
      assert.equal(cand.badbound.ok, true, "PocketBase accepts an empty optional number")
      for (const k of ["strict", "uniq", "clash"]) assert.equal(cand[k].ok, false, k + " " + JSON.stringify(cand[k]))
      await api(v + "/inbound", "POST", { name: "x", table: "strict" }, admin, 422)
      const pv = await api(v + "/inbound/preview", "POST", { table: "orders", log_failures: true }, admin)
      assert.ok(pv.additions.some((c) => c.key === "status"))
      assert.equal(
        (await api(v + "/tables/orders/schema", undefined, undefined, admin)).columns.length,
        5,
        "preview must not change the schema",
      )
      // Two sources into one table, one per auth mode.
      const map = [
        { from: "order.total", to: "amount" },
        { from: "order.email", to: "email" },
        { from: "order.tier", to: "tier" },
        { from: "customer.name", to: "customer" },
      ]
      const A = await api(
        v + "/inbound",
        "POST",
        { name: "Shop", table: "orders", mapping: map, log_failures: true },
        admin,
      )
      const B = await api(v + "/inbound", "POST", { name: "Legacy", table: "orders", auth: "url" }, admin)
      assert.equal(A.header, "X-Stasharoo-Inbound-Key")
      assert.match(A.secret, /^srw_[a-f0-9]{64}$/)
      assert.equal(A.url, "/inbound/v1/" + A.id)
      assert.equal(B.url, "/inbound/v1/" + B.id + "/" + B.secret)
      assert.deepEqual(
        (await api(v + "/tables/orders/schema", undefined, undefined, admin)).columns.map((c) => c.key).slice(5),
        ["payload", "source", "received_at", "note", "idempotency_key", "status"],
      )
      await api(v + "/inbound", "POST", { name: "Shop", table: "orders" }, admin, 409)
      await api(
        v + "/inbound",
        "POST",
        { name: "Bad", table: "orders", mapping: [{ from: "a", to: "status" }] },
        admin,
        422,
      )
      await api(
        v + "/inbound",
        "POST",
        { name: "Bad", table: "orders", mapping: [{ from: "a", to: "nope" }] },
        admin,
        422,
      )
      await api(
        v + "/inbound",
        "POST",
        { name: "Bad", table: "orders", mapping: [{ from: "a..b", to: "amount" }] },
        admin,
        422,
      )
      const listed = (await api(v + "/inbound", undefined, undefined, admin)).sources
      assert.equal(listed.length, 2)
      assert.ok(listed.every((s) => !("secret" in s) && !JSON.stringify(s).includes("srw_")))
      // Good capture, mapping into typed columns, defaults applied.
      const good = {
        order: { total: 42, email: "a@example.com", tier: "gold" },
        customer: { name: "Ann" },
        extra: [1, { x: 2 }],
      }
      const g = await send(A, good)
      assert.match(g.id, /^[a-z0-9]{15}$/)
      assert.equal(g.warning, undefined)
      let rows = await rowsOf("orders", admin)
      assert.equal(rows.length, 1)
      const r0 = rows[0]
      assert.deepEqual(r0.payload, good)
      assert.equal(r0.amount, 42)
      assert.equal(r0.email, "a@example.com")
      assert.equal(r0.tier, "gold")
      assert.equal(r0.customer, "Ann")
      assert.equal(r0.region, "eu")
      assert.equal(r0.source, "Shop")
      assert.equal(r0.status, "received")
      assert.equal(r0.note, "")
      assert.ok(Date.now() - Date.parse(r0.received_at) < 60000)
      // Bad mappings: payload kept, bad fields default/empty, short warning, still "received".
      const w = await send(A, { order: { total: "lots", email: "nope", tier: "platinum" }, customer: { name: "Bob" } })
      assert.ok(w.warning)
      const wr = (await rowsOf("orders", admin)).find((x) => x.id === w.id)
      assert.equal(wr.amount, 0)
      assert.equal(wr.email, "")
      assert.equal(wr.tier, "")
      assert.equal(wr.customer, "Bob")
      assert.equal(wr.status, "received")
      assert.match(wr.note, /amount.*email.*tier/)
      assert.ok(wr.note.length < 120)
      assert.equal(wr.payload.order.total, "lots")
      const w2 = await send(A, { order: { total: 5000, email: "a@example.com" } })
      assert.match((await rowsOf("orders", admin)).find((x) => x.id === w2.id).note, /amount/)
      const w3 = await send(A, [1, 2, 3])
      assert.ok(w3.warning)
      // Source B has no mapping: payload only.
      const b1 = await send(B, { hello: "world" })
      assert.equal((await rowsOf("orders", admin)).find((x) => x.id === b1.id).source, "Legacy")
      // Credentials are mode-specific and never grant API access. Unauthenticated traffic leaves no rows.
      const count = async () => (await rowsOf("orders", admin)).length,
        before = await count()
      await send(A, { x: 1 }, { header: "srw_" + "0".repeat(64), expected: 401 })
      await send(A, { x: 1 }, { header: null, expected: 401 })
      await send(A, { x: 1 }, { header: B.secret, expected: 401 })
      assert.equal(
        (await fetch(base + "/inbound/v1/" + A.id + "/" + A.secret, { method: "POST", body: "{}" })).status,
        401,
        "header source rejects URL secret",
      )
      assert.equal(
        (await fetch(base + B.url, { method: "POST", headers: { [A.header]: B.secret }, body: "{}" })).status,
        201,
      )
      assert.equal(
        (await fetch(base + "/inbound/v1/" + B.id, { method: "POST", headers: { [A.header]: B.secret }, body: "{}" }))
          .status,
        401,
        "url source rejects header secret",
      )
      assert.equal(
        (await fetch(base + "/inbound/v1/" + B.id + "/srw_wrong", { method: "POST", body: "{}" })).status,
        401,
      )
      assert.equal((await fetch(base + "/inbound/v1/nosuchsource00/x", { method: "POST", body: "{}" })).status, 401)
      assert.equal(await count(), before + 1)
      for (const s of [A, B]) {
        const r = await fetch(base + "/api/v1/tables/orders/rows", {
          headers: { [A.header]: s.secret, "X-Stasharoo-Key": s.secret },
        })
        assert.equal(r.status, 401)
        assert.equal(
          (await fetch(base + "/api/v1/tables/orders/rows", { headers: { Authorization: "Bearer " + s.secret } }))
            .status,
          401,
        )
      }
      assert.equal((await fetch(base + A.url)).status, 405)
      // Pause and rotate.
      await api(v + "/inbound/" + A.id, "PATCH", { paused: true }, admin)
      await send(A, { x: 1 }, { expected: 423 })
      await api(v + "/inbound/" + A.id, "PATCH", { paused: false }, admin)
      const A2 = await api(v + "/inbound/" + A.id + "/rotate", "POST", {}, admin)
      assert.notEqual(A2.secret, A.secret)
      await send(A, { x: 1 }, { expected: 401 })
      await send({ ...A, secret: A2.secret }, { x: 1 })
      A.secret = A2.secret
      const B2 = await api(v + "/inbound/" + B.id + "/rotate", "POST", {}, admin)
      assert.notEqual(B2.secret, B.secret)
      assert.equal((await fetch(base + B.url, { method: "POST", body: "{}" })).status, 401)
      Object.assign(B, B2)
      await send(B, { x: 1 })
      // Idempotency: per source, serial and concurrent.
      const first = await send(A, { n: 1, m: { a: 1, b: 2 } }, { key: "k-1" })
      const again = await send(A, { m: { b: 2, a: 1 }, n: 1 }, { key: "k-1", expected: 200 })
      assert.equal(again.id, first.id)
      assert.equal(again.duplicate, true)
      await send(A, { n: 2 }, { key: "k-1", expected: 409 })
      const other = await send(B, { n: 2 }, { key: "k-1" })
      assert.notEqual(other.id, first.id)
      const noKey = [await send(A, { n: 3 }), await send(A, { n: 3 })]
      assert.notEqual(noKey[0].id, noKey[1].id)
      const burst = await Promise.all(
        Array.from({ length: 25 }, () =>
          fetch(base + A.url, {
            method: "POST",
            headers: { [A.header]: A.secret, "Idempotency-Key": "burst" },
            body: '{"b":1}',
          }).then((r) => r.json().then((j) => ({ s: r.status, j }))),
        ),
      )
      assert.equal(new Set(burst.map((x) => x.j.id)).size, 1, JSON.stringify(burst.slice(0, 3)))
      assert.equal(burst.filter((x) => x.s === 201).length, 1)
      const mixed = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          fetch(base + A.url, {
            method: "POST",
            headers: { [A.header]: A.secret, "Idempotency-Key": "mix" },
            body: JSON.stringify({ i: i % 2 }),
          }).then((r) => r.status),
        ),
      )
      assert.equal(mixed.filter((s) => s === 201).length, 1)
      assert.equal(mixed.filter((s) => s === 409).length, 5)
      assert.equal(mixed.filter((s) => s === 200).length, 4)
      assert.equal((await rowsOf("orders", admin)).filter((x) => x.idempotency_key === A.id + ":burst").length, 1)
      await send(A, { x: 1 }, { key: "bad key", expected: 400 })
      // Exact retries are not failures; the key conflict and invalid input are, when logging is on.
      const failedNow = async () => (await rowsOf("orders", admin)).filter((x) => x.status === "failed")
      const f0 = (await failedNow()).length
      const lim = (n) => '{"p":"' + "x".repeat(n - 8) + '"}'
      assert.equal(Buffer.byteLength(lim(262144)), 262144)
      await send(A, lim(262144))
      assert.equal((await send(A, lim(262145), { expected: 413 })).logged, true)
      assert.equal((await send(B, lim(262145), { expected: 413 })).logged, undefined)
      const chunked = await new Promise((res, rej) => {
        const q = http.request(
          base + A.url,
          {
            method: "POST",
            headers: { [A.header]: A.secret, "Content-Type": "application/json", "Transfer-Encoding": "chunked" },
          },
          (m) => {
            let d = ""
            m.on("data", (c) => (d += c))
            m.on("end", () => res({ s: m.statusCode, d }))
          },
        )
        q.on("error", rej)
        q.write('{"p":"' + "y".repeat(300000))
        q.end('"}')
      })
      assert.equal(chunked.s, 413)
      assert.equal((await send(A, '{"broken":', { expected: 400 })).logged, true)
      await send(B, '{"broken":', { expected: 400 })
      await send(A, { n: 2 }, { key: "k-1", expected: 409 })
      const failed = (await failedNow()).slice(f0)
      assert.deepEqual(
        failed.map((x) => x.note).sort(),
        [
          "Body is not valid JSON",
          "Idempotency key reused with a different payload",
          "Payload too large",
          "Payload too large",
        ].sort(),
      )
      for (const f of failed) {
        assert.equal(f.source, "Shop")
        assert.equal(f.payload, null)
        assert.equal(f.idempotency_key, "")
        assert.ok(f.received_at)
        assert.ok(
          !JSON.stringify(f).includes("srw_") &&
            !JSON.stringify(f).includes("xxxx") &&
            !JSON.stringify(f).includes("broken"),
        )
      }
      const afterRetry = (await failedNow()).length
      await send(A, { n: 1, m: { a: 1, b: 2 } }, { key: "k-1", expected: 200 })
      assert.equal((await failedNow()).length, afterRetry)
      // Switch off: failures return HTTP errors only, and failed rows stop. Unauthenticated traffic never logs.
      await api(v + "/inbound/" + A.id, "PATCH", { log_failures: false }, admin)
      const nf = (await failedNow()).length
      assert.equal((await send(A, "nope", { expected: 400 })).logged, undefined)
      await send(A, lim(262145), { expected: 413 })
      await send(A, { x: 1 }, { header: "srw_x", expected: 401 })
      assert.equal((await failedNow()).length, nf)
      await api(v + "/inbound/" + A.id, "PATCH", { log_failures: true, mapping: [{ from: "n", to: "amount" }] }, admin)
      await send(A, "nope", { expected: 400 })
      assert.equal((await failedNow()).length, nf + 1)

      // Permissions: capture authority is not table authority; setup needs manage_structure.
      const reader = await api(v + "/keys", "POST", { name: "reader" }, admin)
      await api(v + "/tables/orders/access/key/" + reader.id, "PUT", { permissions: ["read"] }, admin)
      await api(v + "/inbound", undefined, undefined, reader.token)
      await api(v + "/inbound", "POST", { name: "No", table: "orders" }, reader.token, 403)
      assert.equal((await api(v + "/inbound", undefined, undefined, reader.token)).sources.length, 0)
      await api(v + "/inbound/" + A.id + "/rotate", "POST", {}, reader.token, 403)
      await api(v + "/inbound/" + A.id, "DELETE", undefined, reader.token, 403)
      const mgr = await api(v + "/keys", "POST", { name: "mgr" }, admin)
      await api(v + "/tables/orders/access/key/" + mgr.id, "PUT", { permissions: ["read", "manage_structure"] }, admin)
      const M = await api(v + "/inbound", "POST", { name: "Via key", table: "orders" }, mgr.token)
      await send(M, { k: 1 })
      await api(v + "/inbound", "POST", { name: "New", new_table: "Fresh" }, mgr.token, 403)
      // New table through setup.
      const N = await api(
        v + "/inbound",
        "POST",
        { name: "Fresh feed", new_table: "Fresh feed", auth: "url", log_failures: true },
        admin,
      )
      await send(N, { hello: 1 })
      await send(N, "x", { expected: 400 })
      const fr = await rowsOf("fresh-feed", admin)
      assert.deepEqual(fr.map((x) => x.status).sort(), ["failed", "received"])
      // Storage failure: the sender gets an error, never an id, and logged is only true if the failure row really saved.
      const db = new DatabaseSync(join(data, "data.db")),
        coll = db
          .prepare("select name from _collections where name like 'sr_data_%' order by created desc limit 1")
          .get().name
      db.exec(
        `CREATE TRIGGER t_ok BEFORE INSERT ON ${coll} WHEN NEW.status!='failed' BEGIN SELECT RAISE(ABORT,'disk full'); END`,
      )
      const s1 = await send(N, { x: 1 }, { expected: 503 })
      assert.equal(s1.id, undefined)
      assert.equal(s1.logged, true)
      assert.ok(!JSON.stringify(s1).includes("disk"))
      db.exec(
        `DROP TRIGGER t_ok;CREATE TRIGGER t_all BEFORE INSERT ON ${coll} BEGIN SELECT RAISE(ABORT,'disk full'); END`,
      )
      const s2 = await send(N, { x: 1 }, { expected: 503 })
      assert.equal(s2.logged, false)
      assert.equal((await send(N, "x", { expected: 400 })).logged, false)
      db.exec("DROP TRIGGER t_all")
      db.close()
      assert.equal(
        (await rowsOf("fresh-feed", admin)).filter((x) => x.status === "received").length,
        1,
        "no row was created by failed storage",
      )
      await send(N, { x: 2 })
      // Retention/view/access are normal table features: the rows are readable, deletable and in history.
      const hist = await api(v + "/tables/orders/history", undefined, undefined, admin)
      assert.ok(hist.events.some((e) => e.actor === "inbound:" + A.id && e.operation === "row_created"))
      await api(v + "/tables/orders/rows/" + g.id, "DELETE", {}, admin)
      // Deleting the table's capture column stops capture clearly; trashing the table stops it too.
      await api(v + "/inbound/" + B.id, "DELETE", {}, admin)
      await send(B, { x: 1 }, { expected: 401 })
      await api(v + "/tables/fresh-feed", "DELETE", { confirm: "fresh-feed" }, admin)
      await send(N, { x: 1 }, { expected: 404 })
      // Diagnostics never hold a secret: request logs carry the redacted path only.
      const dump = log
      const secrets = [A.secret, A2.secret, B.secret, B2.secret, M.secret, N.secret]
      for (const s of secrets) assert.ok(!dump.includes(s), "secret in stdout")
      child.kill("SIGTERM")
      await new Promise((r) => child.once("exit", r))
      child = null
      const logs = new DatabaseSync(join(data, "auxiliary.db"), { readOnly: true })
      const urls = logs
        .prepare("select json_extract(data,'$.url') u from _logs where json_extract(data,'$.url') like '/inbound/%'")
        .all()
        .map((x) => x.u)
      assert.ok(urls.length > 20)
      for (const u of urls) assert.ok(!u.includes("srw_"), u)
      const allLogs = JSON.stringify(logs.prepare("select data,message from _logs").all())
      for (const s of secrets) assert.ok(!allLogs.includes(s))
      logs.close()
    } finally {
      child?.kill()
      await delay(300)
      rmSync(data, { recursive: true, force: true })
    }
  },
)
