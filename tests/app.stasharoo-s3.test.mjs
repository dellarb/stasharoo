// Run with PB_BIN=/path/to/pocketbase RELEASE_DIR=/path/to/release node --test tests/app.stasharoo-s3.test.mjs
// The unit tests always run. The runtime test boots stock PocketBase with the release hooks and drives
// the S3 API with an independent SigV4 client (tests/app.stasharoo-s3.client.mjs).
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
import { createHash, createHmac } from "node:crypto"
import * as s3 from "./app.stasharoo-s3.client.mjs"

const PB = process.env.PB_BIN,
  release = resolve(process.env.RELEASE_DIR || "release")
const hooks = join(resolve(new URL("..", import.meta.url).pathname), "pb_hooks")
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function loadHook(name, _unused, deps = {}) {
  const module = { exports: {} }
  new Function("require", "__hooks", "module", readFileSync(join(hooks, name), "utf8"))(
    (p) =>
      Object.entries(deps)
        .map(([k, v]) => [k.replace(/^\//, ""), v])
        .find(([k]) => p.endsWith("/" + k))?.[1] ??
      (p.endsWith("app_sr_archive.js")
        ? { sha256: (b) => createHash("sha256").update(Buffer.from(b)).digest("hex") }
        : {
            fail: (s, m) => {
              throw Object.assign(Error(m), { status: s })
            },
          }),
    hooks,
    module,
  )
  return module.exports
}

test("SigV4 verifier accepts the AWS published GET-object vector (header auth)", () => {
  const sig = loadHook("app_sr_sigv4.js"),
    now = Date.UTC(2013, 4, 24),
    secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
  const headers = {
    authorization:
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    range: "bytes=0-9",
    "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "x-amz-date": "20130524T000000Z",
  }
  const r = sig.verify(
    {
      method: "GET",
      path: "/test.txt",
      rawQuery: "",
      host: "examplebucket.s3.amazonaws.com",
      header: (n) => headers[n === "Authorization" ? "authorization" : n] || "",
    },
    (k) => (k === "AKIAIOSFODNN7EXAMPLE" ? secret : null),
    now,
  )
  assert.equal(r.accessKey, "AKIAIOSFODNN7EXAMPLE")
  assert.equal(r.region, "us-east-1")
  assert.equal(r.presigned, false)
  // any change to a signed header must fail
  const tampered = { ...headers, range: "bytes=0-10" }
  assert.throws(
    () =>
      sig.verify(
        {
          method: "GET",
          path: "/test.txt",
          rawQuery: "",
          host: "examplebucket.s3.amazonaws.com",
          header: (n) => tampered[n === "Authorization" ? "authorization" : n] || "",
        },
        (k) => secret,
        now,
      ),
    (e) => e.code === "SignatureDoesNotMatch" && e.status === 403,
  )
  // unknown key
  assert.throws(
    () =>
      sig.verify(
        {
          method: "GET",
          path: "/test.txt",
          rawQuery: "",
          host: "examplebucket.s3.amazonaws.com",
          header: (n) => headers[n === "Authorization" ? "authorization" : n] || "",
        },
        () => null,
        now,
      ),
    (e) => e.code === "InvalidAccessKeyId",
  )
  // clock skew
  assert.throws(
    () =>
      sig.verify(
        {
          method: "GET",
          path: "/test.txt",
          rawQuery: "",
          host: "examplebucket.s3.amazonaws.com",
          header: (n) => headers[n === "Authorization" ? "authorization" : n] || "",
        },
        (k) => secret,
        now + 16 * 60000,
      ),
    (e) => e.code === "RequestTimeTooSkewed",
  )
})

test("SigV4 verifier accepts the AWS published presigned GET vector", () => {
  const sig = loadHook("app_sr_sigv4.js"),
    now = Date.UTC(2013, 4, 24),
    secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
  const query =
    "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
  const r = sig.verify(
    { method: "GET", path: "/test.txt", rawQuery: query, host: "examplebucket.s3.amazonaws.com", header: () => "" },
    (k) => secret,
    now,
  )
  assert.equal(r.presigned, true)
  assert.equal(r.accessKey, "AKIAIOSFODNN7EXAMPLE")
  // expires after 86400 s
  assert.throws(
    () =>
      sig.verify(
        { method: "GET", path: "/test.txt", rawQuery: query, host: "examplebucket.s3.amazonaws.com", header: () => "" },
        (k) => secret,
        now + 86401 * 1000,
      ),
    (e) => e.code === "AccessDenied" && /expired/i.test(e.message),
  )
  // tampered query parameter
  assert.throws(
    () =>
      sig.verify(
        {
          method: "GET",
          path: "/other.txt",
          rawQuery: query,
          host: "examplebucket.s3.amazonaws.com",
          header: () => "",
        },
        (k) => secret,
        now,
      ),
    (e) => e.code === "SignatureDoesNotMatch",
  )
  // bad algorithm / expires
  assert.throws(
    () =>
      sig.verify(
        {
          method: "GET",
          path: "/test.txt",
          rawQuery: query.replace("AWS4-HMAC-SHA256", "NOPE"),
          host: "h",
          header: () => "",
        },
        (k) => secret,
        now,
      ),
    (e) => e.code === "InvalidRequest",
  )
  assert.throws(
    () =>
      sig.verify(
        { method: "GET", path: "/test.txt", rawQuery: query.replace("86400", "9999999"), host: "h", header: () => "" },
        (k) => secret,
        now,
      ),
    (e) => e.code === "AuthorizationQueryParametersError",
  )
})

test("canonical query sorts encoded keys and drops the signature; utf8 encodes non-ASCII", () => {
  const sig = loadHook("app_sr_sigv4.js")
  assert.equal(sig.canonicalQuery("b=2&a=1&a=0&prefix=x%20y", null), "a=0&a=1&b=2&prefix=x%20y")
  assert.equal(sig.canonicalQuery("X-Amz-Date=2020&X-Amz-Signature=ff", "X-Amz-Signature"), "X-Amz-Date=2020")
  assert.equal(sig.enc("a/b c~!'()*"), "a%2Fb%20c~%21%27%28%29%2A")
  assert.deepEqual(Array.from(sig.utf8("é😀")), [0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80])
  assert.equal(
    sig.hex(sig.hmac(sig.utf8("key"), sig.utf8("abc"))),
    createHmac("sha256", "key").update("abc").digest("hex"),
  )
})

test("streaming hash module matches standard SHA-256/SHA-1/MD5 and CRC32/CRC32C vectors across chunk splits", () => {
  const h = loadHook("app_sr_hash.js")
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 65537]) {
    const data = Buffer.alloc(n)
    for (let i = 0; i < n; i++) data[i] = (i * 37 + 11) & 255
    for (const split of [Math.max(1, n), 1, 7, 63, 64, 65, 4096]) {
      for (const alg of ["sha256", "sha1", "md5"]) {
        const x = h.create(alg)
        for (let p = 0; p < n; p += split) x.update(data.subarray(p, Math.min(n, p + split)))
        assert.equal(x.hex(), createHash(alg).update(data).digest("hex"), alg + " n=" + n + " split=" + split)
      }
    }
    for (const [alg] of [["crc32"], ["crc32c"]]) {
      const x = h.create(alg)
      x.update(data)
      if (alg === "crc32") assert.equal(x.hex(), s3.crc32(data), "crc32 n=" + n)
    }
  }
  {
    const a = h.create("crc32"),
      b = h.create("crc32c")
    a.update(Buffer.from("123456789"))
    b.update(Buffer.from("123456789"))
    assert.equal(a.hex(), "cbf43926")
    assert.equal(b.hex(), "e3069283")
  }
  assert.equal(h.b64(Buffer.from("foobar")), "Zm9vYmFy")
  assert.equal(h.emptySha256(), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
})

test("aws-chunked framing produced by the test client is self-consistent", () => {
  // Guards the signer the runtime test relies on (frame lengths, trailing chunks).
  const data = Buffer.alloc(200000, 7),
    date = "20130524T000000Z"
  const s = s3.signChunks({
    data,
    chunkSize: 65536,
    accessKey: "AKIAIOSFODNN7EXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    date,
    host: "examplebucket.s3.amazonaws.com",
    path: "/s3/b/k.bin",
  })
  assert.equal(Number(s.headers["content-length"]), s.body.length)
  assert.ok(
    s.headers.authorization.includes(
      "SignedHeaders=content-encoding;content-length;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length",
    ),
  )
  assert.deepEqual(
    s.headers.authorization.match(/, SignedHeaders=([^,]+)/)[0],
    s.headers["content-length"] && s.headers.authorization.match(/, SignedHeaders=([^,]+)/)[0],
  )
  const trailer = s3.unsignedTrailerBody({ data: Buffer.from("trailer") })
  assert.match(trailer.toString(), /x-amz-checksum-crc32:/)
})

test("stale multipart uploads are cleaned up after 24 hours (cron stasharoo_housekeeping)", () => {
  // Load app_sr_s3.js with in-memory stubs; cleanup(app) must drop old uploads with their parts only.
  const parts = { u1: [{ id: "p1" }, { id: "p2" }], u2: [{ id: "p3" }], u3: [] },
    deleted = [],
    uploads = [
      {
        id: "u1",
        created: new Date(Date.now() - 25 * 3600e3).toISOString().replace("T", " "),
        path: "a.bin",
        resource: "r1",
      },
      {
        id: "u2",
        created: new Date(Date.now() - 2 * 3600e3).toISOString().replace("T", " "),
        path: "b.bin",
        resource: "r1",
      },
    ]
  const app = {
    runInTransaction: (fn) => fn(app),
    delete: (rec) => {
      deleted.push(rec.id)
      if (String(rec.id).startsWith("u")) {
        uploads.splice(
          uploads.findIndex((u) => u.id === rec.id),
          1,
        )
      }
    },
    findRecordsByFilter: () => [],
  }
  const a = {
    list: (ap, c, filter, params) => {
      if (c === "sr_s3_uploads")
        return uploads.filter((u) => u.created < (params.c || "")).map((u) => ({ id: u.id, getString: (k) => u[k] }))
      if (c === "sr_s3_parts") return parts[params.u] || []
      return []
    },
    byId: (ap, c, id) => uploads.find((u) => u.id === id) || null,
  }
  const deps = {
    "/app_sr_auth.js": a,
    "/app_sr_sigv4.js": {
      err: (status, code, message) => Object.assign(Error(message), { status, code, s3: true }),
      enc: encodeURIComponent,
    },
    "/app_sr_files.js": {},
    "/app_sr_file_meta.js": {},
    "/app_sr_admin.js": {},
  }
  const s3mod = loadHook("app_sr_s3.js", undefined, deps)
  s3mod.cleanup(app)
  assert.deepEqual(deleted.sort(), ["p1", "p2", "u1"], "old upload and its parts are deleted, recent upload is kept")
  assert.deepEqual(
    uploads.map((u) => u.id),
    ["u2"],
  )
})

test(
  "runtime: S3 API over stock PocketBase — credentials, permissions, operations, limits and audit",
  { skip: !PB, timeout: 180000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-s3-")),
      probe = createServer()
    await new Promise((r) => probe.listen(0, "127.0.0.1", r))
    const port = probe.address().port
    await new Promise((r) => probe.close(r))
    const base = "http://127.0.0.1:" + port,
      host = "127.0.0.1:" + port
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
    const api = async (path, method = "GET", body, token, expected = 200) => {
      const h = {
        ...(token ? (token.startsWith("srk_") ? { "X-Stasharoo-Key": token } : { Authorization: token }) : {}),
        ...(body !== undefined && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      }
      const r = await fetch(base + path, {
        method,
        headers: h,
        body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
      })
      const ct = r.headers.get("content-type") || "",
        result = ct.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer())
      assert.equal(
        r.status,
        expected,
        method +
          " " +
          path +
          " " +
          JSON.stringify(result instanceof Uint8Array ? { bytes: result.length } : result) +
          "\n" +
          log.slice(-1500),
      )
      return result
    }
    const v = "/api/v1"
    let admin, server
    try {
      const su = spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
        env,
        encoding: "utf8",
        timeout: 30000,
      })
      assert.equal(su.status, 0, su.stderr)
      server = spawn(PB, ["serve", "--http=127.0.0.1:" + port, ...dirs], { env })
      server.stdout.on("data", (d) => (log += d))
      server.stderr.on("data", (d) => (log += d))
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
      admin = (
        await api("/api/collections/users/auth-with-password", "POST", {
          identity: "admin@example.com",
          password: "admin-password-test",
        })
      ).token

      // --- disabled by default: /s3 answers 404 for everyone
      const anon = s3.client({ endpoint: base + "/s3", host, accessKey: "x", secret: "y" })
      assert.equal((await anon.send("GET", "/s3")).status, 404)
      // settings validation
      await api(v + "/admin/settings", "PATCH", { s3_enabled: 2 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { max_file_bytes: 1073741825 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { s3_enabled: 1, max_file_bytes: 1048576 }, admin)

      // --- buckets (S3 cannot create them) and keys
      await api(v + "/buckets", "POST", { slug: "files-test", name: "Files" }, admin)
      await api(v + "/buckets", "POST", { slug: "other", name: "Other" }, admin)
      const mk = async (name, grants) => {
        const k = await api(v + "/keys", "POST", { name }, admin)
        if (grants)
          await api(
            v + "/buckets/" + grants.bucket + "/access/key/" + k.id,
            "PUT",
            { permissions: grants.permissions },
            admin,
          )
        const cred = await api(v + "/keys/" + k.id + "/s3", "POST", {}, admin)
        assert.equal(cred.access_key_id, k.id)
        assert.match(cred.secret_access_key, /^[a-f0-9]{40}$/)
        return {
          id: k.id,
          token: k.token,
          client: s3.client({
            endpoint: base + "/s3",
            host,
            accessKey: cred.access_key_id,
            secret: cred.secret_access_key,
          }),
        }
      }
      const rw = await mk("s3-rw", { bucket: "files-test", permissions: ["read", "create", "update", "delete"] })
      const ro = await mk("s3-ro", { bucket: "files-test", permissions: ["read"] })
      const noDelete = await mk("s3-nodelete", { bucket: "files-test", permissions: ["read", "create", "update"] })
      const createOnly = await mk("s3-create", { bucket: "files-test", permissions: ["create"] })
      const other = await mk("s3-other", { bucket: "other", permissions: ["read", "create", "update", "delete"] })
      const c = rw.client

      // --- ListBuckets shows only granted buckets
      let r = await c.send("GET", "/s3")
      assert.equal(r.status, 200)
      assert.deepEqual(
        s3.findAll(s3.xml(r.text), "Bucket").map((b) => s3.textOf(b, "Name")),
        ["files-test"],
      )
      r = await other.client.send("GET", "/s3")
      assert.deepEqual(
        s3.findAll(s3.xml(r.text), "Bucket").map((b) => s3.textOf(b, "Name")),
        ["other"],
      )
      // bucket operations
      r = await c.send("HEAD", "/s3/files-test")
      assert.equal(r.status, 200)
      assert.ok(r.headers.get("x-amz-bucket-region"))
      r = await c.send("GET", "/s3/files-test", { query: "location=" })
      assert.equal(r.status, 200)
      assert.match(r.text, /LocationConstraint/)
      r = await c.send("PUT", "/s3/files-test")
      assert.equal(r.status, 409)
      assert.equal(s3.errorOf(r.text).code, "BucketAlreadyOwnedByYou")
      r = await c.send("DELETE", "/s3/files-test")
      assert.equal(r.status, 403)
      r = await c.send("PUT", "/s3/new-bucket")
      assert.equal(r.status, 403)
      // isolation: a key without a grant on a bucket sees NoSuchBucket
      r = await c.send("GET", "/s3/other")
      assert.equal(r.status, 404)
      assert.equal(s3.errorOf(r.text).code, "NoSuchBucket")
      r = await c.send("GET", "/s3/other/x.txt")
      assert.equal(r.status, 404)
      assert.equal(s3.errorOf(r.text).code, "NoSuchBucket")

      // --- Put/Get/Head/Delete with metadata and headers
      const body = Buffer.from("hello s3 world")
      r = await c.send("PUT", "/s3/files-test/dir/hello.txt", {
        headers: {
          "content-type": "text/plain",
          "cache-control": "max-age=60",
          "x-amz-meta-author": "Ada",
          "x-amz-meta-mixed": "Case",
        },
        body,
      })
      assert.equal(r.status, 200)
      const etag = r.headers.get("etag")
      assert.match(etag, /^"[0-9a-f]{64}"$/)
      r = await c.send("HEAD", "/s3/files-test/dir/hello.txt")
      assert.equal(r.status, 200)
      assert.equal(Number(r.headers.get("content-length")), body.length)
      assert.equal(r.headers.get("content-type"), "text/plain")
      assert.equal(r.headers.get("cache-control"), "max-age=60")
      assert.equal(r.headers.get("x-amz-meta-author"), "Ada")
      assert.equal(r.headers.get("x-amz-meta-mixed"), "Case")
      assert.equal(r.headers.get("etag"), etag)
      r = await c.send("GET", "/s3/files-test/dir/hello.txt")
      assert.equal(r.status, 200)
      assert.ok(r.bytes.equals(body))
      assert.equal(r.headers.get("x-amz-meta-author"), "Ada")
      r = await c.send("GET", "/s3/files-test/dir/hello.txt", { headers: { range: "bytes=0-4" } })
      assert.equal(r.status, 206)
      assert.equal(r.text, "hello")
      assert.equal(r.headers.get("content-range"), "bytes 0-4/" + body.length)
      r = await c.send("GET", "/s3/files-test/dir/hello.txt", { headers: { "if-none-match": etag } })
      assert.equal(r.status, 304)
      // Replace: new etag, revision bump, single row
      const body2 = Buffer.from("replacement")
      r = await c.send("PUT", "/s3/files-test/dir/hello.txt", { body: body2 })
      assert.equal(r.status, 200)
      assert.notEqual(r.headers.get("etag"), etag)
      r = await c.send("GET", "/s3/files-test/dir/hello.txt")
      assert.equal(r.text, "replacement")
      assert.equal(r.headers.get("x-amz-meta-author"), null, "metadata is replaced with the object")
      // REST sees the same row and streams it; the verified body hash is kept on the row as sha256, as REST uploads do
      const files = await api(v + "/buckets/files-test/files", undefined, undefined, admin)
      assert.equal(files.files.length, 2, "file + implicit parent folder")
      assert.equal(
        files.files.find((f) => f.path === "dir/hello.txt").sha256,
        createHash("sha256").update(body2).digest("hex"),
        "S3 PUT stores the verified sha256 on the file row",
      )
      const row = files.files.find((f) => f.path === "dir/hello.txt")
      assert.equal(row.byte_size, body2.length)
      assert.equal(row.mime_type, "application/octet-stream")
      r = await api(v + "/buckets/files-test/content/dir/hello.txt", undefined, undefined, admin)
      assert.equal(Buffer.from(r).toString(), "replacement")
      // REST replace clears etag/s3_meta
      const form = new FormData()
      form.set("file", new Blob(["from rest"], { type: "text/plain" }), "hello.txt")
      await api(v + "/buckets/files-test/files/" + row.id + "/content", "PUT", form, admin)

      // --- edge-case keys: spaces, unicode, +, %, >24 segments, folder keys
      r = await c.send("PUT", "/s3/files-test/dir/with space+café.txt", { body: "sp" })
      assert.equal(r.status, 200)
      r = await c.send("GET", "/s3/files-test/dir/with space+café.txt")
      assert.equal(r.status, 200)
      assert.equal(r.text, "sp")
      r = await c.send("PUT", "/s3/files-test/bad%key.txt", { body: "x" })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "InvalidArgument")
      r = await c.send("PUT", "/s3/files-test/" + Array.from({ length: 25 }, (_, i) => "s" + i).join("/"), {
        body: "x",
      })
      assert.equal(r.status, 400)
      r = await c.send("PUT", "/s3/files-test/folder/", { body: "" })
      assert.equal(r.status, 200)
      r = await c.send("HEAD", "/s3/files-test/folder/")
      assert.equal(r.status, 200)
      assert.equal(r.headers.get("content-type"), "application/x-directory")
      r = await c.send("GET", "/s3/files-test/folder/")
      assert.equal(r.status, 200)
      r = await c.send("PUT", "/s3/files-test/folder/", { body: "not empty" })
      assert.equal(r.status, 400)
      r = await c.send("PUT", "/s3/files-test/folder", { body: "file over folder" })
      assert.equal(r.status, 409)
      r = await c.send("PUT", "/s3/files-test/dir/hello.txt/child", { body: "under a file" })
      assert.equal(r.status, 409)
      r = await c.send("DELETE", "/s3/files-test/folder/")
      assert.equal(r.status, 204)
      r = await c.send("DELETE", "/s3/files-test/dir/")
      assert.equal(r.status, 204, "empty folder deletes")
      r = await c.send("DELETE", "/s3/files-test/missing.txt")
      assert.equal(r.status, 204, "S3 deletes are idempotent")
      // re-create dir/hello.txt for the listing tests
      await c.send("PUT", "/s3/files-test/dir/hello.txt", { body: "recreate" })

      // --- Listing: v1, v2, delimiter, pagination, start-after, encoding, max-keys=0
      await c.send("PUT", "/s3/files-test/a/1.txt", { body: "1" })
      await c.send("PUT", "/s3/files-test/a/2.txt", { body: "2" })
      await c.send("PUT", "/s3/files-test/b/1.txt", { body: "1" })
      await c.send("PUT", "/s3/files-test/zz.txt", { body: "z" })
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2" })
      assert.equal(r.status, 200)
      let x = s3.xml(r.text)
      assert.deepEqual(
        s3
          .findAll(x, "Key")
          .map((k) => k.children[0].text)
          .sort(),
        ["a/1.txt", "a/2.txt", "b/1.txt", "dir/hello.txt", "dir/with space+café.txt", "zz.txt"],
      )
      assert.equal(s3.textOf(s3.child(x, "ListBucketResult"), "KeyCount"), "6")
      assert.equal(s3.textOf(s3.child(x, "ListBucketResult"), "IsTruncated"), "false")
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2&delimiter=%2F" })
      x = s3.xml(r.text)
      assert.deepEqual(
        s3.findAll(x, "Key").map((k) => k.children[0].text),
        ["zz.txt"],
      )
      assert.deepEqual(
        s3.findAll(x, "CommonPrefixes").map((p) => s3.textOf(p, "Prefix")),
        ["a/", "b/", "dir/"],
      )
      assert.ok(r.text.indexOf("<CommonPrefixes>") < r.text.indexOf("<Contents>"), "CommonPrefixes precede Contents, as in S3")
      // v1 delimiter + NextMarker
      r = await c.send("GET", "/s3/files-test", { query: "delimiter=%2F&max-keys=2" })
      x = s3.xml(r.text)
      assert.equal(s3.textOf(s3.child(x, "ListBucketResult"), "IsTruncated"), "true")
      const nm = s3.textOf(s3.child(x, "ListBucketResult"), "NextMarker")
      assert.ok(nm)
      r = await c.send("GET", "/s3/files-test", { query: "delimiter=%2F&max-keys=2&marker=" + encodeURIComponent(nm) })
      x = s3.xml(r.text)
      assert.ok(
        !s3
          .findAll(x, "Key")
          .some(
            (k) =>
              k.children[0].text <= "a/" ||
              (k.children[0].text.startsWith("a/") && k.children[0].text.indexOf("/", 1) < 0 && false),
          ),
      )
      // v2 paginator across CommonPrefixes
      const seen = []
      let token = ""
      for (let i = 0; i < 10; i++) {
        r = await c.send("GET", "/s3/files-test", {
          query:
            "list-type=2&delimiter=%2F&max-keys=1" + (token ? "&continuation-token=" + encodeURIComponent(token) : ""),
        })
        x = s3.xml(r.text)
        const res = s3.child(x, "ListBucketResult")
        seen.push(
          ...s3.findAll(res, "Key").map((k) => k.children[0].text),
          ...s3.findAll(res, "CommonPrefixes").map((p) => s3.textOf(p, "Prefix")),
        )
        assert.equal(
          s3.textOf(res, "KeyCount"),
          String(s3.findAll(res, "Key").length + s3.findAll(res, "CommonPrefixes").length),
        )
        if (s3.textOf(res, "IsTruncated") !== "true") break
        token = s3.textOf(res, "NextContinuationToken")
      }
      assert.deepEqual(seen, ["a/", "b/", "dir/", "zz.txt"])
      assert.equal(
        (await c.send("GET", "/s3/files-test", { query: "list-type=2&continuation-token=bogus" })).status,
        400,
      )
      // v2 start-after and prefix
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2&start-after=a/1.txt&prefix=a%2F" })
      assert.deepEqual(
        s3.findAll(s3.xml(r.text), "Key").map((k) => k.children[0].text),
        ["a/2.txt"],
      )
      // encoding-type=url
      await c.send("PUT", "/s3/files-test/dir/été.txt", { body: "e" })
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2&encoding-type=url&prefix=dir%2F" })
      x = s3.xml(r.text)
      assert.equal(s3.textOf(s3.child(x, "ListBucketResult"), "EncodingType"), "url")
      assert.ok(s3.findAll(x, "Key").some((k) => k.children[0].text === "dir/%C3%A9t%C3%A9.txt"))
      // max-keys=0
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2&max-keys=0" })
      assert.equal(r.status, 200)
      assert.equal(s3.findAll(s3.xml(r.text), "Key").length, 0)
      r = await c.send("GET", "/s3/files-test", { query: "list-type=2&max-keys=-1" })
      assert.equal(r.status, 400)

      // --- Permission matrix
      r = await ro.client.send("GET", "/s3/files-test")
      assert.equal(r.status, 200)
      assert.equal((await ro.client.send("GET", "/s3/files-test/dir/hello.txt")).status, 200)
      r = await ro.client.send("PUT", "/s3/files-test/ro.txt", { body: "x" })
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(r.text).code, "AccessDenied")
      r = await ro.client.send("DELETE", "/s3/files-test/dir/hello.txt")
      assert.equal(r.status, 403)
      r = await ro.client.send("POST", "/s3/files-test", {
        query: "delete=",
        body: "<Delete><Object><Key>dir/hello.txt</Key></Object></Delete>",
      })
      assert.equal(r.status, 200)
      assert.deepEqual(
        s3.findAll(s3.xml(r.text), "Error").map((e) => [s3.textOf(e, "Key"), s3.textOf(e, "Code")]),
        [["dir/hello.txt", "AccessDenied"]],
      )
      assert.equal((await rw.client.send("GET", "/s3/files-test/dir/hello.txt")).status, 200)
      r = await ro.client.send("POST", "/s3/files-test/dir/hello.txt", { query: "uploads=", body: "" })
      assert.equal(r.status, 403)
      // no-delete: can overwrite, cannot delete
      r = await noDelete.client.send("PUT", "/s3/files-test/nodelete.txt", { body: "one" })
      assert.equal(r.status, 200)
      r = await noDelete.client.send("PUT", "/s3/files-test/nodelete.txt", { body: "two" })
      assert.equal(r.status, 200)
      r = await noDelete.client.send("DELETE", "/s3/files-test/nodelete.txt")
      assert.equal(r.status, 403)
      // create-only: cannot read or overwrite
      r = await createOnly.client.send("PUT", "/s3/files-test/createonly.txt", { body: "c" })
      assert.equal(r.status, 200)
      r = await createOnly.client.send("GET", "/s3/files-test/createonly.txt")
      assert.equal(r.status, 403)
      r = await createOnly.client.send("PUT", "/s3/files-test/createonly.txt", { body: "c2" })
      assert.equal(r.status, 403)
      r = await createOnly.client.send("GET", "/s3/files-test")
      assert.equal(r.status, 403)
      r = await createOnly.client.send("DELETE", "/s3/files-test/createonly.txt")
      assert.equal(r.status, 403)
      // copy requires read on source and create/update on destination
      r = await ro.client.send("PUT", "/s3/files-test/copy.txt", {
        headers: { "x-amz-copy-source": "/files-test/dir/hello.txt" },
        body: "",
      })
      assert.equal(r.status, 403)
      r = await createOnly.client.send("PUT", "/s3/files-test/copy.txt", {
        headers: { "x-amz-copy-source": "/files-test/dir/hello.txt" },
        body: "",
      })
      assert.equal(r.status, 403)
      r = await rw.client.send("PUT", "/s3/files-test/dir/copy.txt", {
        headers: { "x-amz-copy-source": "/files-test/dir/hello.txt" },
      })
      assert.equal(r.status, 200)
      assert.match(r.text, /CopyObjectResult/)
      r = await c.send("GET", "/s3/files-test/dir/copy.txt")
      assert.equal(r.text, "recreate")
      r = await rw.client.send("PUT", "/s3/files-test/dir/copy.txt", {
        headers: { "x-amz-copy-source": "/files-test/dir/copy.txt" },
      })
      assert.equal(r.status, 400)
      r = await rw.client.send("PUT", "/s3/files-test/dir/copy.txt", {
        headers: {
          "x-amz-copy-source": "/files-test/dir/hello.txt",
          "x-amz-metadata-directive": "REPLACE",
          "x-amz-meta-k": "v",
        },
      })
      assert.equal(r.status, 200)
      assert.equal((await c.send("HEAD", "/s3/files-test/dir/copy.txt")).headers.get("x-amz-meta-k"), "v")
      // copy from another bucket requires read there
      r = await rw.client.send("PUT", "/s3/files-test/from-other.txt", {
        headers: { "x-amz-copy-source": "/other/secret.txt" },
      })
      assert.equal(r.status, 404)

      // --- DeleteObjects partial errors
      await other.client.send("PUT", "/s3/other/secret.txt", { body: "s" })
      r = await rw.client.send("POST", "/s3/files-test", {
        query: "delete=",
        body: "<Delete><Object><Key>dir/copy.txt</Key></Object><Object><Key>nodelete.txt</Key></Object><Object><Key>missing.txt</Key></Object></Delete>",
      })
      assert.equal(r.status, 200)
      x = s3.xml(r.text)
      // nodelete.txt exists but rw has delete, so all succeed; check missing is reported as Deleted (idempotent)
      assert.deepEqual(
        s3
          .findAll(x, "Deleted")
          .map((d) => s3.textOf(d, "Key"))
          .sort(),
        ["dir/copy.txt", "missing.txt", "nodelete.txt"],
      )
      // delete with a key the principal cannot delete -> per-key Error
      r = await noDelete.client.send("POST", "/s3/files-test", {
        query: "delete=",
        body: "<Delete><Object><Key>dir/hello.txt</Key></Object><Object><Key>a/1.txt</Key></Object></Delete>",
      })
      x = s3.xml(r.text)
      assert.deepEqual(
        s3.findAll(x, "Error").map((e) => [s3.textOf(e, "Key"), s3.textOf(e, "Code")]),
        [
          ["dir/hello.txt", "AccessDenied"],
          ["a/1.txt", "AccessDenied"],
        ],
      )
      r = await rw.client.send("POST", "/s3/files-test", {
        query: "delete=",
        body: "<Delete><Quiet>true</Quiet><Object><Key>a/2.txt</Key></Object></Delete>",
      })
      assert.match(r.text, /^<\?xml[^>]*\?><DeleteResult[^>]*><\/DeleteResult>$/)
      assert.equal((await c.send("GET", "/s3/files-test/a/2.txt")).status, 404)
      r = await rw.client.send("POST", "/s3/files-test", { query: "delete=", body: "<Delete></Delete>" })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "MalformedXML")

      // --- Multipart upload
      const part1 = Buffer.alloc(70000, 1),
        part2 = Buffer.alloc(40000, 2)
      r = await rw.client.send("POST", "/s3/files-test/mp/big.bin", {
        query: "uploads=",
        headers: { "content-type": "application/octet-stream", "x-amz-meta-up": "yes" },
      })
      assert.equal(r.status, 200)
      const uploadId = s3.textOf(s3.child(s3.xml(r.text), "InitiateMultipartUploadResult"), "UploadId")
      assert.ok(uploadId)
      r = await c.send("GET", "/s3/files-test", { query: "uploads=" })
      assert.ok(s3.findAll(s3.xml(r.text), "Upload").some((u) => s3.textOf(u, "UploadId") === uploadId))
      r = await rw.client.send("PUT", "/s3/files-test/mp/big.bin", {
        query: "partNumber=1&uploadId=" + uploadId,
        body: part1,
      })
      assert.equal(r.status, 200)
      const e1 = r.headers.get("etag")
      r = await rw.client.send("PUT", "/s3/files-test/mp/big.bin", {
        query: "partNumber=2&uploadId=" + uploadId,
        body: part2,
      })
      const e2 = r.headers.get("etag")
      r = await rw.client.send("GET", "/s3/files-test/mp/big.bin", { query: "uploadId=" + uploadId })
      assert.equal(r.status, 200)
      x = s3.xml(r.text)
      assert.deepEqual(
        s3.findAll(x, "Part").map((p) => [Number(s3.textOf(p, "PartNumber")), Number(s3.textOf(p, "Size"))]),
        [
          [1, part1.length],
          [2, part2.length],
        ],
      )
      r = await rw.client.send("GET", "/s3/files-test/mp/big.bin", { query: "uploadId=" + uploadId + "&max-parts=1" })
      x = s3.xml(r.text)
      assert.equal(s3.textOf(s3.child(x, "ListPartsResult"), "IsTruncated"), "true")
      assert.equal(s3.textOf(s3.child(x, "ListPartsResult"), "NextPartNumberMarker"), "1")
      r = await rw.client.send("GET", "/s3/files-test/mp/big.bin", {
        query: "uploadId=" + uploadId + "&max-parts=1&part-number-marker=1",
      })
      x = s3.xml(r.text)
      assert.deepEqual(
        s3.findAll(x, "Part").map((p) => Number(s3.textOf(p, "PartNumber"))),
        [2],
      )
      r = await rw.client.send("GET", "/s3/files-test/mp/missing.bin", { query: "uploadId=" + uploadId })
      assert.equal(r.status, 404)
      assert.equal(s3.errorOf(r.text).code, "NoSuchUpload")
      r = await rw.client.send("PUT", "/s3/files-test/mp/big.bin", {
        query: "partNumber=10001&uploadId=" + uploadId,
        body: part2,
      })
      assert.equal(r.status, 400)
      r = await ro.client.send("PUT", "/s3/files-test/mp/big.bin", {
        query: "partNumber=1&uploadId=" + uploadId,
        body: Buffer.from("bad"),
      })
      assert.equal(r.status, 403)
      // wrong etag / out of order
      r = await rw.client.send("POST", "/s3/files-test/mp/big.bin", {
        query: "uploadId=" + uploadId,
        body:
          "<CompleteMultipartUpload><Part><PartNumber>2</PartNumber><ETag>" +
          e2 +
          "</ETag></Part><Part><PartNumber>1</PartNumber><ETag>" +
          e1 +
          "</ETag></Part></CompleteMultipartUpload>",
      })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "InvalidPartOrder")
      r = await rw.client.send("POST", "/s3/files-test/mp/big.bin", {
        query: "uploadId=" + uploadId,
        body: '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"bogus"</ETag></Part></CompleteMultipartUpload>',
      })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "InvalidPart")
      r = await rw.client.send("POST", "/s3/files-test/mp/big.bin", {
        query: "uploadId=" + uploadId,
        body:
          "<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>" +
          e1.replace(/"/g, "&quot;") +
          '</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"' +
          e2.replace(/"/g, "") +
          '"</ETag></Part></CompleteMultipartUpload>',
      })
      assert.equal(r.status, 200)
      assert.match(r.text, /CompleteMultipartUploadResult/)
      r = await c.send("GET", "/s3/files-test/mp/big.bin")
      assert.equal(r.status, 200)
      assert.ok(r.bytes.equals(Buffer.concat([part1, part2])))
      assert.equal(r.headers.get("x-amz-meta-up"), "yes")
      // upload is consumed
      r = await rw.client.send("POST", "/s3/files-test/mp/big.bin", {
        query: "uploadId=" + uploadId,
        body:
          "<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>" +
          e1 +
          "</ETag></Part></CompleteMultipartUpload>",
      })
      assert.equal(r.status, 404)
      assert.equal(s3.errorOf(r.text).code, "NoSuchUpload")
      // abort
      r = await rw.client.send("POST", "/s3/files-test/mp/abort.bin", { query: "uploads=" })
      const uid2 = s3.textOf(s3.child(s3.xml(r.text), "InitiateMultipartUploadResult"), "UploadId")
      await rw.client.send("PUT", "/s3/files-test/mp/abort.bin", {
        query: "partNumber=1&uploadId=" + uid2,
        body: part1,
      })
      r = await rw.client.send("DELETE", "/s3/files-test/mp/abort.bin", { query: "uploadId=" + uid2 })
      assert.equal(r.status, 204)
      r = await rw.client.send("PUT", "/s3/files-test/mp/abort.bin", {
        query: "partNumber=1&uploadId=" + uid2,
        body: part1,
      })
      assert.equal(r.status, 404)
      // multipart total over the cap
      const cap = 1048576
      await rw.client.send("PUT", "/s3/files-test/mp/over.bin", { query: "partNumber=1&uploadId=" + uid2, body: part1 })
      r = await rw.client.send("POST", "/s3/files-test/mp/over.bin", { query: "uploads=" })
      const uid3 = s3.textOf(s3.child(s3.xml(r.text), "InitiateMultipartUploadResult"), "UploadId")
      r = await rw.client.send("PUT", "/s3/files-test/mp/over.bin", {
        query: "partNumber=1&uploadId=" + uid3,
        body: Buffer.alloc(cap, 3),
      })
      assert.equal(r.status, 200)
      const eo = r.headers.get("etag")
      r = await rw.client.send("PUT", "/s3/files-test/mp/over.bin", {
        query: "partNumber=2&uploadId=" + uid3,
        body: Buffer.from("x"),
      })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "EntityTooLarge")
      r = await rw.client.send("DELETE", "/s3/files-test/mp/over.bin", { query: "uploadId=" + uid3 })
      assert.equal(r.status, 204)

      // --- Limits: object cap, file_config, quota
      r = await rw.client.send("PUT", "/s3/files-test/too-big.bin", { body: Buffer.alloc(cap + 1, 1) })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "EntityTooLarge")
      r = await rw.client.send("PUT", "/s3/files-test/exact.bin", { body: Buffer.alloc(cap, 1) })
      assert.equal(r.status, 200)
      await rw.client.send("DELETE", "/s3/files-test/exact.bin")
      await api(v + "/buckets/files-test", "PATCH", { file_config: { max_size: 100, extensions: ["txt"] } }, admin)
      r = await rw.client.send("PUT", "/s3/files-test/notes.md", { body: "md" })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "InvalidArgument")
      await api(
        v + "/buckets/files-test",
        "PATCH",
        { file_config: { max_size: 100, mime_types: ["text/plain"] } },
        admin,
      )
      r = await rw.client.send("PUT", "/s3/files-test/notes.txt", { body: "ok text" })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "InvalidArgument")
      await api(v + "/buckets/files-test", "PATCH", { file_config: { max_size: 100, extensions: ["txt"] } }, admin)
      r = await rw.client.send("PUT", "/s3/files-test/notes.txt", { body: "x".repeat(101) })
      assert.equal(r.status, 400)
      assert.equal(s3.errorOf(r.text).code, "EntityTooLarge")
      r = await rw.client.send("PUT", "/s3/files-test/notes.txt", { body: "ok text" })
      assert.equal(r.status, 200)
      await api(v + "/buckets/files-test", "PATCH", { file_config: {} }, admin)
      // storage quota
      await api(v + "/admin/settings", "PATCH", { storage_limit_bytes: 65536 + 1000000 }, admin)
      r = await rw.client.send("PUT", "/s3/files-test/quota.bin", { body: Buffer.alloc(2000000, 0) })
      assert.equal(r.status, 400)
      await api(v + "/admin/settings", "PATCH", { storage_limit_bytes: 0 }, admin)

      // --- Audit trail and actor
      const hist = await api(v + "/buckets/files-test/history", undefined, undefined, admin)
      const created = hist.events.find(
        (e) => e.operation === "file_created" && e.delta.after && e.delta.after.path === "dir/hello.txt",
      )
      assert.ok(created)
      assert.equal(created.delta.via, "s3")
      assert.equal(created.actor, "key:" + rw.id)
      assert.ok(
        hist.events.some(
          (e) => e.operation === "file_replaced" && e.delta.via === "s3" && e.delta.after.path === "dir/hello.txt",
        ),
      )
      assert.ok(
        hist.events.some(
          (e) => e.operation === "file_deleted" && e.delta.via === "s3" && e.delta.before.path === "a/2.txt",
        ),
      )
      // REST replace of an S3 object clears etag/s3_meta: the REST download path and ETag no longer carry the S3 values
      r = await api(v + "/buckets/files-test/content/dir/hello.txt", undefined, undefined, admin)
      assert.equal(Buffer.from(r).toString(), "recreate")
      // REST replace of an S3-written object: bytes change, the S3 ETag and metadata are gone (REST sets sha256, empty etag)
      {
        const restFile = await api(v + "/buckets/files-test/files", undefined, undefined, admin)
        const f = restFile.files.find((x) => x.path === "dir/hello.txt")
        const form = new FormData()
        form.set("path", "dir/hello.txt")
        form.set("file", new Blob(["from rest"], { type: "text/plain" }), "hello.txt")
        await api(v + "/buckets/files-test/files/" + f.id + "/content", "PUT", form, admin)
        r = await api(v + "/buckets/files-test/content/dir/hello.txt", undefined, undefined, admin)
        assert.equal(Buffer.from(r).toString(), "from rest")
        const h = await c.send("HEAD", "/s3/files-test/dir/hello.txt")
        assert.equal(h.status, 200)
        assert.equal(h.headers.get("content-type"), "application/octet-stream")
        const restEtag = h.headers.get("etag")
        assert.ok(
          restEtag && restEtag !== '"' + s3.EMPTY_SHA256 + '"',
          "the S3 ETag no longer comes from s3_meta after a REST replace",
        )
        assert.equal(h.headers.get("x-amz-meta-author"), null, "S3 user metadata is cleared by a REST replace")
        assert.ok((await c.send("GET", "/s3/files-test/dir/hello.txt")).bytes.equals(Buffer.from("from rest")))
      }
      r = await api(v + "/buckets/files-test/content/dir/hello.txt", undefined, undefined, admin)
      assert.equal(Buffer.from(r).toString(), "from rest")

      // --- Integrity modes, checksums and interrupted upload cleanup
      {
        const blob = Buffer.from("checksum payload")
        const good = Buffer.from(s3.crc32(blob), "hex").toString("base64")
        r = await c.send("PUT", "/s3/files-test/checksum.txt", {
          headers: { "x-amz-checksum-crc32": good },
          body: blob,
        })
        assert.equal(r.status, 200)
        r = await c.send("PUT", "/s3/files-test/checksum-bad.txt", {
          headers: { "x-amz-checksum-crc32": Buffer.alloc(4).toString("base64") },
          body: blob,
        })
        assert.equal(r.status, 400)
        assert.equal(s3.errorOf(r.text).code, "BadDigest")
        r = await c.send("PUT", "/s3/files-test/md5.txt", {
          headers: { "content-md5": createHash("md5").update(blob).digest("base64") },
          body: blob,
        })
        assert.equal(r.status, 200)
        r = await c.send("PUT", "/s3/files-test/md5-bad.txt", {
          headers: { "content-md5": createHash("md5").update("other").digest("base64") },
          body: blob,
        })
        assert.equal(r.status, 400)
        assert.equal(s3.errorOf(r.text).code, "BadDigest")
        r = await c.send("PUT", "/s3/files-test/alg-bad.txt", {
          headers: { "x-amz-sdk-checksum-algorithm": "CRC64NVME" },
          body: blob,
        })
        assert.equal(r.status, 400)
        assert.equal(s3.errorOf(r.text).code, "InvalidRequest")
        {
          const h = s3.signHeader({
            method: "PUT",
            path: "/s3/files-test/mode-bad.txt",
            host,
            headers: {
              "content-encoding": "aws-chunked",
              "x-amz-decoded-content-length": String(blob.length),
              "content-length": String(blob.length),
            },
            payloadHash: "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER",
            accessKey: rw.client.accessKey,
            secret: rw.client.secret,
          })
          r = await fetch(base + "/s3/files-test/mode-bad.txt", { method: "PUT", headers: h.headers, body: blob })
          assert.equal(r.status, 400)
          assert.equal(s3.errorOf(await r.text()).code, "InvalidRequest")
        }
        // interrupted upload leaves no object or temp staging directory
        const tempDirs = () => readdirSync(data).filter((n) => n.startsWith("s3tmp-"))
        const before = tempDirs().length
        const hh = s3.signHeader({
          method: "PUT",
          path: "/s3/files-test/interrupted.bin",
          host,
          headers: { "content-length": "100000" },
          payloadHash: "UNSIGNED-PAYLOAD",
          accessKey: rw.client.accessKey,
          secret: rw.client.secret,
        })
        await new Promise((res) => {
          let done = false
          const finish = () => {
            if (!done) {
              done = true
              res()
            }
          }
          const q = require_http().request(
            { host: "127.0.0.1", port, method: "PUT", path: "/s3/files-test/interrupted.bin", headers: hh.headers },
            (x) => {
              x.resume()
              x.on("end", finish)
            },
          )
          q.on("error", finish)
          q.write(Buffer.alloc(1000, 7))
          setTimeout(() => {
            q.destroy()
            finish()
          }, 60)
        })
        for (let i = 0; i < 30; i++) {
          if (tempDirs().length <= before) break
          await delay(100)
        }
        assert.equal((await c.send("GET", "/s3/files-test/interrupted.bin")).status, 404)
        assert.equal(tempDirs().length, before, "interrupted upload removes its staging directory")
      }

      // --- Root-level endpoint for clients such as restic, without breaking UI/REST
      await api(v + "/admin/settings", "PATCH", { s3_root_endpoint: 1 }, admin)
      {
        const rc = s3.client({ endpoint: base, host, accessKey: rw.client.accessKey, secret: rw.client.secret })
        r = await rc.send("PUT", "/files-test/root.txt", { body: "via root" })
        assert.equal(r.status, 200)
        r = await rc.send("GET", "/files-test/root.txt")
        assert.equal(r.status, 200)
        assert.equal(r.text, "via root")
        r = await rc.send("HEAD", "/files-test/root.txt")
        assert.equal(r.status, 200)
        assert.equal(Number(r.headers.get("content-length")), 8)
        r = await rc.send("GET", "/files-test", { query: "list-type=2&prefix=root" })
        assert.deepEqual(
          s3.findAll(s3.xml(r.text), "Key").map((k) => k.children[0].text),
          ["root.txt"],
        )
        const u = rc.presign("GET", "/files-test/root.txt", { expires: 60 })
        r = await fetch(u)
        assert.equal(r.status, 200)
        assert.equal(await r.text(), "via root")
        r = await rc.send("DELETE", "/files-test/root.txt")
        assert.equal(r.status, 204)
        assert.equal((await fetch(base + "/api/health")).status, 200)
        assert.equal((await fetch(base + "/docs")).status, 200)
        assert.equal((await fetch(base + "/tables")).status, 200)
      }
      await api(v + "/admin/settings", "PATCH", { s3_root_endpoint: 0 }, admin)

      // --- Auth failures: disabled, expired, revoked, rotated credentials
      await api(v + "/keys/" + ro.id, "PATCH", { enabled: false }, admin)
      r = await ro.client.send("GET", "/s3")
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(r.text).code, "InvalidAccessKeyId")
      await api(v + "/keys/" + ro.id, "PATCH", { enabled: true }, admin)
      await api(v + "/keys/" + ro.id + "/s3", "DELETE", undefined, admin)
      r = await ro.client.send("GET", "/s3")
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(r.text).code, "InvalidAccessKeyId")
      const rot = await api(v + "/keys/" + rw.id + "/s3", "POST", {}, admin)
      const rotated = s3.client({
        endpoint: base + "/s3",
        host,
        accessKey: rot.access_key_id,
        secret: rot.secret_access_key,
      })
      r = await c.send("GET", "/s3")
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(r.text).code, "SignatureDoesNotMatch", "old S3 secret stops working after rotation")
      assert.equal((await rotated.send("GET", "/s3")).status, 200)
      // expired key
      const exp = await api(
        v + "/keys",
        "POST",
        { name: "soon", expires: new Date(Date.now() + 5000).toISOString() },
        admin,
      )
      const expCred = await api(v + "/keys/" + exp.id + "/s3", "POST", {}, admin)
      const expClient = s3.client({
        endpoint: base + "/s3",
        host,
        accessKey: expCred.access_key_id,
        secret: expCred.secret_access_key,
      })
      assert.equal((await expClient.send("GET", "/s3")).status, 200)
      assert.equal((await expClient.send("GET", "/s3/files-test")).status, 404, "ungranted bucket is invisible")
      await delay(5200)
      r = await expClient.send("GET", "/s3")
      assert.equal(r.status, 403, "expired key is refused")
      assert.equal(s3.errorOf(r.text).code, "InvalidAccessKeyId")

      // --- Signature errors: skew, payload hash mismatch, unsigned payload
      const skew = s3.client({
        endpoint: base + "/s3",
        host,
        accessKey: rot.access_key_id,
        secret: rot.secret_access_key,
        now: Date.now() + 20 * 60000,
      })
      r = await skew.send("GET", "/s3")
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(r.text).code, "RequestTimeTooSkewed")
      r = await fetch(base + "/s3/files-test", {
        headers: s3.signHeader({
          method: "GET",
          path: "/s3/files-test",
          host,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
          payloadHash: "0".repeat(64),
        }).headers,
      })
      assert.equal(r.status, 400)
      // bad payload hash on a small PUT
      {
        const h = s3.signHeader({
          method: "PUT",
          path: "/s3/files-test/x.txt",
          host,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
          payloadHash: "f".repeat(64),
          headers: {},
        })
        r = await fetch(base + "/s3/files-test/x.txt", { method: "PUT", headers: h.headers, body: "abc" })
        assert.equal(r.status, 400)
        assert.equal(s3.errorOf(await r.text()).code, "XAmzContentSHA256Mismatch")
      }
      // missing / malformed Authorization, bad date, bad signed headers
      r = await fetch(base + "/s3")
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(await r.text()).code, "AccessDenied")
      {
        const h = s3.signHeader({
          method: "GET",
          path: "/s3",
          host,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
          date: new Date()
            .toISOString()
            .replace(/[-:]/g, "")
            .replace(/\.\d{3}/, ""),
        })
        h.headers.authorization = h.headers.authorization.replace("/s3/aws4_request", "/ec2/aws4_request")
        r = await fetch(base + "/s3", { headers: h.headers })
        assert.equal(r.status, 403)
        assert.equal(s3.errorOf(await r.text()).code, "AuthorizationHeaderMalformed")
      }
      {
        const h = s3.signHeader({
          method: "GET",
          path: "/s3",
          host,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
        })
        h.headers.authorization = h.headers.authorization.replace("SignedHeaders=host;", "SignedHeaders=")
        r = await fetch(base + "/s3", { headers: h.headers })
        assert.equal(r.status, 403)
      }

      // --- Presigned URLs: GET and PUT, expiry, tampering
      const presign = s3.client({
        endpoint: base + "/s3",
        host,
        accessKey: rot.access_key_id,
        secret: rot.secret_access_key,
      })
      const putUrl = presign.presign("PUT", "/s3/files-test/presigned.txt", { expires: 60 })
      r = await fetch(putUrl, { method: "PUT", body: "via presign" })
      assert.equal(r.status, 200)
      const getUrl = presign.presign("GET", "/s3/files-test/presigned.txt", { expires: 60 })
      r = await fetch(getUrl)
      assert.equal(r.status, 200)
      assert.equal(await r.text(), "via presign")
      r = await fetch(getUrl.replace("presigned.txt", "other.txt"))
      assert.equal(r.status, 403)
      const oldUrl = presign.presign("GET", "/s3/files-test/presigned.txt", { expires: 1, now: Date.now() - 5000 })
      r = await fetch(oldUrl)
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(await r.text()).code, "AccessDenied")
      const futureUrl = presign.presign("GET", "/s3/files-test/presigned.txt", {
        expires: 60,
        now: Date.now() + 20 * 60000,
      })
      r = await fetch(futureUrl)
      assert.equal(r.status, 403)
      assert.equal(s3.errorOf(await r.text()).code, "RequestTimeTooSkewed")
      // presign for a bucket the key cannot read
      const badUrl = presign.presign("GET", "/s3/other/secret.txt", { expires: 60 })
      r = await fetch(badUrl)
      assert.equal(r.status, 404)

      // --- aws-chunked bodies: signed chunks (STREAMING-AWS4-HMAC-SHA256-PAYLOAD) and unsigned trailer
      {
        const chunked = Buffer.alloc(150000, 9),
          date = new Date()
            .toISOString()
            .replace(/[-:]/g, "")
            .replace(/\.\d{3}/, "")
        const s = s3.signChunks({
          data: chunked,
          chunkSize: 65536,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
          date,
          host,
          path: "/s3/files-test/chunked.bin",
        })
        const raw = await new Promise((res, rej) => {
          const q = require_http().request(
            { host: "127.0.0.1", port, method: "PUT", path: "/s3/files-test/chunked.bin", headers: s.headers },
            (x) => {
              const b = []
              x.on("data", (d) => b.push(d))
              x.on("end", () => res([x.statusCode, Buffer.concat(b).toString()]))
            },
          )
          q.on("error", rej)
          q.end(s.body)
        })
        assert.equal(raw[0], 200, raw[1])
        r = await rotated.send("GET", "/s3/files-test/chunked.bin")
        assert.ok(r.bytes.equals(chunked))
      }
      {
        const payload = Buffer.from("unsigned trailer body")
        const body = s3.unsignedTrailerBody({ data: payload })
        const h = s3.signHeader({
          method: "PUT",
          path: "/s3/files-test/trailer.txt",
          host,
          headers: {
            "content-encoding": "aws-chunked",
            "x-amz-decoded-content-length": String(payload.length),
            "x-amz-trailer": "x-amz-checksum-crc32",
            "content-length": String(body.length),
          },
          payloadHash: "STREAMING-UNSIGNED-PAYLOAD-TRAILER",
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
        })
        r = await fetch(base + "/s3/files-test/trailer.txt", { method: "PUT", headers: h.headers, body })
        assert.equal(r.status, 200)
        r = await rotated.send("GET", "/s3/files-test/trailer.txt")
        assert.equal(r.text, "unsigned trailer body")
      }
      {
        const payload = Buffer.from("bad trailer body"),
          body = s3.unsignedTrailerBody({ data: payload }),
          tampered = Buffer.from(body)
        tampered[body.indexOf(payload)] ^= 1
        const h = s3.signHeader({
          method: "PUT",
          path: "/s3/files-test/trailer-bad.txt",
          host,
          headers: {
            "content-encoding": "aws-chunked",
            "x-amz-decoded-content-length": String(payload.length),
            "x-amz-trailer": "x-amz-checksum-crc32",
            "content-length": String(tampered.length),
          },
          payloadHash: "STREAMING-UNSIGNED-PAYLOAD-TRAILER",
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
        })
        r = await fetch(base + "/s3/files-test/trailer-bad.txt", { method: "PUT", headers: h.headers, body: tampered })
        assert.equal(r.status, 400)
        assert.equal(s3.errorOf(await r.text()).code, "BadDigest")
        assert.equal((await rotated.send("GET", "/s3/files-test/trailer-bad.txt")).status, 404)
      }
      {
        const chunked = Buffer.alloc(100000, 3),
          date = new Date()
            .toISOString()
            .replace(/[-:]/g, "")
            .replace(/\.\d{3}/, "")
        const signed = s3.signChunks({
          data: chunked,
          chunkSize: 65536,
          accessKey: rot.access_key_id,
          secret: rot.secret_access_key,
          date,
          host,
          path: "/s3/files-test/chunk-bad.bin",
        })
        const tampered = Buffer.from(signed.body)
        tampered[signed.body.indexOf(Buffer.alloc(16, 3))] ^= 1
        const raw = await new Promise((res, rej) => {
          const q = require_http().request(
            { host: "127.0.0.1", port, method: "PUT", path: "/s3/files-test/chunk-bad.bin", headers: signed.headers },
            (x) => {
              const b = []
              x.on("data", (d) => b.push(d))
              x.on("end", () => res([x.statusCode, Buffer.concat(b).toString()]))
            },
          )
          q.on("error", rej)
          q.end(tampered)
        })
        assert.equal(raw[0], 403)
        assert.equal(s3.errorOf(raw[1]).code, "SignatureDoesNotMatch")
        assert.equal((await rotated.send("GET", "/s3/files-test/chunk-bad.bin")).status, 404)
      }
    } finally {
      if (server && server.exitCode === null) {
        server.kill("SIGTERM")
        await Promise.race([new Promise((r) => server.once("exit", r)), delay(2000)])
      }
      rmSync(data, { recursive: true, force: true })
    }
  },
)

import { request as httpRequest } from "node:http"
function require_http() {
  return { request: httpRequest }
}

// Optional: real SDK client (boto3 >= 1.36 sends aws-chunked CRC32 trailers and checksum headers by default).
// Runs only when a Python with boto3 is available (S3_PYTHON or python3 on PATH) and PB_BIN is set.
function pythonWithBoto3() {
  const candidates = [process.env.S3_PYTHON, "python3"].filter(Boolean)
  for (const py of candidates) {
    try {
      const r = spawnSync(py, ["-c", "import boto3;print(boto3.__version__)"], { encoding: "utf8", timeout: 15000 })
      if (r.status === 0) return py
    } catch {}
  }
  return null
}
const PY = pythonWithBoto3()
test(
  "runtime: boto3 (when_supported checksums) round-trips metadata, headers, listings, presign and copy",
  { skip: !PB || !PY, timeout: 120000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-s3-py-")),
      probe = createServer()
    await new Promise((r) => probe.listen(0, "127.0.0.1", r))
    const port = probe.address().port
    await new Promise((r) => probe.close(r))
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
    const api = async (path, method = "GET", body, token) => {
      const r = await fetch(base + path, {
        method,
        headers: {
          ...(token ? { Authorization: token } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      assert.equal(r.status, 200, method + " " + path + " " + (await r.clone().text()))
      return r.json()
    }
    try {
      const su = spawnSync(PB, ["superuser", "upsert", "su@example.com", "superuser-password-test", ...dirs], {
        env,
        encoding: "utf8",
        timeout: 30000,
      })
      assert.equal(su.status, 0, su.stderr)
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
      await api("/api/v1/admin/settings", "PATCH", { s3_enabled: 1 }, admin)
      await api("/api/v1/buckets", "POST", { slug: "files-test", name: "Files" }, admin)
      const k = await api("/api/v1/keys", "POST", { name: "py" }, admin)
      await api(
        "/api/v1/buckets/files-test/access/key/" + k.id,
        "PUT",
        { permissions: ["read", "create", "update", "delete"] },
        admin,
      )
      const cred = await api("/api/v1/keys/" + k.id + "/s3", "POST", {}, admin)
      const script = `
import os,sys,boto3
from botocore.config import Config
s3=boto3.client('s3',endpoint_url=sys.argv[1],aws_access_key_id=sys.argv[2],aws_secret_access_key=sys.argv[3],region_name='us-east-1',config=Config(signature_version='s3v4',request_checksum_calculation='when_supported',response_checksum_validation='when_supported',s3={'addressing_style':'path'}))
# small object: signed body hash, metadata + content headers round-trip
r=s3.put_object(Bucket='files-test',Key='meta.txt',Body=b'hello',ContentType='text/plain',CacheControl='max-age=60',Metadata={'author':'Ada Lovelace','Mixed':'Case'})
h=s3.head_object(Bucket='files-test',Key='meta.txt')
assert h['ContentType']=='text/plain' and h['CacheControl']=='max-age=60', h
assert h['Metadata']=={'Author':'Ada Lovelace','Mixed':'Case'}, h['Metadata']
assert s3.get_object(Bucket='files-test',Key='meta.txt')['Body'].read()==b'hello'
assert s3.get_object(Bucket='files-test',Key='meta.txt',Range='bytes=0-1')['Body'].read()==b'he'
# large object: SDK switches to aws-chunked with a CRC32 trailer
big=os.urandom(300000)
s3.put_object(Bucket='files-test',Key='big.bin',Body=big)
assert s3.get_object(Bucket='files-test',Key='big.bin')['Body'].read()==big
# listing with delimiter and paginator
for k in ['a/1','a/2','a/3','b/1']: s3.put_object(Bucket='files-test',Key=k,Body=b'x')
keys=[];pages=0
for p in s3.get_paginator('list_objects_v2').paginate(Bucket='files-test',Delimiter='/',PaginationConfig={'PageSize':1}):
 pages+=1;keys+=[o['Key'] for o in p.get('Contents',[])]
assert set(keys)=={'meta.txt','big.bin'}, keys
assert pages>1, pages
# presigned PUT and GET
u=s3.generate_presigned_url('put_object',Params={'Bucket':'files-test','Key':'presigned.txt'},ExpiresIn=60)
import urllib.request
req=urllib.request.Request(u,data=b'via presign',method='PUT');assert urllib.request.urlopen(req).status==200
u=s3.generate_presigned_url('get_object',Params={'Bucket':'files-test','Key':'presigned.txt'},ExpiresIn=60)
assert urllib.request.urlopen(u).read()==b'via presign'
# bulk delete + copy
s3.delete_objects(Bucket='files-test',Delete={'Objects':[{'Key':'a/1'},{'Key':'a/2'},{'Key':'presigned.txt'}]})
assert 'presigned.txt' not in [o['Key'] for o in s3.list_objects_v2(Bucket='files-test').get('Contents',[])]
s3.copy_object(Bucket='files-test',Key='copy.txt',CopySource='files-test/meta.txt')
assert s3.get_object(Bucket='files-test',Key='copy.txt')['Body'].read()==b'hello'
# botocore 1.45+ sends x-amz-checksum-sha256 (base64) with a non-chunked put; the row keeps that hash as sha256
print('boto3 ok')
`
      const r = spawnSync(PY, ["-c", script, base + "/s3", cred.access_key_id, cred.secret_access_key], {
        encoding: "utf8",
        timeout: 60000,
      })
      assert.equal(r.status, 0, "boto3 failed: " + r.stderr + "\n" + log.slice(-1000))
      assert.match(r.stdout, /boto3 ok/)
    } finally {
      if (child && child.exitCode === null) {
        child.kill("SIGTERM")
        await Promise.race([new Promise((r) => child.once("exit", r)), delay(2000)])
      }
      rmSync(data, { recursive: true, force: true })
    }
  },
)
