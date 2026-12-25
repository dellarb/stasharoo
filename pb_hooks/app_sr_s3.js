// S3-compatible API (path-style, /s3/{bucket}/{key} or root /{bucket}/{key}) over existing Stasharoo buckets.
// Objects are ordinary bucket rows, so the UI, REST API and S3 always agree; permissions, quota,
// file_config rules and audit events are the same ones the REST file routes use.
const a = require(__hooks + "/app_sr_auth.js"),
  sig = require(__hooks + "/app_sr_sigv4.js"),
  files = require(__hooks + "/app_sr_files.js"),
  meta = require(__hooks + "/app_sr_file_meta.js"),
  admin = require(__hooks + "/app_sr_admin.js"),
  hash = require(__hooks + "/app_sr_hash.js")
const err = sig.err,
  enc = sig.enc,
  NS = ' xmlns="http://s3.amazonaws.com/doc/2006-03-01/"'
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
const unesc = (s) =>
  String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
const tag = (n, v) => "<" + n + ">" + esc(v) + "</" + n + ">"
const iso = (s) =>
  String(s)
    .replace(" ", "T")
    .replace(/Z?$/, "Z")
    .replace(/(\.\d{3})\d*Z$/, "$1Z")
const succ = (s) => s.slice(0, -1) + String.fromCharCode(s.charCodeAt(s.length - 1) + 1)
const text = (b) => {
  try {
    return decodeURIComponent(Array.from(b, (x) => "%" + x.toString(16).padStart(2, "0")).join(""))
  } catch {
    err(400, "MalformedXML", "Body is not valid UTF-8")
  }
}
const q64 = (s) => s.replace(/^"|"$/g, "").replace(/&quot;/g, "")
const CHUNK = 262144,
  SUPPORTED = ["crc32", "crc32c", "sha1", "sha256"],
  UNSUPPORTED = ["crc64nvme", "sha512", "xxhash64", "xxhash3", "xxhash128"]
function xml(e, status, body) {
  e.response.header().set("Content-Type", "application/xml")
  return e.string(status, '<?xml version="1.0" encoding="UTF-8"?>' + body)
}
function failure(e, error, rid) {
  let status = (error && error.status) || 500,
    code = error && error.code,
    message = error && error.message
  if (!(error && error.s3)) {
    if (status === 403) code = "AccessDenied"
    else if (status === 404) code = "NoSuchKey"
    else if (status === 409) code = "OperationAborted"
    else if (status === 413) {
      status = 400
      code = "EntityTooLarge"
    } else if (status === 422) {
      status = 400
      code = "InvalidArgument"
    } else if (status >= 400 && status < 500) code = "InvalidRequest"
    else {
      console.warn("S3 internal error: " + message)
      status = 500
      code = "InternalError"
      message = "We encountered an internal error. Please try again."
    }
  }
  e.response.header().set("x-amz-request-id", rid)
  return xml(e, status, "<Error>" + tag("Code", code) + tag("Message", message) + tag("RequestId", rid) + "</Error>")
}
function authenticate(e, app) {
  let key = null
  const req = {
    method: e.request.method,
    path: e.request.url.path,
    rawQuery: e.request.url.rawQuery,
    host: e.request.host,
    header: (n) => e.request.header.get(n === "Authorization" ? "X-Stasharoo-S3-Auth" : n) || "",
  }
  const au = sig.verify(
    req,
    (id) => {
      const k = /^[a-z0-9]{15}$/.test(id) ? a.byId(app, "sr_keys", id) : null
      if (
        !k ||
        !k.getBool("enabled") ||
        !k.getString("s3_secret") ||
        (k.getString("expires") && Date.parse(k.getString("expires")) <= Date.now())
      )
        return null
      key = k
      return a.unseal(k.getString("s3_secret")) || null
    },
    Date.now(),
    $security.equal,
  )
  a.touch(app, key)
  au.principal = {
    kind: "key",
    id: key.id,
    admin: key.getBool("administrator"),
    manager: key.getString("manager"),
    global: a.json(key, "global_grants", {}),
    provision: a.json(key, "provision", []),
  }
  return au
}
function bucketOf(app, p, name) {
  const r = a.first(app, "sr_resources", "kind = 'buckets' && slug = {:s} && trashed_at = ''", { s: name })
  if (!r || !a.effective(app, p, r).length) err(404, "NoSuchBucket", "The specified bucket does not exist")
  return r
}
function keyPath(key) {
  try {
    return files.canonical(key)
  } catch (x) {
    err(400, "InvalidArgument", "Unsupported object key: " + x.message)
  }
}
function etagOf(row) {
  return (
    '"' +
    (row.getString("etag") || row.getString("sha256") || $security.md5(row.id + ":" + row.getInt("revision"))) +
    '"'
  )
}
function limit(app, r) {
  return admin.objectLimit(app, r, true)
}
function tooLarge(max) {
  err(400, "EntityTooLarge", "Your proposed upload exceeds the maximum allowed object size of " + max + " bytes")
}
function rootPathAllowed(path) {
  if (!path || path === "/") return false
  if (/^(\/api\/|\/_\/|\/public\/|\/share\/|\/docs(?:\/|$)|\/brand\/|\/assets\/)/.test(path)) return false
  return ["/SKILL.md", "/openapi.json", "/api/index.json", "/llms.txt", "/robots.txt"].indexOf(path) < 0
}
function headOf(chunk, head) {
  if (head.length < 16) {
    const take = Math.min(16 - head.length, chunk.length)
    for (let i = 0; i < take; i++) head.push(chunk[i])
  }
}
function staging(app) {
  const dir = app.dataDir() + "/s3tmp-" + $security.randomString(12)
  $os.mkdirAll(dir, 0o700)
  const fs = $filesystem.local(dir),
    w = fs.newWriter("data", {})
  let closed = false
  return {
    path: dir + "/data",
    dir,
    writer: w,
    write(chunk) {
      w.write(chunk)
    },
    close() {
      if (!closed) {
        closed = true
        w.close()
        fs.close()
      }
    },
    abort() {
      if (!closed) {
        try {
          w.close()
        } catch {}
        try {
          fs.close()
        } catch {}
        closed = true
      }
      try {
        $os.removeAll(dir)
      } catch {}
    },
    cleanup() {
      try {
        $os.removeAll(dir)
      } catch {}
    },
  }
}
function inputReader(body, total) {
  let buf = null,
    pos = 0,
    len = 0,
    eof = false,
    left = total
  function fill() {
    if (eof) return false
    for (;;) {
      let req = CHUNK
      if (left >= 0) {
        if (left <= 0) {
          eof = true
          return false
        }
        req = Math.min(CHUNK, left)
      }
      const out = new Uint8Array(req)
      out.fill(0xa5)
      let n = 0,
        ended = false
      try {
        n = body.read(out)
      } catch (error) {
        const msg = String(error || "")
        if (msg.indexOf("unexpected EOF") >= 0 || msg.indexOf("EOF") < 0)
          err(400, "IncompleteBody", "The request body ended early")
        if (left >= 0) {
          if (left > req) err(400, "IncompleteBody", "The request body ended early")
          n = left
        } else {
          n = req
          while (n > 0 && out[n - 1] === 0xa5) n--
        }
        ended = true
      }
      if (left >= 0) left -= n
      if (!n) {
        eof = true
        return false
      }
      buf = out
      pos = 0
      len = n
      if (ended) eof = true
      return true
    }
  }
  return {
    readSome(max) {
      if (pos >= len && !fill()) return null
      const n = Math.min(max, len - pos),
        out = buf.subarray(pos, pos + n)
      pos += n
      return out
    },
    readLine(max = 2048) {
      const parts = []
      let total = 0
      for (;;) {
        if (pos >= len && !fill()) {
          if (!total) return null
          err(400, "IncompleteBody", "Truncated chunked body")
        }
        let at = -1
        for (let i = pos; i < len; i++)
          if (buf[i] === 10) {
            at = i
            break
          }
        if (at >= 0) {
          const seg = buf.subarray(pos, at)
          total += seg.length
          if (total > max) err(400, "InvalidRequest", "Chunk header too long")
          parts.push(seg)
          pos = at + 1
          let all = new Uint8Array(total),
            off = 0
          for (const p of parts) {
            all.set(p, off)
            off += p.length
          }
          if (all.length && all[all.length - 1] === 13) all = all.subarray(0, all.length - 1)
          let line = ""
          for (let i = 0; i < all.length; i++) line += String.fromCharCode(all[i])
          return line
        }
        const seg = buf.subarray(pos, len)
        total += seg.length
        if (total > max) err(400, "InvalidRequest", "Chunk header too long")
        parts.push(seg)
        pos = len
      }
    },
  }
}
function buildPlan(e, au, isTrailerMode) {
  const h = (n) => e.request.header.get(n) || "",
    payload = au.payload
  const plan = { mode: "raw", payloadHash: "", headerChecks: {}, trailerChecks: {}, trailerNames: [], sdkAlg: "" }
  if (/^[a-f0-9]{64}$/.test(payload)) {
    plan.payloadHash = payload
    plan.mode = "hex"
  } else if (payload === "UNSIGNED-PAYLOAD") plan.mode = "raw"
  else if (payload === "STREAMING-AWS4-HMAC-SHA256-PAYLOAD") plan.mode = "signed"
  else if (payload === "STREAMING-UNSIGNED-PAYLOAD-TRAILER") {
    plan.mode = "unsigned-trailer"
    isTrailerMode.value = true
  } else if (payload === "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER")
    err(400, "InvalidRequest", "Unsupported integrity mode: " + payload)
  else err(400, "InvalidRequest", "Unsupported x-amz-content-sha256 value")
  const ce = h("content-encoding").toLowerCase(),
    awsChunked = ce
      .split(",")
      .map((x) => x.trim())
      .includes("aws-chunked")
  plan.streaming = plan.mode === "signed" || plan.mode === "unsigned-trailer"
  // The body hash is only known from the bytes for streaming payloads. A hex payload hash (or an SDK SHA-256
  // checksum for a payload that is not aws-chunked) is stored on the file row as sha256 once verified.
  if (!plan.payloadHash && plan.mode === "raw") {
    const sdkAlg = h("x-amz-sdk-checksum-algorithm").trim().toLowerCase()
    const declared = h("x-amz-checksum-sha256").trim()
    if (sdkAlg === "sha256" && declared) plan.payloadHash = declared
  }
  if (!plan.streaming && awsChunked)
    err(400, "InvalidRequest", "Content-Encoding: aws-chunked requires a streaming payload mode")
  const sdk = h("x-amz-sdk-checksum-algorithm").trim().toLowerCase()
  if (sdk) {
    if (!SUPPORTED.includes(sdk)) err(400, "InvalidRequest", "Unsupported checksum algorithm: " + sdk)
    plan.sdkAlg = sdk
  }
  for (const alg of SUPPORTED) {
    const v = h("x-amz-checksum-" + alg).trim()
    if (v) plan.headerChecks[alg] = v
  }
  for (const alg of UNSUPPORTED)
    if (h("x-amz-checksum-" + alg).trim()) err(400, "InvalidRequest", "Unsupported checksum algorithm: " + alg)
  const declared = h("x-amz-trailer")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
  for (const name of declared) {
    if (!name.startsWith("x-amz-checksum-")) err(400, "InvalidRequest", "Unsupported trailer: " + name)
    const alg = name.slice("x-amz-checksum-".length)
    if (!SUPPORTED.includes(alg)) err(400, "InvalidRequest", "Unsupported checksum algorithm: " + alg)
    plan.trailerNames.push(name)
    plan.trailerChecks[alg] = true
  }
  if (plan.trailerNames.length && !isTrailerMode.value)
    err(400, "InvalidRequest", "x-amz-trailer requires a trailing-checksum payload mode")
  if (isTrailerMode.value && !plan.trailerNames.length)
    err(400, "InvalidRequest", "x-amz-trailer is required for trailing checksum payloads")
  if (sdk && !plan.headerChecks[sdk] && !plan.trailerChecks[sdk])
    err(400, "InvalidRequest", "Missing checksum for declared algorithm: " + sdk)
  const md5 = h("content-md5").trim()
  if (md5) {
    if (!/^[A-Za-z0-9+/]{22}==$/.test(md5)) err(400, "InvalidDigest", "The Content-MD5 you specified was invalid.")
    plan.contentMd5 = md5
  }
  return plan
}
function requiredAlgs(plan) {
  const algs = new Set()
  if (plan.payloadHash) algs.add("sha256")
  for (const a of Object.keys(plan.headerChecks)) algs.add(a)
  for (const a of Object.keys(plan.trailerChecks)) algs.add(a)
  if (plan.contentMd5) algs.add("md5")
  return [...algs]
}
function badDigest(what) {
  err(400, "BadDigest", "The " + what + " you specified did not match what we received.")
}
function verifyPlan(plan, getHex, getB64) {
  if (plan.payloadHash && getHex("sha256") !== plan.payloadHash)
    err(400, "XAmzContentSHA256Mismatch", "The provided x-amz-content-sha256 header does not match the computed value")
  for (const alg of Object.keys(plan.headerChecks))
    if (getB64(alg) !== plan.headerChecks[alg]) badDigest(alg.toUpperCase())
  if (plan.contentMd5 && getB64("md5") !== plan.contentMd5) badDigest("Content-MD5")
  for (const alg of Object.keys(plan.trailerChecks)) {
    const name = "x-amz-checksum-" + alg,
      val = plan.trailers ? plan.trailers[name] : undefined
    if (val === undefined) err(400, "InvalidRequest", "Missing declared trailer: " + name)
    if (getB64(alg) !== val) badDigest(alg.toUpperCase())
  }
  let checksumAlg = plan.sdkAlg || Object.keys(plan.headerChecks)[0] || Object.keys(plan.trailerChecks)[0] || ""
  if (checksumAlg && !SUPPORTED.includes(checksumAlg)) checksumAlg = ""
  return { checksumAlg, checksumValue: checksumAlg ? getB64(checksumAlg) : "" }
}
function hexBytes(hex) {
  const b = new Uint8Array(hex.length / 2)
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return b
}
function jsFileHex(path, alg) {
  const h = hash.create(alg)
  if (!h) err(500, "InternalError", "Checksum algorithm is not available")
  const f = $filesystem.fileFromPath(path),
    rd = f.reader.open()
  try {
    for (;;) {
      const b = toBytes(rd, CHUNK)
      if (!b.length) break
      h.update(b)
    }
  } finally {
    rd.close()
  }
  return h.hex()
}
function verifyStaged(plan, path) {
  const cache = {},
    hexOf = (alg) => {
      if (!(alg in cache)) {
        let h = hash.nativeHex(alg, path)
        if (!h) h = jsFileHex(path, alg)
        cache[alg] = h
      }
      return cache[alg]
    }
  return verifyPlan(plan, hexOf, (alg) => hash.b64(hexBytes(hexOf(alg))))
}
function probeNativeSha(dir) {
  try {
    if (typeof $os === "undefined" || !$os || !$os.cmd) return false
    const p = dir + "/probe.bin"
    $os.writeFile(p, "abc", 0o600)
    const h = hash.nativeHex("sha256", p)
    $os.remove(p)
    return h === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  } catch {
    return false
  }
}
function streamPayload(e, au, limitBytes, write, deferFile, opts) {
  const trailerMode = { value: false },
    plan = buildPlan(e, au, trailerMode)
  const algList = requiredAlgs(plan),
    hashers = {}
  if (!deferFile) for (const alg of algList) hashers[alg] = hash.create(alg)
  const head = []
  let total = 0
  const emit = (part) => {
    total += part.length
    if (total > limitBytes) tooLarge(limitBytes)
    if (!deferFile) for (const alg of algList) hashers[alg].update(part)
    headOf(part, head)
    write(part)
  }
  if (plan.streaming) {
    const n = Number(e.request.header.get("x-amz-decoded-content-length"))
    if (!Number.isInteger(n) || n < 0) err(411, "MissingContentLength", "x-amz-decoded-content-length is required")
    if (n > limitBytes) tooLarge(limitBytes)
    const decoded = n
    const clHeader = e.request.header.get("content-length")
    let encoded = -1
    if (clHeader !== null && clHeader !== "") {
      encoded = Number(clHeader)
      if (!Number.isInteger(encoded) || encoded < 0) err(400, "InvalidRequest", "Invalid Content-Length")
    }
    const input = inputReader(e.request.body, encoded)
    const chunkKey = au.signingKey
    let prev = au.signature || "",
      chunkFs = null,
      chunkWriter = null
    const empty = hash.emptySha256()
    const nativeChunk = plan.mode === "signed" && deferFile && opts && opts.nativeSha
    if (nativeChunk) chunkFs = $filesystem.local(opts.dir)
    try {
      for (;;) {
        const line = input.readLine()
        if (line === null) err(400, "IncompleteBody", "Truncated chunked body")
        let sizeHex,
          lineSig = null
        if (plan.mode === "signed") {
          const m = /^([0-9a-fA-F]+);chunk-signature=([0-9a-fA-F]{64})$/.exec(line)
          if (!m) err(400, "InvalidRequest", "Malformed signed chunk header")
          sizeHex = m[1]
          lineSig = m[2].toLowerCase()
        } else {
          if (!/^[0-9a-fA-F]+$/.test(line)) err(400, "InvalidRequest", "Malformed chunk header")
          sizeHex = line
        }
        if (sizeHex.length > 12) err(400, "InvalidRequest", "Malformed chunk size")
        const size = parseInt(sizeHex, 16)
        if (!Number.isSafeInteger(size) || size < 0) err(400, "InvalidRequest", "Malformed chunk size")
        if (size === 0) {
          if (plan.mode === "signed") {
            const sts =
              "AWS4-HMAC-SHA256-PAYLOAD\n" + au.amzDate + "\n" + au.scope + "\n" + prev + "\n" + empty + "\n" + empty
            const expected = sig.hex(sig.hmac(chunkKey, sig.utf8(sts)))
            if (!$security.equal(expected, lineSig)) err(403, "SignatureDoesNotMatch", "Chunk signature does not match")
            prev = expected
          }
          const trailers = {}
          let count = 0
          for (;;) {
            const l = input.readLine()
            if (l === null) err(400, "IncompleteBody", "Truncated chunked body")
            if (l === "") break
            if (++count > 32) err(400, "InvalidRequest", "Too many trailers")
            const i = l.indexOf(":")
            if (i < 1) err(400, "InvalidRequest", "Malformed trailer")
            const name = l.slice(0, i).trim().toLowerCase(),
              val = l.slice(i + 1).trim()
            if (Object.prototype.hasOwnProperty.call(trailers, name) && trailers[name] !== val)
              err(400, "InvalidRequest", "Duplicate trailer: " + name)
            trailers[name] = val
          }
          if (!trailerMode.value && Object.keys(trailers).length) err(400, "InvalidRequest", "Unexpected trailer")
          if (trailerMode.value) {
            for (const name of plan.trailerNames)
              if (!Object.prototype.hasOwnProperty.call(trailers, name))
                err(400, "InvalidRequest", "Missing declared trailer: " + name)
            for (const name of Object.keys(trailers))
              if (plan.trailerNames.indexOf(name) < 0) err(400, "InvalidRequest", "Unexpected trailer: " + name)
          }
          plan.trailers = trailers
          break
        }
        if (total + size > decoded) err(400, "IncompleteBody", "Decoded payload exceeds x-amz-decoded-content-length")
        if (total + size > limitBytes) tooLarge(limitBytes)
        let chunkHash = null,
          chunkBuf = null,
          chunkOff = 0
        if (plan.mode === "signed") {
          if (nativeChunk) {
            if (size <= 1048576) chunkBuf = new Uint8Array(size)
            else chunkWriter = chunkFs.newWriter("chunk.bin", {})
          } else chunkHash = hash.create("sha256")
        }
        let left = size
        while (left > 0) {
          const part = input.readSome(Math.min(CHUNK, left))
          if (!part || !part.length) err(400, "IncompleteBody", "Truncated chunk data")
          if (chunkHash) chunkHash.update(part)
          if (chunkBuf) {
            chunkBuf.set(part, chunkOff)
            chunkOff += part.length
          }
          if (chunkWriter) chunkWriter.write(part)
          emit(part)
          left -= part.length
        }
        const terminator = input.readLine()
        if (terminator !== "") err(400, "InvalidRequest", "Malformed chunk terminator")
        if (plan.mode === "signed") {
          let chunkHex
          if (chunkBuf) {
            $os.writeFile(opts.dir + "/chunk.bin", chunkBuf, 0o600)
            chunkHex = hash.nativeHex("sha256", opts.dir + "/chunk.bin") || jsFileHex(opts.dir + "/chunk.bin", "sha256")
          } else if (chunkWriter) {
            chunkWriter.close()
            chunkWriter = null
            chunkHex = hash.nativeHex("sha256", opts.dir + "/chunk.bin") || jsFileHex(opts.dir + "/chunk.bin", "sha256")
          } else chunkHex = chunkHash.hex()
          const sts =
            "AWS4-HMAC-SHA256-PAYLOAD\n" + au.amzDate + "\n" + au.scope + "\n" + prev + "\n" + empty + "\n" + chunkHex
          const expected = sig.hex(sig.hmac(chunkKey, sig.utf8(sts)))
          if (!$security.equal(expected, lineSig)) err(403, "SignatureDoesNotMatch", "Chunk signature does not match")
          prev = expected
        }
      }
    } finally {
      if (chunkWriter)
        try {
          chunkWriter.close()
        } catch {}
      if (chunkFs)
        try {
          chunkFs.close()
        } catch {}
    }
    if (total !== decoded) err(400, "IncompleteBody", "Decoded payload does not match x-amz-decoded-content-length")
    const extra = input.readSome(1)
    if (extra && extra.length) err(400, "InvalidRequest", "Unexpected data after aws-chunked body")
  } else {
    const cl = e.request.header.get("content-length")
    if (cl === null || cl === "")
      err(411, "MissingContentLength", "Content-Length is required for non-streaming uploads")
    const declared = Number(cl)
    if (!Number.isInteger(declared) || declared < 0) err(400, "InvalidRequest", "Invalid Content-Length")
    if (declared > limitBytes) tooLarge(limitBytes)
    // Go streams the raw request through cat into the staging writer. Signed
    // aws-chunked framing still goes through the verifier above.
    if (deferFile && declared && opts.writer && typeof $os.cmd === "function") {
      const copy = $os.cmd("cat")
      if (!copy.err) {
        // The raw PUT is consumed once. Skip PocketBase's replay spool.
        const body = e.request.body
        copy.stdin = typeof body.reread === "function" && body.readCloser ? body.readCloser : body
        copy.stdout = opts.writer
        try {
          copy.run()
        } catch {
          err(400, "IncompleteBody", "Unable to read request body")
        }
        return { size: declared, head, plan, native: true }
      }
    }
    const input = inputReader(e.request.body, declared)
    for (;;) {
      const part = input.readSome(CHUNK)
      if (!part) break
      emit(part)
    }
    if (total !== declared) err(400, "IncompleteBody", "The request body is shorter than Content-Length")
  }
  if (deferFile) return { size: total, head, plan }
  const checked = verifyPlan(
    plan,
    (alg) => hashers[alg].hex(),
    (alg) => hashers[alg].b64(),
  )
  return { size: total, head, checksumAlg: checked.checksumAlg, checksumValue: checked.checksumValue }
}
function dropStaged(staged) {
  if (staged && staged.dir)
    try {
      $os.removeAll(staged.dir)
    } catch {}
}
function stageUpload(e, au, max) {
  const st = staging(e.app)
  let ok = false
  try {
    const info = streamPayload(e, au, max, (chunk) => st.write(chunk), true, {
      writer: st.writer,
      dir: st.dir,
      nativeSha: probeNativeSha(st.dir),
    })
    st.close()
    ok = true
    if (info.native) {
      const file = $filesystem.fileFromPath(st.path)
      if (file.size !== info.size) err(400, "IncompleteBody", "Size differs from Content-Length")
      const rd = file.reader.open()
      try {
        info.head = toBytes(rd, 16)
      } finally {
        rd.close()
      }
    }
    const checked = verifyStaged(info.plan, st.path)
    return {
      path: st.path,
      dir: st.dir,
      size: info.size,
      head: info.head,
      sha256: /^[a-f0-9]{64}$/.test(info.plan.payloadHash) ? info.plan.payloadHash : "",
      checksumAlg: checked.checksumAlg,
      checksumValue: checked.checksumValue,
      cleanup() {
        dropStaged(this)
      },
    }
  } catch (error) {
    if (ok) dropStaged(st)
    else st.abort()
    throw error
  }
}
function stageStored(app, row, start, size) {
  const st = staging(app),
    head = []
  let ok = false
  try {
    const fs = app.newFilesystem()
    try {
      const rd = fs.getReader(row.baseFilesPath() + "/" + row.getString("blob"))
      try {
        if (start > 0) rd.seek(start, 0)
        let left = size
        while (left > 0) {
          const b = toBytes(rd, Math.min(CHUNK, left))
          if (!b.length || b.length > left) err(409, "InvalidRequest", "Stored file size mismatch")
          const chunk = b instanceof Uint8Array ? b : new Uint8Array(b)
          headOf(chunk, head)
          st.write(chunk)
          left -= chunk.length
        }
      } finally {
        rd.close()
      }
    } finally {
      fs.close()
    }
    st.close()
    ok = true
    return {
      path: st.path,
      dir: st.dir,
      size,
      head,
      cleanup() {
        dropStaged(this)
      },
    }
  } catch (error) {
    if (!ok) st.abort()
    throw error
  }
}
function readSmall(e, au, max) {
  const chunks = []
  let size = 0
  streamPayload(
    e,
    au,
    max,
    (chunk) => {
      chunks.push(new Uint8Array(chunk))
      size += chunk.length
    },
    false,
  )
  const out = new Uint8Array(size)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}
function hashStored(app, row, alg, max) {
  const h = hash.create(alg),
    fs = app.newFilesystem()
  try {
    const rd = fs.getReader(row.baseFilesPath() + "/" + row.getString("blob"))
    try {
      let left = row.getInt("size")
      while (left > 0) {
        const b = toBytes(rd, Math.min(CHUNK, left))
        if (!b.length) err(409, "InvalidRequest", "Stored file size mismatch")
        h.update(b)
        left -= b.length
      }
    } finally {
      rd.close()
    }
  } finally {
    fs.close()
  }
  return h.b64()
}
function headers(e, au) {
  const h = (n) => e.request.header.get(n) || "",
    m = { user: {} }
  for (const [k, n] of [
    ["ct", "Content-Type"],
    ["cc", "Cache-Control"],
    ["cd", "Content-Disposition"],
    ["ce", "Content-Encoding"],
    ["cl", "Content-Language"],
    ["ex", "Expires"],
  ]) {
    if (!h(n)) continue
    if (h(n).length > 512) err(400, "InvalidArgument", "Header too long: " + n)
    if (k === "ce") {
      const value = h(n)
        .split(",")
        .map((x) => x.trim())
        .filter((x) => x && x.toLowerCase() !== "aws-chunked")
        .join(",")
      if (value) m[k] = value
    } else m[k] = h(n)
  }
  let size = 0
  for (const l of au.signed) {
    if (l.startsWith("x-amz-meta-")) {
      const v = e.request.header.get(l)
      size += l.length + (v ? v.length : 0)
      if (size > 4096) err(400, "MetadataTooLarge", "Metadata exceeds 4 KiB")
      m.user[l.slice(11)] = v || ""
    }
  }
  return m
}
function ensureParents(app, p, r, c, path) {
  const parts = path.split("/")
  parts.pop()
  let prefix = ""
  for (const part of parts) {
    prefix = prefix ? prefix + "/" + part : part
    const row = a.first(app, c.id, "path = {:p}", { p: prefix })
    if (row && !row.getBool("folder")) err(409, "InvalidRequest", "A parent of this key is an object")
    if (!row) {
      a.requirePerm(app, p, r, "create")
      const f = a.save(app, c.id, {
        path: prefix,
        folder: true,
        revision: 1,
        created_by: p.kind + ":" + p.id,
        updated_by: p.kind + ":" + p.id,
      })
      a.event(app, p, r, "folder_created", f.id, { after: files.info(f), via: "s3" })
    }
  }
}
// Create or replace one object (or, for a trailing-slash key, a folder). Runs inside a transaction.
function store(app, p, r, path, staged, hdr, etag, folder = false) {
  const c = a.backing(app, r),
    actor = p.kind + ":" + p.id,
    old = a.first(app, c.id, "path = {:p}", { p: path })
  if (old && old.getBool("folder") !== folder)
    err(409, "InvalidRequest", "A " + (old.getBool("folder") ? "folder" : "file") + " already exists at this key")
  if (folder && old) return old
  a.requirePerm(app, p, r, old ? "update" : "create")
  ensureParents(app, p, r, c, path)
  if (folder) {
    const f = a.save(app, c.id, { path, folder: true, revision: 1, created_by: actor, updated_by: actor })
    a.event(app, p, r, "folder_created", f.id, { after: files.info(f), via: "s3" })
    return f
  }
  const name = path.split("/").pop(),
    cfg = meta.config(r),
    size = staged.size,
    type = meta.mime(staged.head || [])
  if (size > limit(app, r)) tooLarge(limit(app, r))
  if (cfg.mime_types && cfg.mime_types.length && !cfg.mime_types.includes(type))
    err(400, "InvalidArgument", "File MIME not allowed")
  if (cfg.extensions && cfg.extensions.length && !cfg.extensions.some((x) => name.toLowerCase().endsWith("." + x)))
    err(400, "InvalidArgument", "File extension not allowed")
  admin.enforceGrowth(app, size)
  const blob = $filesystem.fileFromPath(staged.path)
  const values = {
    path,
    folder: false,
    description: old ? old.getString("description") : "",
    blob,
    original_name: name.slice(0, 255),
    byte_size: size,
    mime_type: type,
    // S3 uploads keep the verified body hash on the row, as REST uploads do; without one the row has no
    // sha256 and downloads/S3 fall back to the opaque ETag (etagOf).
    sha256: staged.sha256 || "",
    etag,
    s3_meta: hdr,
    revision: old ? old.getInt("revision") + 1 : 1,
    updated_by: actor,
  }
  if (!old) values.created_by = actor
  const before = old ? files.info(old) : null
  if (old) files.clearShare(app, r, old.id)
  const row = a.save(app, c.id, values, old || undefined)
  a.event(
    app,
    p,
    r,
    old ? "file_replaced" : "file_created",
    row.id,
    Object.assign(before ? { before } : {}, { after: files.info(row), via: "s3" }),
  )
  return row
}
function remove(app, p, r, path, folder = false) {
  const c = a.backing(app, r),
    row = a.first(app, c.id, "path = {:p}", { p: path })
  if (!row || row.getBool("folder") !== folder) return false
  a.requirePerm(app, p, r, "delete")
  if (
    row.getBool("folder") &&
    a.list(app, c.id, "path ~ {:q}", { q: path + "/" }, "", 50).some((x) => x.getString("path").startsWith(path + "/"))
  )
    return false
  files.clearShare(app, r, row.id)
  a.event(app, p, r, "file_deleted", row.id, { before: files.info(row), via: "s3" })
  app.delete(row)
  return true
}
function tx(e, fn) {
  let out
  e.app.runInTransaction((app) => {
    out = fn(app)
  })
  return out
}
function stream(e, app, row, presigned) {
  const m = a.json(row, "s3_meta", {}),
    h = e.response.header(),
    type = m.ct || row.getString("mime_type") || "application/octet-stream",
    safe = /^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(row.getString("mime_type"))
  h.set("Cache-Control", m.cc || "private, no-store")
  h.set("X-Content-Type-Options", "nosniff")
  h.set("Content-Security-Policy", "default-src 'none'; sandbox")
  h.set("ETag", etagOf(row))
  h.set("Content-Type", type)
  if (m.ce) h.set("Content-Encoding", m.ce)
  if (m.cl) h.set("Content-Language", m.cl)
  if (m.ex) h.set("Expires", m.ex)
  h.set(
    "Content-Disposition",
    m.cd ||
      (safe && !presigned ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(row.getString("original_name")),
  )
  for (const k of Object.keys(m.user || {})) h.set("x-amz-meta-" + k, m.user[k])
  if (!m.cd && !(safe && !presigned))
    e.request.url.rawQuery = (e.request.url.rawQuery ? e.request.url.rawQuery + "&" : "") + "download=1"
  const fs = app.newFilesystem()
  try {
    return fs.serve(
      e.response,
      e.request,
      row.baseFilesPath() + "/" + row.getString("blob"),
      row.getString("original_name"),
    )
  } finally {
    fs.close()
  }
}
function getObject(e, app, p, r, path, au, folder) {
  a.requirePerm(app, p, r, "read")
  const row = a.first(app, a.backing(app, r).id, "path = {:p}", { p: path })
  if (!row || row.getBool("folder") !== folder) err(404, "NoSuchKey", "The specified key does not exist.")
  if (folder) {
    const h = e.response.header()
    h.set("ETag", '"d41d8cd98f00b204e9800998ecf8427e"')
    h.set("Content-Type", "application/x-directory")
    return e.string(200, "")
  }
  return stream(e, app, row, au.presigned)
}
function listBuckets(e, app, p) {
  const out = a
    .list(app, "sr_resources", "kind = 'buckets' && trashed_at = ''", {}, "slug", 1000)
    .filter((r) => a.effective(app, p, r).length)
  return xml(
    e,
    200,
    "<ListAllMyBucketsResult" +
      NS +
      "><Owner>" +
      tag("ID", p.manager || p.id) +
      tag("DisplayName", p.manager || p.id) +
      "</Owner><Buckets>" +
      out
        .map(
          (r) =>
            "<Bucket>" +
            tag("Name", r.getString("slug")) +
            tag("CreationDate", iso(r.getString("created"))) +
            "</Bucket>",
        )
        .join("") +
      "</Buckets></ListAllMyBucketsResult>",
  )
}
function listObjects(e, app, p, r, q) {
  a.requirePerm(app, p, r, "read")
  const v2 = q["list-type"] === "2",
    prefix = q.prefix || "",
    delim = q.delimiter || "",
    max = q["max-keys"] === undefined ? 1000 : Number(q["max-keys"]),
    url = q["encoding-type"] === "url",
    k = (s) => (url ? enc(s).replace(/%2F/g, "/") : s)
  if (!Number.isInteger(max) || max < 0 || delim.length > 16 || prefix.length > 1024)
    err(400, "InvalidArgument", "Invalid list parameter")
  const c = a.backing(app, r),
    hi = prefix ? succ(prefix) : ""
  let lo = prefix,
    inc = true
  const token = v2 ? q["continuation-token"] : "",
    start = v2 ? q["start-after"] : q.marker
  if (token) {
    if (!/^[ie]/.test(token)) err(400, "InvalidArgument", "Invalid continuation token")
    lo = token.slice(1)
    inc = token[0] === "i"
  } else if (start && start >= prefix) {
    if (!v2 && delim && start.endsWith(delim)) {
      lo = succ(start)
      inc = true
    } else {
      lo = start
      inc = false
    }
  }
  const out = []
  let truncated = false,
    next = "",
    restart
  scan: for (;;) {
    const rows = max
      ? a.list(
          app,
          c.id,
          "folder = false && path " + (inc ? ">=" : ">") + " {:lo}" + (hi ? " && path < {:hi}" : ""),
          { lo, hi },
          "path",
          1000,
        )
      : []
    restart = false
    for (const row of rows) {
      const path = row.getString("path"),
        rest = path.slice(prefix.length),
        i = delim ? rest.indexOf(delim) : -1
      if (out.length === max) {
        truncated = true
        break scan
      }
      if (i >= 0) {
        const cp = prefix + rest.slice(0, i + delim.length)
        out.push({ cp })
        lo = succ(cp)
        inc = true
        next = "i" + lo
        restart = true
        break
      }
      out.push({ row })
      lo = path
      inc = false
      next = "e" + path
    }
    if (!restart && rows.length < 1000) break
  }
  const objects = out.filter((x) => x.row),
    prefixes = out.filter((x) => x.cp)
  let body =
    "<ListBucketResult" +
    NS +
    ">" +
    tag("Name", r.getString("slug")) +
    tag("Prefix", k(prefix)) +
    (delim ? tag("Delimiter", k(delim)) : "") +
    tag("MaxKeys", max) +
    (url ? tag("EncodingType", "url") : "") +
    tag("IsTruncated", truncated)
  if (v2) {
    body +=
      tag("KeyCount", out.length) +
      (token ? tag("ContinuationToken", token) : "") +
      (start ? tag("StartAfter", k(start)) : "") +
      (truncated ? tag("NextContinuationToken", next) : "")
  } else {
    body +=
      tag("Marker", k(q.marker || "")) +
      (truncated && delim
        ? tag("NextMarker", k(next[0] === "i" ? out[out.length - 1].cp : out[out.length - 1].row.getString("path")))
        : "")
  }
  body += prefixes.map((x) => "<CommonPrefixes>" + tag("Prefix", k(x.cp)) + "</CommonPrefixes>").join("")
  body += objects
    .map(
      (x) =>
        "<Contents>" +
        tag("Key", k(x.row.getString("path"))) +
        tag("LastModified", iso(x.row.getString("updated"))) +
        tag("ETag", etagOf(x.row)) +
        tag("Size", x.row.getInt("byte_size")) +
        tag("StorageClass", "STANDARD") +
        "</Contents>",
    )
    .join("")
  return xml(e, 200, body + "</ListBucketResult>")
}
function deleteObjects(e, app, p, r, au) {
  const xmlText = text(readSmall(e, au, 1048576)),
    keys = [...xmlText.matchAll(/<Object>([\s\S]*?)<\/Object>/g)]
      .map((m) => /<Key>([\s\S]*?)<\/Key>/.exec(m[1]))
      .filter(Boolean)
      .map((m) => unesc(m[1]))
  if (!keys.length || keys.length > 1000) err(400, "MalformedXML", "Between 1 and 1000 keys are required")
  const quiet = /<Quiet>\s*true\s*<\/Quiet>/i.test(xmlText),
    done = [],
    errors = []
  tx(e, (t) => {
    for (const key of keys) {
      try {
        let path = null
        try {
          path = files.canonical(key.replace(/\/$/, ""))
        } catch {}
        if (path) remove(t, p, r, path, key.endsWith("/"))
        done.push(key)
      } catch (x) {
        if (x.status === 403) errors.push([key, "AccessDenied", "Access Denied"])
        else throw x
      }
    }
  })
  return xml(
    e,
    200,
    "<DeleteResult" +
      NS +
      ">" +
      (quiet ? "" : done.map((x) => "<Deleted>" + tag("Key", x) + "</Deleted>").join("")) +
      errors.map((x) => "<Error>" + tag("Key", x[0]) + tag("Code", x[1]) + tag("Message", x[2]) + "</Error>").join("") +
      "</DeleteResult>",
  )
}
function copySource(e, app, p) {
  let src = e.request.header.get("x-amz-copy-source").split("?")[0]
  try {
    src = decodeURIComponent(src)
  } catch {
    err(400, "InvalidArgument", "Invalid x-amz-copy-source")
  }
  src = src.replace(/^\//, "")
  const i = src.indexOf("/")
  if (i < 1) err(400, "InvalidArgument", "Invalid x-amz-copy-source")
  const sr = bucketOf(app, p, src.slice(0, i))
  a.requirePerm(app, p, sr, "read")
  const from = keyPath(src.slice(i + 1)),
    row = a.first(app, a.backing(app, sr).id, "path = {:p}", { p: from })
  if (!row || row.getBool("folder")) err(404, "NoSuchKey", "The specified key does not exist.")
  return { sr, from, row }
}
function parseRange(value, size) {
  if (!value) return [0, size - 1]
  const m = /^bytes=(\d+)-(\d*)$/.exec(value)
  if (!m) err(400, "InvalidArgument", "Invalid range")
  const start = Number(m[1]),
    end = m[2] === "" ? size - 1 : Number(m[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= size)
    err(400, "InvalidRange", "The requested range is not satisfiable")
  return [start, end]
}
function copyObject(e, app, p, r, path, hdr) {
  const { sr, from, row } = copySource(e, app, p)
  const replace = (e.request.header.get("x-amz-metadata-directive") || "COPY").toUpperCase() === "REPLACE"
  if (sr.id === r.id && from === path && !replace)
    err(
      400,
      "InvalidRequest",
      "This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata",
    )
  const total = row.getInt("byte_size"),
    [start, end] = parseRange(e.request.header.get("x-amz-copy-source-range"), total),
    size = end - start + 1
  if (size > limit(app, r)) tooLarge(limit(app, r))
  const staged = stageStored(app, row, start, size)
  // A whole-object copy keeps the source's sha256; a ranged copy has no hash for the new bytes.
  staged.sha256 = start === 0 && size === total ? row.getString("sha256") : ""
  try {
    const out = tx(e, (t) =>
      store(t, p, r, path, staged, replace ? hdr : a.json(row, "s3_meta", { user: {} }), a.secret()),
    )
    return xml(
      e,
      200,
      "<CopyObjectResult" +
        NS +
        ">" +
        tag("LastModified", iso(out.getString("updated"))) +
        tag("ETag", etagOf(out)) +
        "</CopyObjectResult>",
    )
  } finally {
    staged.cleanup()
  }
}
function upload(app, id, r, path) {
  const u = id ? a.byId(app, "sr_s3_uploads", id) : null
  if (!u || u.getString("resource") !== r.id || u.getString("path") !== path)
    err(404, "NoSuchUpload", "The specified multipart upload does not exist")
  return u
}
function dropUpload(app, u) {
  for (const part of a.list(app, "sr_s3_parts", "upload = {:u}", { u: u.id }, "", 10001)) app.delete(part)
  app.delete(u)
}
function partChecksumXml(row) {
  const alg = row.getString("checksum_algorithm"),
    val = row.getString("checksum")
  if (!alg || !val) return ""
  const name = { crc32: "ChecksumCRC32", crc32c: "ChecksumCRC32C", sha1: "ChecksumSHA1", sha256: "ChecksumSHA256" }[alg]
  return name ? tag(name, val) : ""
}
function multipartSha256(parts) {
  return parts.length && parts.every((x) => x.getString("checksum_algorithm") === "sha256" && /^[A-Za-z0-9+/]{43}=$/.test(x.getString("checksum")))
    ? parts.map((x) => x.getString("checksum")).join("")
    : ""
}
function listParts(e, app, p, r, path, q) {
  a.requirePerm(app, p, r, "read")
  const u = upload(app, q.uploadId, r, path)
  const max = q["max-parts"] === undefined ? 1000 : Number(q["max-parts"]),
    marker = q["part-number-marker"] === undefined ? 0 : Number(q["part-number-marker"])
  if (!Number.isInteger(max) || max < 0 || max > 1000 || !Number.isInteger(marker) || marker < 0)
    err(400, "InvalidArgument", "Invalid ListParts parameter")
  const rows = a.list(app, "sr_s3_parts", "upload = {:u} && number > {:m}", { u: u.id, m: marker }, "number", max + 1)
  const truncated = rows.length > max,
    parts = rows.slice(0, max),
    next = parts.length ? parts[parts.length - 1].getInt("number") : marker
  let body =
    "<ListPartsResult" + NS + ">" + tag("Bucket", r.getString("slug")) + tag("Key", path) + tag("UploadId", u.id)
  body +=
    "<Initiator>" +
    tag("ID", u.getString("actor")) +
    tag("DisplayName", u.getString("actor")) +
    "</Initiator><Owner>" +
    tag("ID", u.getString("actor")) +
    tag("DisplayName", u.getString("actor")) +
    "</Owner>"
  body +=
    tag("StorageClass", "STANDARD") +
    tag("PartNumberMarker", marker) +
    tag("NextPartNumberMarker", next) +
    tag("MaxParts", max) +
    tag("IsTruncated", truncated)
  for (const part of parts) {
    body +=
      "<Part>" +
      tag("PartNumber", part.getInt("number")) +
      tag("LastModified", iso(part.getString("updated") || part.getString("created"))) +
      tag("ETag", '"' + part.getString("etag") + '"') +
      tag("Size", part.getInt("size")) +
      partChecksumXml(part) +
      "</Part>"
  }
  return xml(e, 200, body + "</ListPartsResult>")
}
function listUploads(e, app, p, r, q) {
  a.requirePerm(app, p, r, "read")
  const max = q["max-uploads"] === undefined ? 1000 : Number(q["max-uploads"]),
    prefix = q.prefix || "",
    marker = q["key-marker"] || "",
    url = q["encoding-type"] === "url",
    k = (s) => (url ? enc(s).replace(/%2F/g, "/") : s)
  if (!Number.isInteger(max) || max < 0 || max > 1000 || prefix.length > 1024 || marker.length > 1024)
    err(400, "InvalidArgument", "Invalid ListMultipartUploads parameter")
  const rows = a
    .list(app, "sr_s3_uploads", "resource = {:r}", { r: r.id }, "path", 10001)
    .filter(
      (u) =>
        u.getString("path").startsWith(prefix) &&
        (!marker ||
          u.getString("path") > marker ||
          (u.getString("path") === marker && u.id > (q["upload-id-marker"] || ""))),
    )
  const truncated = rows.length > max,
    visible = rows.slice(0, max),
    last = visible[visible.length - 1]
  let body =
    "<ListMultipartUploadsResult" +
    NS +
    ">" +
    tag("Bucket", r.getString("slug")) +
    tag("KeyMarker", k(marker)) +
    (q["upload-id-marker"] ? tag("UploadIdMarker", q["upload-id-marker"]) : "") +
    (truncated ? tag("NextKeyMarker", k(last.getString("path"))) + tag("NextUploadIdMarker", last.id) : "") +
    tag("MaxUploads", max) +
    tag("IsTruncated", truncated) +
    (url ? tag("EncodingType", "url") : "")
  for (const u of visible) {
    const actor = u.getString("actor")
    body +=
      "<Upload>" +
      tag("Key", k(u.getString("path"))) +
      tag("UploadId", u.id) +
      "<Initiator>" +
      tag("ID", actor) +
      tag("DisplayName", actor) +
      "</Initiator><Owner>" +
      tag("ID", actor) +
      tag("DisplayName", actor) +
      "</Owner>" +
      tag("StorageClass", "STANDARD") +
      tag("Initiated", iso(u.getString("created"))) +
      "</Upload>"
  }
  return xml(e, 200, body + "</ListMultipartUploadsResult>")
}
function savePart(e, app, p, r, path, u, n, size, etag, staged, checksumAlg, checksumValue) {
  admin.enforceGrowth(app, size)
  const values = {
    upload: u.id,
    number: n,
    size: size,
    etag,
    checksum_algorithm: checksumAlg || "",
    checksum: checksumValue || "",
    blob: $filesystem.fileFromPath(staged.path),
  }
  tx(e, (t) =>
    a.save(
      t,
      "sr_s3_parts",
      values,
      a.first(t, "sr_s3_parts", "upload = {:u} && number = {:n}", { u: u.id, n }) || undefined,
    ),
  )
}
function multipart(e, app, p, r, path, q, au, method) {
  const id = q.uploadId
  if (method === "POST" && "uploads" in q) {
    const exists = a.first(app, a.backing(app, r).id, "path = {:p}", { p: path })
    a.requirePerm(app, p, r, exists ? "update" : "create")
    const hdr = headers(e, au),
      u = a.save(app, "sr_s3_uploads", { resource: r.id, path, actor: p.kind + ":" + p.id, meta: hdr })
    return xml(
      e,
      200,
      "<InitiateMultipartUploadResult" +
        NS +
        ">" +
        tag("Bucket", r.getString("slug")) +
        tag("Key", path) +
        tag("UploadId", u.id) +
        "</InitiateMultipartUploadResult>",
    )
  }
  if (method === "GET" && id) return listParts(e, app, p, r, path, q)
  const u = upload(app, id, r, path)
  if (method === "DELETE") {
    tx(e, (t) => dropUpload(t, upload(t, id, r, path)))
    return e.noContent(204)
  }
  if (method === "PUT") {
    const n = Number(q.partNumber)
    if (!Number.isInteger(n) || n < 1 || n > 10000)
      err(400, "InvalidArgument", "Part number must be between 1 and 10000")
    a.requirePerm(app, p, r, "create")
    const max = limit(app, r),
      have = a.list(app, "sr_s3_parts", "upload = {:u}", { u: u.id }, "", 10001),
      used = have.filter((x) => x.getInt("number") !== n).reduce((s, x) => s + x.getInt("size"), 0),
      remaining = max - used
    if (remaining <= 0) tooLarge(max)
    if (e.request.header.get("x-amz-copy-source")) {
      const { row } = copySource(e, app, p)
      const total = row.getInt("byte_size"),
        [start, end] = parseRange(e.request.header.get("x-amz-copy-source-range"), total),
        size = end - start + 1
      if (size > remaining) tooLarge(max)
      const staged = stageStored(app, row, start, size)
      try {
        const etag = a.secret()
        savePart(e, app, p, r, path, u, n, size, etag, staged)
        return xml(
          e,
          200,
          "<CopyPartResult" +
            NS +
            ">" +
            tag("LastModified", iso(new Date().toISOString())) +
            tag("ETag", '"' + etag + '"') +
            "</CopyPartResult>",
        )
      } finally {
        staged.cleanup()
      }
    }
    const staged = stageUpload(e, au, remaining)
    try {
      const etag = a.secret()
      savePart(e, app, p, r, path, u, n, staged.size, etag, staged, staged.checksumAlg, staged.checksumValue)
      e.response.header().set("ETag", '"' + etag + '"')
      return e.noContent(200)
    } finally {
      staged.cleanup()
    }
  }
  // Complete: validate parts, stream-assemble them into a staged file and store one row.
  const xmlText = text(readSmall(e, au, 1048576))
  const wanted = [...xmlText.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map((m) => {
    const block = m[1],
      num = Number((/<PartNumber>\s*(\d+)/.exec(block) || [])[1]),
      etag = q64(unesc((/<ETag>([\s\S]*?)<\/ETag>/.exec(block) || [])[1] || ""))
    const check = {}
    for (const [tagName, alg] of [
      ["ChecksumCRC32", "crc32"],
      ["ChecksumCRC32C", "crc32c"],
      ["ChecksumSHA1", "sha1"],
      ["ChecksumSHA256", "sha256"],
      ["ChecksumCRC64NVME", "crc64nvme"],
    ]) {
      const v = new RegExp("<" + tagName + ">([\\s\\S]*?)</" + tagName + ">").exec(block)
      if (v) check[alg] = unesc(v[1])
    }
    return { n: num, etag, checks: check }
  })
  if (!wanted.length || wanted.some((x, i) => !x.n || (i && x.n <= wanted[i - 1].n)))
    err(400, "InvalidPartOrder", "The list of parts was not in ascending order")
  for (const x of wanted) {
    for (const alg of Object.keys(x.checks))
      if (!SUPPORTED.includes(alg)) err(400, "InvalidRequest", "Unsupported checksum algorithm: " + alg)
  }
  const parts = wanted.map((x) => {
    const row = a.first(app, "sr_s3_parts", "upload = {:u} && number = {:n}", { u: u.id, n: x.n })
    if (!row || row.getString("etag") !== x.etag)
      err(400, "InvalidPart", "One or more of the specified parts could not be found or the ETag does not match")
    for (const alg of Object.keys(x.checks)) {
      const stored = row.getString("checksum_algorithm") === alg ? row.getString("checksum") : ""
      const expect = stored || hashStored(app, row, alg)
      if (expect !== x.checks[alg]) err(400, "InvalidPart", "Part checksum does not match")
    }
    return row
  })
  const total = parts.reduce((s, x) => s + x.getInt("size"), 0)
  if (total > limit(app, r)) tooLarge(limit(app, r))
  const st = staging(app),
    head = []
  let ok = false
  try {
    const fs = app.newFilesystem()
    try {
      let written = 0
      for (const part of parts) {
        const rd = fs.getReader(part.baseFilesPath() + "/" + part.getString("blob"))
        try {
          let left = part.getInt("size")
          while (left > 0) {
            const b = toBytes(rd, Math.min(CHUNK, left))
            if (!b.length || b.length > left) err(409, "InvalidRequest", "Stored part size mismatch")
            const chunk = b instanceof Uint8Array ? b : new Uint8Array(b)
            headOf(chunk, head)
            st.write(chunk)
            left -= chunk.length
            written += chunk.length
          }
        } finally {
          rd.close()
        }
      }
      if (written !== total) err(409, "InvalidRequest", "Stored part total mismatch")
    } finally {
      fs.close()
    }
    st.close()
    ok = true
    const staged = { path: st.path, dir: st.dir, size: total, head, sha256: multipartSha256(parts) }
    const row = tx(e, (t) => {
      const live = upload(t, id, r, path),
        out = store(t, p, r, path, staged, a.json(live, "meta", { user: {} }), a.secret() + "-" + parts.length)
      dropUpload(t, live)
      return out
    })
    return xml(
      e,
      200,
      "<CompleteMultipartUploadResult" +
        NS +
        ">" +
        tag("Location", e.request.url.path) +
        tag("Bucket", r.getString("slug")) +
        tag("Key", path) +
        tag("ETag", etagOf(row)) +
        "</CompleteMultipartUploadResult>",
    )
  } finally {
    if (!ok) st.abort()
    else st.cleanup()
  }
}
function handle(e, root) {
  const rid = $security.randomStringWithAlphabet(16, "0123456789ABCDEF"),
    method = e.request.method
  try {
    const app = e.app
    if (!admin.settings(app).s3_enabled) return e.string(404, "S3 API is not enabled")
    e.response.header().set("x-amz-request-id", rid)
    const au = authenticate(e, app),
      p = au.principal,
      q = sig.parseQuery(e.request.url.rawQuery)
    let name, raw
    if (root) {
      const path = e.request.url.path.replace(/^\/+/, ""),
        i = path.indexOf("/")
      name = i < 0 ? path : path.slice(0, i)
      raw = i < 0 ? "" : path.slice(i + 1)
    } else {
      name = e.request.pathValue("bucket")
      raw = e.request.pathValue("key")
    }
    // A body-less request must declare the empty-body hash; a hex hash for bytes the method cannot carry is refused.
    if (
      method !== "PUT" &&
      method !== "POST" &&
      /^[a-f0-9]{64}$/.test(au.payload) &&
      au.payload !== "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    )
      err(
        400,
        "XAmzContentSHA256Mismatch",
        "The provided x-amz-content-sha256 header does not match the computed value",
      )
    if (!name) return listBuckets(e, app, p)
    if (
      !raw &&
      method === "PUT" &&
      !a.first(app, "sr_resources", "kind = 'buckets' && slug = {:s} && trashed_at = ''", { s: name })
    )
      err(403, "AccessDenied", "Buckets are created in Stasharoo, not through the S3 API")
    const r = bucketOf(app, p, name)
    if (!raw) {
      if (method === "PUT")
        err(
          409,
          "BucketAlreadyOwnedByYou",
          "Your previous request to create the named bucket succeeded and you already own it.",
        )
      if (method === "HEAD") {
        a.requirePerm(app, p, r, "read")
        e.response.header().set("x-amz-bucket-region", au.region)
        return e.noContent(200)
      }
      if (method === "GET") {
        if ("location" in q) return xml(e, 200, "<LocationConstraint" + NS + "></LocationConstraint>")
        if ("versioning" in q) return xml(e, 200, "<VersioningConfiguration" + NS + "/>")
        if ("uploads" in q) return listUploads(e, app, p, r, q)
        if (
          Object.keys(q).some((x) =>
            [
              "acl",
              "policy",
              "tagging",
              "cors",
              "lifecycle",
              "versions",
              "website",
              "encryption",
              "object-lock",
              "accelerate",
              "logging",
              "notification",
              "replication",
            ].includes(x),
          )
        )
          err(501, "NotImplemented", "This S3 subresource is not supported")
        return listObjects(e, app, p, r, q)
      }
      if (method === "POST" && "delete" in q) return deleteObjects(e, app, p, r, au)
      err(403, "AccessDenied", "Buckets are created, changed and deleted in Stasharoo, not through the S3 API")
    }
    if (
      Object.keys(q).some((x) =>
        [
          "acl",
          "tagging",
          "versionId",
          "retention",
          "legal-hold",
          "restore",
          "select",
          "torrent",
          "attributes",
        ].includes(x),
      )
    )
      err(501, "NotImplemented", "This S3 subresource is not supported")
    const folder = raw.endsWith("/"),
      path = keyPath(folder ? raw.slice(0, -1) : raw)
    if (method === "GET" && q.uploadId) return listParts(e, app, p, r, path, q)
    if (method === "GET" || method === "HEAD") return getObject(e, app, p, r, path, au, folder)
    if (method === "DELETE") {
      if (q.uploadId) return multipart(e, app, p, r, path, q, au, method)
      tx(e, (t) => remove(t, p, r, path, folder))
      return e.noContent(204)
    }
    if (method === "POST" && ("uploads" in q || q.uploadId)) return multipart(e, app, p, r, path, q, au, method)
    if (method === "PUT" && q.uploadId) return multipart(e, app, p, r, path, q, au, method)
    if (method !== "PUT") err(405, "MethodNotAllowed", "The specified method is not allowed against this resource")
    const exists = a.first(app, a.backing(app, r).id, "path = {:p}", { p: path })
    a.requirePerm(app, p, r, exists ? "update" : "create")
    const hdr = headers(e, au)
    if (e.request.header.get("x-amz-copy-source")) return copyObject(e, app, p, r, path, hdr)
    if (folder) {
      const cl = Number(e.request.header.get("content-length") || 0)
      if (cl > 0) err(400, "InvalidArgument", "A key ending in / must have an empty body")
      const empty = stageUpload(e, au, 0)
      try {
        const row = tx(e, (t) => store(t, p, r, path, empty, hdr, a.secret(), true))
        e.response.header().set("ETag", '"d41d8cd98f00b204e9800998ecf8427e"')
        return e.noContent(200)
      } finally {
        empty.cleanup()
      }
    }
    const staged = stageUpload(e, au, limit(app, r))
    try {
      const row = tx(e, (t) => store(t, p, r, path, staged, hdr, a.secret()))
      e.response.header().set("ETag", etagOf(row))
      return e.noContent(200)
    } finally {
      staged.cleanup()
    }
  } catch (error) {
    if (e.written()) return
    return failure(e, error, rid)
  }
}
function handleRoot(e) {
  const app = e.app
  let enabled = false
  try {
    enabled = !!admin.settings(app).s3_root_endpoint
  } catch {}
  if (!enabled || !rootPathAllowed(e.request.url.path)) return e.next()
  const auth = e.request.header.get("X-Stasharoo-S3-Auth") || e.request.header.get("Authorization") || "",
    query = e.request.url.rawQuery || ""
  if (!auth.startsWith("AWS4-HMAC-SHA256 ") && query.indexOf("X-Amz-Algorithm=") < 0) return e.next()
  return handle(e, true)
}
function cleanup(app) {
  const cutoff = new Date(Date.now() - 86400000).toISOString().replace("T", " ")
  for (const u of a.list(app, "sr_s3_uploads", "created < {:c}", { c: cutoff }, "created", 100))
    app.runInTransaction((t) => {
      const live = a.byId(t, "sr_s3_uploads", u.id)
      if (live) dropUpload(t, live)
    })
}
module.exports = { handle, handleRoot, rootPathAllowed, cleanup }
