// Runtime verification of bounded-memory REST/S3 uploads and the unified bucket file/object limit.
//   PB_BIN=/path/to/pocketbase RELEASE_DIR=$PWD/release node --test tests/app.stasharoo-limits-runtime.test.mjs
// Use a disk-backed TMPDIR for multipart temp files and data. The default exercises 256 MiB.
// STASHAROO_TEST_CAP=<bytes> runs the same paths with a smaller effective cap.
// Prints the PocketBase VmHWM (peak RSS) and the cgroup memory.peak alongside each phase.
import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createServer } from "node:net"
import http from "node:http"
import { createHash } from "node:crypto"
import * as s3 from "./app.stasharoo-s3.client.mjs"

const PB = process.env.PB_BIN,
  release = resolve(process.env.RELEASE_DIR || "release")
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
const MAX = 268435456,
  MIB = 1048576,
  CAP = Number(process.env.STASHAROO_TEST_CAP || MAX)

function cgroupFacts(pid) {
  const out = {}
  try {
    const line = readFileSync("/proc/" + pid + "/cgroup", "utf8")
      .trim()
      .split("\n")
      .find((x) => x.includes("0::"))
    if (line) {
      const dir = "/sys/fs/cgroup" + line.split("0::")[1]
      out.group = dir
      for (const name of ["memory.max", "memory.current", "memory.peak", "memory.events"]) {
        try {
          out[name] = readFileSync(join(dir, name), "utf8").trim()
        } catch {}
      }
    }
    const status = readFileSync("/proc/" + pid + "/status", "utf8")
    out.vmRSS = Number((status.match(/VmRSS:\s+(\d+)/) || [])[1] || 0) * 1024
    out.vmHWM = Number((status.match(/VmHWM:\s+(\d+)/) || [])[1] || 0) * 1024
  } catch {}
  return out
}

// Streams `total` deterministic bytes to a callback in 1 MiB pieces without holding more than one piece.
async function streamBytes(total, onChunk) {
  const block = Buffer.alloc(MIB)
  for (let i = 0; i < MIB; i++) block[i] = (i * 31 + 7) & 255
  let left = total
  while (left > 0) {
    const n = Math.min(MIB, left)
    const piece = block.subarray(0, n)
    await onChunk(piece)
    left -= n
  }
}

test(
  "unified bucket file/object limit and bounded-memory streaming over stock PocketBase",
  { skip: !PB, timeout: 120000 },
  async () => {
    const data = mkdtempSync(join(tmpdir(), "stasharoo-limits-")),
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
      GOMEMLIMIT: process.env.GOMEMLIMIT || "512MiB",
    }
    const dirs = [
      "--dir=" + data,
      "--hooksDir=" + join(release, "pb_hooks"),
      "--migrationsDir=" + join(release, "pb_migrations"),
      "--publicDir=" + join(release, "pb_public"),
      "--encryptionEnv=PB_ENCRYPTION_KEY",
    ]
    let child,
      log = "",
      admin
    const v = "/api/v1"
    const api = async (path, method = "GET", body, token, expected = 200) => {
      const h = {
        ...(token ? { Authorization: token } : {}),
        ...(body !== undefined && !(body instanceof FormData) && !(body instanceof ReadableStream)
          ? { "Content-Type": "application/json" }
          : {}),
        ...(body instanceof ReadableStream ? { "Content-Type": "application/json" } : {}),
      }
      const r = await fetch(base + path, {
        method,
        headers: h,
        body:
          body instanceof FormData || body instanceof ReadableStream
            ? body
            : body === undefined
              ? undefined
              : JSON.stringify(body),
        ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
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
    // Respect backpressure so concurrent upload clients need only one block each.
    function multipart(method, path, token, total, fields, filename = "big.bin") {
      const boundary = "----stasharoo" + Math.floor(Math.random() * 1e9)
      const parts = []
      for (const [k, val] of Object.entries(fields || {}))
        parts.push(
          Buffer.from("--" + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + val + "\r\n"),
        )
      parts.push(
        Buffer.from(
          "--" +
            boundary +
            '\r\nContent-Disposition: form-data; name="file"; filename="' +
            filename +
            '"\r\nContent-Type: application/octet-stream\r\n\r\n',
        ),
      )
      const head = Buffer.concat(parts),
        tail = Buffer.from("\r\n--" + boundary + "--\r\n"),
        length = head.length + total + tail.length
      const u = new URL(base + path)
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: u.hostname,
            port: u.port,
            path: u.pathname,
            method,
            headers: {
              Authorization: token,
              "Content-Type": "multipart/form-data; boundary=" + boundary,
              "Content-Length": String(length),
            },
          },
          (res) => {
            const chunks = []
            res.on("data", (d) => chunks.push(d))
            res.on("end", () => {
              const buf = Buffer.concat(chunks)
              let body = buf
              try {
                body = JSON.parse(buf.toString("utf8"))
              } catch {}
              resolve({ status: res.statusCode, body, raw: buf })
            })
          },
        )
        req.on("error", reject)
        ;(async () => {
          const write = async (p) => {
            if (!req.write(p)) await new Promise((r) => req.once("drain", r))
          }
          await write(head)
          await streamBytes(total, write)
          req.end(tail)
        })().catch(reject)
      })
    }
    const restUpload = (method, path, token, total, name = "big.bin") =>
      multipart(method, path, token, total, path.endsWith("/files") ? { path: name } : {}, name)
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
      admin = (
        await api("/api/collections/users/auth-with-password", "POST", {
          identity: "admin@example.com",
          password: "admin-password-test",
        })
      ).token
      // One ceiling: the removed per-API settings are neither exposed nor accepted.
      const settings = await api(v + "/admin/settings", undefined, undefined, admin)
      assert.equal(settings.max_file_bytes, MAX)
      assert.equal(settings.max_upload_bytes, undefined, "no per-API cap is exposed")
      await api(v + "/admin/settings", "PATCH", { max_file_bytes: 0 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { max_file_bytes: 1073741825 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { max_upload_bytes: 200 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { s3_max_object_bytes: 180 }, admin, 422)
      await api(v + "/admin/settings", "PATCH", { s3_enabled: 1 }, admin)
      await api(v + "/buckets", "POST", { slug: "limits", name: "Limits" }, admin)
      {
        const k = await api(v + "/keys", "POST", { name: "rw" }, admin)
        await api(
          v + "/buckets/limits/access/key/" + k.id,
          "PUT",
          { permissions: ["read", "create", "update", "delete"] },
          admin,
        )
        const cred = await api(v + "/keys/" + k.id + "/s3", "POST", {}, admin)
        const c = s3.client({
          endpoint: base + "/s3",
          host,
          accessKey: cred.access_key_id,
          secret: cred.secret_access_key,
        })
        let r = await c.send("PUT", "/s3/limits/a.bin", { body: Buffer.alloc(150, 1) })
        assert.equal(r.status, 200)
        // per-bucket file_config.max_size lowers both paths and is reported
        await api(v + "/buckets/limits", "PATCH", { file_config: { max_size: 150 } }, admin)
        const limited = await restUpload("POST", v + "/buckets/limits/files", admin, 151, "limited.bin")
        assert.equal(limited.status, 413)
        assert.match(limited.body.error, /150 bytes/)
        r = await c.send("PUT", "/s3/limits/a.bin", { body: Buffer.alloc(151, 1) })
        assert.equal(s3.errorOf(r.text).code, "EntityTooLarge")
        assert.match(s3.errorOf(r.text).message, /150 bytes/)
        await api(v + "/buckets/limits", "PATCH", { file_config: {} }, admin)
        assert.equal((await api(v + "/admin/settings", undefined, undefined, admin)).max_file_bytes, MAX)

        // --- REST at the limit streams and stores; over the limit is refused with the effective limit.
        const t0 = Date.now()
        if (CAP !== MAX) await api(v + "/admin/settings", "PATCH", { max_file_bytes: CAP }, admin)
        const at = await restUpload("POST", v + "/buckets/limits/files", admin, CAP)
        assert.equal(at.status, 200, JSON.stringify(at.body))
        assert.equal(at.body.byte_size, CAP)
        assert.match(at.body.sha256, /^[0-9a-f]{64}$/)
        console.log("REST ms", Date.now() - t0)
        const atSha = at.body.sha256,
          factsAt = cgroupFacts(child.pid)
        const over = await restUpload("POST", v + "/buckets/limits/files", admin, CAP + 1, "over.bin")
        assert.equal(over.status, 413, JSON.stringify(over.body))
        assert.ok(over.body.error.includes(CAP + " bytes"), over.body.error)
        const restFacts = cgroupFacts(child.pid)
        // Compare stored bytes and metadata against the generated input.
        const expected = createHash("sha256"),
          actual = createHash("sha256")
        await streamBytes(CAP, (b) => expected.update(b))
        assert.equal(expected.digest("hex"), atSha)
        const got = await fetch(base + v + "/buckets/limits/files/" + at.body.id + "/content", {
          headers: { Authorization: admin },
        })
        assert.equal(got.status, 200)
        for await (const b of got.body) actual.update(b)
        assert.equal(actual.digest("hex"), atSha)
        const replacePath = v + "/buckets/limits/files/" + at.body.id + "/content"
        const rejected = await restUpload("PUT", replacePath, admin, CAP + 1)
        assert.equal(rejected.status, 413)
        assert.ok(rejected.body.error.includes(CAP + " bytes"))
        const repStart = Date.now()
        const rep = await restUpload("PUT", replacePath, admin, CAP)
        assert.equal(rep.status, 200, JSON.stringify(rep.body))
        assert.equal(rep.body.byte_size, CAP)
        assert.equal(rep.body.sha256, atSha)
        console.log("REST replace ms", Date.now() - repStart)
        const each = CAP === MAX ? CAP : Math.floor(CAP / 4)
        const concStart = Date.now()
        const conc = await Promise.all(
          [1, 2, 3, 4].map((i) => restUpload("POST", v + "/buckets/limits/files", admin, each, "c" + i + ".bin")),
        )
        for (const r of conc) {
          assert.equal(r.status, 200, JSON.stringify(r.body))
          assert.equal(r.body.byte_size, each)
        }
        console.log(
          "CONCURRENT",
          JSON.stringify({ uploads: conc.length, bytesEach: each, elapsedMs: Date.now() - concStart }),
        )
        const final = cgroupFacts(child.pid)
        console.log(
          "MEMORY",
          JSON.stringify({
            cgroupMemoryMax: final["memory.max"],
            pbVmHWM_atLimit: factsAt.vmHWM,
            pbVmHWM_afterOver: restFacts.vmHWM,
            pbVmHWM_final: final.vmHWM,
            pbVmRSS_final: final.vmRSS,
            cgroupMemoryPeak: final["memory.peak"],
            cap: CAP,
            elapsedMs: Date.now() - t0,
          }),
        )
        // The PocketBase process must stay far below the memory limit while handling several full-size files.
        assert.ok(
          final.vmHWM > 0 && final.vmHWM < 512 * MIB,
          "PocketBase VM high-water mark stays under 512 MiB: " + final.vmHWM,
        )

        // --- S3 at/over the unified limit
        const s3Start = Date.now()
        let q = await c.send("PUT", "/s3/limits/exact.bin", { body: Buffer.alloc(CAP, 2) })
        assert.equal(q.status, 200)
        console.log("S3 ms", Date.now() - s3Start)
        q = await c.send("PUT", "/s3/limits/over.bin", { body: Buffer.alloc(CAP + 1, 2) })
        assert.equal(q.status, 400)
        assert.equal(s3.errorOf(q.text).code, "EntityTooLarge")
        assert.ok(s3.errorOf(q.text).message.includes(CAP + " bytes"), s3.errorOf(q.text).message)
        const s3facts = cgroupFacts(child.pid)
        if (process.env.STASHAROO_REQUIRE_512M) {
          assert.equal(Number(s3facts["memory.max"]), 512 * MIB)
          assert.match(s3facts["memory.events"], /^oom_kill 0$/m)
        }
        console.log(
          "MEMORY after S3 at/over limit",
          JSON.stringify({ events: s3facts["memory.events"], pbVmHWM: s3facts.vmHWM, pbVmRSS: s3facts.vmRSS }),
        )
        // REST sees the S3 object and vice versa
        const list = await api(v + "/buckets/limits/files", undefined, undefined, admin)
        assert.ok(list.files.some((f) => f.path === "exact.bin" && f.byte_size === CAP))
      }
    } catch (err) {
      console.log("RUNTIME LOG TAIL\n" + log.slice(-3000))
      throw err
    } finally {
      if (child && child.exitCode === null) {
        child.kill("SIGTERM")
        await Promise.race([new Promise((r) => child.once("exit", r)), delay(2000)])
      }
      rmSync(data, { recursive: true, force: true })
    }
  },
)
