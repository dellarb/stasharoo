// Regressions for the production-readiness review.
//   PB_BIN=/path/to/pocketbase RELEASE_DIR=$PWD/release node --test tests/app.stasharoo-hardening.test.mjs
// The upgrade test also needs the git history (it rebuilds the backend of an earlier commit).
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
import { DatabaseSync } from "node:sqlite"
import http from "node:http"
import { fileURLToPath } from "node:url"

const PB = process.env.PB_BIN
const release = resolve(process.env.RELEASE_DIR || "release")
const root = fileURLToPath(new URL("..", import.meta.url))
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const v = "/api/v1"
const BEFORE_HARDENING = "d125677"

async function freePort() {
  const s = createServer()
  await new Promise((r) => s.listen(0, "127.0.0.1", r))
  const { port } = s.address()
  await new Promise((r) => s.close(r))
  return port
}

async function start(data, code = release, extra = {}) {
  const port = await freePort()
  const base = "http://127.0.0.1:" + port
  const env = {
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
  }
  const dirs = [
    "--dir=" + data,
    "--hooksDir=" + join(code, "pb_hooks"),
    "--migrationsDir=" + join(code, "pb_migrations"),
    "--publicDir=" + join(release, "pb_public"),
    "--encryptionEnv=PB_ENCRYPTION_KEY",
  ]
  const su = spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
    env,
    encoding: "utf8",
    timeout: 60000,
  })
  assert.equal(su.status, 0, su.stderr)
  const child = spawn(PB, ["serve", "--http=127.0.0.1:" + port, ...dirs], { env })
  let log = ""
  child.stdout.on("data", (d) => (log += d))
  child.stderr.on("data", (d) => (log += d))
  let ready = false
  for (let i = 0; i < 150 && !ready; i++) {
    try {
      ready = (await fetch(base + "/api/health")).ok
    } catch {}
    if (!ready) await delay(200)
  }
  assert.ok(ready, log)

  async function api(path, method = "GET", body, token, expected = 200) {
    const headers = {}
    if (token) headers[token.startsWith("srk_") ? "X-Stasharoo-Key" : "Authorization"] = token
    if (body !== undefined && !(body instanceof FormData)) headers["Content-Type"] = "application/json"
    const r = await fetch(base + path, {
      method,
      headers,
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    const type = r.headers.get("content-type") || ""
    const result = type.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer())
    assert.equal(
      r.status,
      expected,
      method +
        " " +
        path +
        " " +
        (type.includes("json") ? JSON.stringify(result).slice(0, 500) : "binary") +
        "\n" +
        log.slice(-2000),
    )
    return result
  }
  const login = async (collection, identity, password) =>
    (await api(`/api/collections/${collection}/auth-with-password`, "POST", { identity, password })).token
  const stop = async () => {
    if (child.exitCode !== null) return
    child.kill("SIGTERM")
    await Promise.race([new Promise((r) => child.once("exit", r)), delay(5000)])
  }
  return {
    base,
    port,
    api,
    stop,
    log: () => log,
    admin: await login("users", "admin@example.com", "admin-password-test"),
    superuser: await login("_superusers", "su@example.com", "superuser-password-test"),
  }
}

async function until(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await delay(100)
  }
  assert.fail(message)
}

const temp = () => mkdtempSync(join(tmpdir(), "stasharoo-hard-"))

test("runtime: data round-trips, scale, history, secrets and locking", { skip: !PB, timeout: 240000 }, async () => {
  const data = temp()
  const s = await start(data)
  const { api, admin } = s
  try {
    // --- Dates keep the shape they were written in, so edit, duplicate and filter work.
    await api(
      v + "/tables",
      "POST",
      {
        slug: "people",
        name: "People",
        columns: [
          { key: "code", type: "text", unique: true },
          { key: "joined", type: "date" },
          { key: "seen", type: "datetime" },
          { key: "score", type: "decimal" },
          { key: "active", type: "boolean" },
        ],
      },
      admin,
    )
    const rows = v + "/tables/people/rows"
    const first = await api(
      rows,
      "POST",
      { code: "a_1", joined: "2024-01-31", seen: "2024-02-01T10:30:00Z", score: 5 },
      admin,
    )
    assert.equal(first.joined, "2024-01-31")
    assert.equal(first.seen, "2024-02-01T10:30:00.000Z")
    const { id, _revision, created, updated, created_by, updated_by, ...copy } = first
    const second = await api(rows, "POST", { ...copy, code: "ab1" }, admin)
    assert.equal(second.joined, "2024-01-31")
    await api(rows, "POST", { code: "100%", joined: "" }, admin)
    await api(rows, "POST", { code: "bad", joined: "2024-02-31" }, admin, 422)
    const match = async (filter) =>
      (
        await api(
          rows + "?query=" + encodeURIComponent(JSON.stringify({ filter, sort: "code" })),
          "GET",
          undefined,
          admin,
        )
      ).rows.map((r) => r.code)
    assert.deepEqual(await match({ field: "joined", op: "eq", value: "2024-01-31" }), ["a_1", "ab1"])
    assert.deepEqual(
      await match({ field: "joined", op: "lt", value: "2025-01-01" }),
      ["a_1", "ab1"],
      'a blank date is not "before" anything',
    )
    assert.deepEqual(await match({ field: "code", op: "contains", value: "_" }), ["a_1"], "wildcards are literal")
    assert.deepEqual(await match({ field: "code", op: "contains", value: "%" }), ["100%"])
    assert.deepEqual(await match({ field: "code", op: "starts_with", value: "A" }), ["a_1", "ab1"])
    assert.deepEqual(
      await match({
        or: [
          { field: "code", op: "eq", value: "ab1" },
          {
            and: [
              { field: "score", op: "ge", value: 5 },
              { field: "active", op: "eq", value: false },
            ],
          },
        ],
      }),
      ["a_1", "ab1"],
    )
    await api(
      v + "/tables/people/rows/upsert",
      "POST",
      { match_by: "code", rows: [{ code: "ab1", joined: "2024-03-01" }] },
      admin,
    )
    await api(v + "/tables/people/columns", "POST", { key: "true", type: "text" }, admin, 422)

    // --- Undo one change, only while nothing it touched has changed since.
    const edited = await api(rows + "/" + id, "PATCH", { joined: "2024-06-01", _revision }, admin)
    const newest = async (row) => (await api(rows + "/" + row + "/history", "GET", undefined, admin)).events.at(-1)
    const undo = async (event, expected = 200) => {
      const preview = await api(
        v + "/tables/people/rollback/preview",
        "POST",
        { mode: "event", event_id: event.id },
        admin,
        expected,
      )
      if (expected !== 200) return preview
      return api(
        v + "/tables/people/rollback",
        "POST",
        { mode: "event", event_id: event.id, confirmation: preview.confirmation },
        admin,
      )
    }
    const change = await newest(id)
    await undo(change)
    assert.equal((await api(rows + "/" + id, "GET", undefined, admin)).joined, "2024-01-31")
    await undo(change, 409)
    await api(rows + "/" + id, "DELETE", { _revision: edited._revision + 1 }, admin)
    await undo(await newest(id))
    assert.equal((await api(rows + "/" + id, "GET", undefined, admin)).code, "a_1")
    const log = await api(v + "/tables/people/history?order=desc", "GET", undefined, admin)
    assert.ok(log.events[0].cursor > log.events.at(-1).cursor, "newest first")
    const older = await api(
      v + "/tables/people/history?order=desc&after=" + log.events[0].cursor,
      "GET",
      undefined,
      admin,
    )
    assert.equal(older.events[0].id, log.events[1].id)
    assert.equal((await api(v + "/activity?order=desc", "GET", undefined, admin)).events[0].id, log.events[0].id)

    // --- Import: type inference and blank disclosure.
    const inspected = await api(
      v + "/imports/inspect",
      "POST",
      {
        format: "csv",
        csv: "n,d,when,at,code\n1,1.5,2024-01-31,2024-01-31T10:00:00Z,0042\n42,,2024-02-01,2024-02-01T10:00:00Z,7",
      },
      admin,
    )
    assert.deepEqual(
      inspected.columns.map((c) => c.type),
      ["integer", "decimal", "date", "datetime", "text"],
    )
    assert.ok(
      inspected.warnings.some((w) => w.includes('1 blank value in "d"')),
      inspected.warnings.join(),
    )
    const preview = await api(
      v + "/tables/people/imports/preview",
      "POST",
      { format: "csv", mode: "append", csv: "code,score\nblank," },
      admin,
    )
    assert.ok(
      preview.warnings.some((w) => w.includes("stored as 0")),
      preview.warnings.join(),
    )
    const csv = await api(v + "/tables/people/exports?format=csv", "GET", undefined, admin)
    await api(
      v + "/tables",
      "POST",
      {
        slug: "copy",
        name: "Copy",
        columns: [
          { key: "joined", type: "date" },
          { key: "seen", type: "datetime" },
        ],
      },
      admin,
    )
    await api(
      v + "/tables/copy/imports",
      "POST",
      { format: "csv", mode: "append", csv: csv.content, mapping: { code: null, score: null, active: null } },
      admin,
    )

    // --- Keys: reads count as use; access lists carry names; S3 secrets are sealed at rest.
    const key = await api(v + "/keys", "POST", { name: "reader" }, admin)
    await api(v + "/tables/people/access/key/" + key.id, "PUT", { permissions: ["read"] }, admin)
    await api(rows, "GET", undefined, key.token)
    assert.ok((await api(v + "/keys", "GET", undefined, admin)).keys.find((k) => k.id === key.id).last_used)
    const access = await api(v + "/tables/people/access", "GET", undefined, admin)
    assert.equal(access.grants[0].name, "reader")
    assert.ok(access.owner.name)
    await api(v + "/keys/" + key.id + "/s3", "POST", {}, admin)
    const db = new DatabaseSync(join(data, "data.db"))
    assert.match(db.prepare("SELECT s3_secret FROM sr_keys WHERE id = ?").get(key.id).s3_secret, /^enc1:/)

    // --- Past 10,000 rows: listing, filtering, sorting and export keep working.
    await api(
      v + "/tables",
      "POST",
      {
        slug: "big",
        name: "Big",
        columns: [
          { key: "n", type: "integer" },
          { key: "code", type: "text", unique: true },
        ],
      },
      admin,
    )
    const started = Date.now()
    for (let batch = 0; batch < 3; batch++) {
      const items = Array.from({ length: batch === 2 ? 1 : 5000 }, (_, i) => ({
        n: batch * 5000 + i,
        code: "c" + (batch * 5000 + i),
      }))
      await api(v + "/tables/big/imports", "POST", { format: "json", mode: "append", rows: items }, admin)
    }
    console.log("imported 10,001 rows in", Date.now() - started, "ms")
    let t = Date.now()
    const page = await api(v + "/tables/big/rows?sort=-n&limit=2", "GET", undefined, admin)
    assert.equal(page.total, 10001)
    assert.equal(page.rows[0].n, 10000)
    const one = await api(v + "/tables/big/rows?filter=code.eq.c7777", "GET", undefined, admin)
    assert.equal(one.total, 1)
    console.log("sorted page and unique lookup over 10,001 rows in", Date.now() - t, "ms")
    t = Date.now()
    assert.equal((await api(v + "/tables/big/exports?format=json", "GET", undefined, admin)).rows.length, 10001)
    console.log("export of 10,001 rows in", Date.now() - t, "ms")
    await api(v + "/tables/big/aggregate", "GET", undefined, admin, 413)
    assert.equal(
      (
        await api(
          v +
            "/tables/big/aggregate?query=" +
            encodeURIComponent(JSON.stringify({ filter: { field: "n", op: "lt", value: 10 } })),
          "GET",
          undefined,
          admin,
        )
      ).matched,
      10,
    )
    // Label and order changes no longer need to read every row.
    const column = (await api(v + "/tables/big/schema", "GET", undefined, admin)).columns[0]
    await api(v + "/tables/big/columns/" + column.id, "PATCH", { changes: { label: "Number", position: 1 } }, admin)

    // --- A slow request body does not hold the database write lock.
    const slow = http.request({
      host: "127.0.0.1",
      port: s.port,
      path: rows,
      method: "POST",
      headers: { Authorization: admin, "Content-Type": "application/json", "Content-Length": 64 },
    })
    slow.on("error", () => {})
    slow.write('{"code":')
    await delay(300)
    t = Date.now()
    await api(rows, "POST", { code: "while-slow" }, admin)
    assert.ok(Date.now() - t < 3000, "write waited " + (Date.now() - t) + " ms behind a slow upload")
    slow.destroy()

    // --- Retention prunes expired history and leaves recent changes reversible.
    const old = await api(rows, "POST", { code: "keep" }, admin)
    const before = db.prepare("SELECT COUNT(*) AS n FROM sr_events").get().n
    db.prepare(
      "UPDATE sr_events SET created = '2000-01-01 00:00:00.000Z' WHERE cursor <= (SELECT cursor FROM sr_events WHERE record_id = ?)",
    ).run(old.id)
    await api(rows + "/" + old.id, "PATCH", { code: "kept", _revision: 1 }, admin)
    await api(v + "/admin/settings", "PATCH", { history_days: 1 }, admin)
    await api("/api/crons/stasharoo_housekeeping", "POST", undefined, s.superuser, 204)
    await until(
      () => db.prepare("SELECT COUNT(*) AS n FROM sr_events").get().n < before / 2,
      "retention did not clear the backlog: " + s.log().slice(-1500),
    )
    await undo(await newest(old.id))
    assert.equal((await api(rows + "/" + old.id, "GET", undefined, admin)).code, "keep")

    // --- Purging a resource with history.
    await api(v + "/tables/big", "DELETE", { confirm: "big" }, admin)
    const trashed = (await api(v + "/recycle-bin", "GET", undefined, admin)).resources[0]
    await api(v + "/recycle-bin/" + trashed.id, "DELETE", { confirm: "big" }, admin)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sr_events WHERE resource = ?").get(trashed.id).n, 0)
    db.close()
  } finally {
    await s.stop()
    rmSync(data, { recursive: true, force: true })
  }
})

test("runtime: anonymous and non-/api paths are rate limited", { skip: !PB, timeout: 60000 }, async () => {
  const data = temp()
  const s = await start(data, release, { RATE_LIMITS: "on" })
  try {
    let limited = 0
    for (let i = 0; i < 140; i++) if ((await fetch(s.base + "/public/v1/tables/none/rows")).status === 429) limited++
    assert.ok(limited > 0, "expected 429 after the /public/ limit")
  } finally {
    await s.stop()
    rmSync(data, { recursive: true, force: true })
  }
})

const hasHistory = spawnSync("git", ["cat-file", "-e", BEFORE_HARDENING + "^{commit}"], { cwd: root }).status === 0

test(
  "runtime: a populated earlier install upgrades in place",
  { skip: !PB || !hasHistory, timeout: 120000 },
  async () => {
    const data = temp()
    const old = temp()
    let s
    try {
      const archive = spawnSync("git", ["archive", BEFORE_HARDENING, "pb_hooks", "pb_migrations"], {
        cwd: root,
        maxBuffer: 64 * 1048576,
      })
      assert.equal(archive.status, 0)
      assert.equal(spawnSync("tar", ["-x", "-C", old], { input: archive.stdout }).status, 0)
      cpSync(join(release, "pb_hooks/vendor"), join(old, "pb_hooks/vendor"), { recursive: true })

      s = await start(data, old)
      await s.api(
        v + "/tables",
        "POST",
        {
          slug: "refs",
          name: "Refs",
          columns: [
            { key: "code", type: "text" },
            { key: "due", type: "date" },
          ],
        },
        s.admin,
      )
      const row = await s.api(v + "/tables/refs/rows", "POST", { code: "0042", due: "2024-01-31" }, s.admin)
      await s.api(v + "/tables/refs/rows/" + row.id, "PATCH", { due: "2024-05-05", _revision: 1 }, s.admin)
      const key = await s.api(v + "/keys", "POST", { name: "s3" }, s.admin)
      const cred = await s.api(v + "/keys/" + key.id + "/s3", "POST", {}, s.admin)
      await s.api(v + "/admin/settings", "PATCH", { max_upload_bytes: 1000, s3_enabled: 1 }, s.admin)
      await s.stop()

      s = await start(data)
      const upgraded = await s.api(v + "/tables/refs/rows/" + row.id, "GET", undefined, s.admin)
      assert.equal(upgraded.due, "2024-05-05")
      // History written by the old code (timestamps for dates) can still be undone.
      const event = (await s.api(v + "/tables/refs/rows/" + row.id + "/history", "GET", undefined, s.admin)).events.at(
        -1,
      )
      const preview = await s.api(
        v + "/tables/refs/rollback/preview",
        "POST",
        { mode: "event", event_id: event.id },
        s.admin,
      )
      await s.api(
        v + "/tables/refs/rollback",
        "POST",
        { mode: "event", event_id: event.id, confirmation: preview.confirmation },
        s.admin,
      )
      assert.equal((await s.api(v + "/tables/refs/rows/" + row.id, "GET", undefined, s.admin)).due, "2024-01-31")
      assert.equal((await s.api(v + "/admin/settings", "GET", undefined, s.admin)).max_upload_bytes, undefined)
      const db = new DatabaseSync(join(data, "data.db"))
      const sealed = db.prepare("SELECT s3_secret FROM sr_keys WHERE id = ?").get(key.id).s3_secret
      db.close()
      assert.match(sealed, /^enc1:/)
      const s3 = await import("./app.stasharoo-s3.client.mjs")
      const client = s3.client({
        endpoint: s.base + "/s3",
        host: "127.0.0.1:" + s.port,
        accessKey: cred.access_key_id,
        secret: cred.secret_access_key,
      })
      assert.equal(
        (await client.send("GET", "/s3")).status,
        200,
        "the secret issued before the upgrade still signs requests",
      )
    } finally {
      await s?.stop()
      rmSync(data, { recursive: true, force: true })
      rmSync(old, { recursive: true, force: true })
    }
  },
)
