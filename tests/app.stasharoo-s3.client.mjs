// Minimal S3 client for the S3 API tests. The SigV4 signer here is written directly from the
// AWS specification (node:crypto only) and deliberately does not share code with app_sr_sigv4.js,
// so a bug in the hook's canonicalisation cannot cancel itself out.
import { createHash, createHmac, randomBytes } from "node:crypto"
const sha256Hex = (b) => createHash("sha256").update(b).digest("hex")
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest()
const rfc3986 = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
export const EMPTY_SHA256 = sha256Hex("")

function amzDate(now) {
  return new Date(now)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")
}
function scopeOf(date, region = "us-east-1", service = "s3") {
  return date.slice(0, 8) + "/" + region + "/" + service + "/aws4_request"
}
function signingKey(secret, date, region = "us-east-1", service = "s3") {
  let k = hmac("AWS4" + secret, date.slice(0, 8))
  for (const p of [region, service, "aws4_request"]) k = hmac(k, p)
  return k
}
// Split a raw query string into [encodedKey, encodedValue] pairs; undefined value means "no =".
function queryPairs(raw) {
  return String(raw || "")
    .split("&")
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf("=")
      return i < 0
        ? [rfc3986(decodeURIComponent(part.replace(/\+/g, " "))), undefined]
        : [
            rfc3986(decodeURIComponent(part.slice(0, i).replace(/\+/g, " "))),
            rfc3986(decodeURIComponent(part.slice(i + 1).replace(/\+/g, " "))),
          ]
    })
}
export function canonicalQuery(raw, skip = []) {
  return queryPairs(raw)
    .filter(([k]) => !skip.includes(decodeURIComponent(k)))
    .sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] || "") < (b[1] || "") ? -1 : (a[1] || "") > (b[1] || "") ? 1 : 0,
    )
    .map(([k, v]) => (v === undefined ? k : k + "=" + v))
    .join("&")
}
function canonicalPath(path) {
  return path.split("/").map(rfc3986).join("/")
}

// Sign a header-authenticated request. `path` is the decoded URL path (e.g. /s3/bucket/a b.txt).
export function signHeader({
  method = "GET",
  path,
  rawQuery = "",
  host,
  headers = {},
  payloadHash = EMPTY_SHA256,
  accessKey,
  secret,
  date,
  region = "us-east-1",
  service = "s3",
  now,
  presign = false,
  expires = 900,
}) {
  const stamp = date || amzDate(now ?? Date.now()),
    scope = scopeOf(stamp, region, service)
  const signed = new Set(Object.keys(headers).map((k) => k.toLowerCase()))
  if (presign) {
    const q =
      (rawQuery ? rawQuery + "&" : "") +
      "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=" +
      rfc3986(accessKey + "/" + scope) +
      "&X-Amz-Date=" +
      stamp +
      "&X-Amz-Expires=" +
      expires +
      "&X-Amz-SignedHeaders=host"
    const canon = [
      method,
      canonicalPath(path),
      canonicalQuery(q),
      "host:" + host + "\n",
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n")
    const sig = hmac(
      signingKey(secret, stamp, region, service),
      "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + sha256Hex(canon),
    ).toString("hex")
    return { url: canonicalPath(path) + "?" + q + "&X-Amz-Signature=" + sig, headers: {} }
  }
  const all = { ...headers, host, "x-amz-date": stamp, "x-amz-content-sha256": payloadHash }
  const names = Object.keys(all)
    .map((k) => k.toLowerCase())
    .sort()
  const lookup = new Map(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]))
  const canonHeaders = names.map((n) => n + ":" + lookup.get(n) + "\n").join("")
  const sNames = names.join(";")
  const canon = [method, canonicalPath(path), canonicalQuery(rawQuery), canonHeaders, sNames, payloadHash].join("\n")
  const sig = hmac(
    signingKey(secret, stamp, region, service),
    "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + sha256Hex(canon),
  ).toString("hex")
  return {
    headers: {
      ...all,
      authorization:
        "AWS4-HMAC-SHA256 Credential=" + accessKey + "/" + scope + ", SignedHeaders=" + sNames + ", Signature=" + sig,
    },
  }
}

// Sign an aws-chunked body with per-chunk signatures, the framing used by SDKs for STREAMING-AWS4-HMAC-SHA256-PAYLOAD.
export function signChunks({
  data,
  chunkSize = 65536,
  accessKey,
  secret,
  date,
  region = "us-east-1",
  host,
  path,
  rawQuery = "",
  headers = {},
  now,
}) {
  const stamp = date || amzDate(now ?? Date.now()),
    scope = scopeOf(stamp, region, "s3"),
    key = signingKey(secret, stamp, region, "s3")
  // Frame sizes are fixed before signing: header line = hex size + ';chunk-signature=' + 64 hex + CRLF, then data + CRLF;
  // the last frame is '0;chunk-signature=' + 64 + CRLF + CRLF.
  const frame = (n) => n.toString(16).length + 17 + 64 + 2 + n + 2
  let len = 1 + 17 + 64 + 2 + 2
  for (let off = 0; off < data.length; off += chunkSize) len += frame(Math.min(data.length, off + chunkSize) - off)
  const fixed = {
    ...headers,
    host,
    "x-amz-date": stamp,
    "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
    "x-amz-decoded-content-length": String(data.length),
    "content-encoding": "aws-chunked",
  }
  fixed["content-length"] = String(len)
  const names = Object.keys(fixed)
      .map((k) => k.toLowerCase())
      .sort(),
    lower = new Map(Object.entries(fixed).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]))
  const canon = [
    "PUT",
    canonicalPath(path),
    canonicalQuery(rawQuery),
    names.map((n) => n + ":" + lower.get(n) + "\n").join(""),
    names.join(";"),
    "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
  ].join("\n")
  const reqSig = hmac(key, "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + sha256Hex(canon)).toString("hex")
  const frames = []
  let prev = reqSig
  const push = (part) => {
    const sig = hmac(
      key,
      "AWS4-HMAC-SHA256-PAYLOAD\n" +
        stamp +
        "\n" +
        scope +
        "\n" +
        prev +
        "\n" +
        EMPTY_SHA256 +
        "\n" +
        (part ? sha256Hex(part) : EMPTY_SHA256),
    ).toString("hex")
    if (part)
      frames.push(Buffer.from(part.length.toString(16) + ";chunk-signature=" + sig + "\r\n"), part, Buffer.from("\r\n"))
    else frames.push(Buffer.from("0;chunk-signature=" + sig + "\r\n\r\n"))
    prev = sig
  }
  for (let off = 0; off < data.length; off += chunkSize)
    push(data.subarray(off, Math.min(data.length, off + chunkSize)))
  push(null)
  const body = Buffer.concat(frames)
  if (body.length !== len) throw new Error("chunked length mismatch " + body.length + " " + len)
  return {
    headers: {
      ...fixed,
      authorization:
        "AWS4-HMAC-SHA256 Credential=" +
        accessKey +
        "/" +
        scope +
        ", SignedHeaders=" +
        names.join(";") +
        ", Signature=" +
        reqSig,
    },
    body,
  }
}

// CRC32 (IEEE), as carried in x-amz-checksum-crc32 trailers.
export function crc32(data) {
  let c = ~0
  for (const b of data) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c >>> 0).toString(16).padStart(8, "0")
}
// Unsigned-trailer aws-chunked as sent by newer SDKs: STREAMING-UNSIGNED-PAYLOAD-TRAILER with a CRC32 trailer.
export function unsignedTrailerBody({ data, chunkSize = 65536 }) {
  const parts = []
  for (let off = 0; off < data.length; off += chunkSize) {
    const part = data.subarray(off, Math.min(data.length, off + chunkSize))
    parts.push(Buffer.from(part.length.toString(16) + "\r\n"), part, Buffer.from("\r\n"))
  }
  parts.push(
    Buffer.from("0\r\n"),
    Buffer.from("x-amz-checksum-crc32:" + Buffer.from(crc32(data), "hex").toString("base64") + "\r\n"),
    Buffer.from("\r\n"),
  )
  return Buffer.concat(parts)
}

// A tiny S3 client bound to an endpoint, for header-signed requests and presigned URLs.
export function client({ endpoint, host, accessKey, secret, region = "us-east-1", now }) {
  const base = endpoint.replace(/\/$/, "/")
  async function send(method, path, { query = "", headers = {}, body, rawPath, expect, unsignedPayload = false } = {}) {
    const urlPath = rawPath || path
    const buf = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body)
    const hash = method === "PUT" || (method === "POST" && buf.length) ? sha256Hex(buf) : EMPTY_SHA256
    const payloadHash = unsignedPayload ? "UNSIGNED-PAYLOAD" : rawPath ? EMPTY_SHA256 : hash
    const signed = signHeader({
      method,
      path: urlPath,
      rawQuery: query,
      host,
      headers,
      payloadHash,
      accessKey,
      secret,
      region,
      now,
    })
    // fetch would add headers we did not sign (content-type for a string body, form-data for FormData, ...),
    // so send exactly the signed set plus Content-Length through node:http.
    const { request } = await import("node:http")
    const r = await new Promise((resolve, reject) => {
      const target = new URL(base.replace(/^https:/, "http:"))
      const req = request(
        {
          host: target.hostname,
          port: target.port,
          method,
          path: canonicalPath(urlPath) + (query ? "?" + query : ""),
          headers: { ...signed.headers, "content-length": String(["GET", "HEAD"].includes(method) ? 0 : buf.length) },
        },
        (res) => {
          const parts = []
          res.on("data", (d) => parts.push(d))
          res.on("end", () => {
            const bytes = Buffer.concat(parts),
              h = new Headers()
            for (const [k, v] of Object.entries(res.headers))
              if (Array.isArray(v)) for (const x of v) h.append(k, x)
              else if (v !== undefined) h.set(k, v)
            resolve({
              status: res.statusCode,
              headers: h,
              bytes,
              text: bytes.length <= 16777216 ? bytes.toString("utf8") : "",
            })
          })
        },
      )
      req.on("error", reject)
      if (!["GET", "HEAD"].includes(method)) req.write(buf)
      req.end()
    })
    if (expect !== undefined && r.status !== expect)
      throw new Error(method + " " + urlPath + " expected " + expect + " got " + r.status + ": " + r.text.slice(0, 500))
    return r
  }
  function presign(method, path, { query = "", expires = 900, now: when = now } = {}) {
    const s = signHeader({
      method,
      path,
      rawQuery: query,
      host,
      accessKey,
      secret,
      region,
      now: when,
      presign: true,
      expires,
    })
    return new URL(base).origin + s.url
  }
  return { send, presign, endpoint: base, host, accessKey, secret, region }
}
// Parse the flat XML S3 returns into {tag:{attrs,text,children}} trees (enough for assertions).
export function xml(text) {
  const root = { name: "#root", children: [] },
    stack = [root]
  for (const m of String(text).matchAll(
    /<\?xml[^>]*\?>|<\/?([A-Za-z0-9_:.-]+)((?:\s+[^\s=>]+="[^"]*")*)\s*(\/?)>|([^<]+)/g,
  )) {
    if (m[4] !== undefined) {
      if (m[4].trim() || stack.length > 1) stack[stack.length - 1].children.push({ text: unesc(m[4]) })
      continue
    }
    if (m[0].startsWith("<?")) continue
    if (m[0].startsWith("</")) {
      stack.pop()
      continue
    }
    const node = { name: m[1], attrs: m[2] || "", children: [] }
    stack[stack.length - 1].children.push(node)
    if (!m[3]) stack.push(node)
  }
  return root
}
const unesc = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
export function findAll(node, name) {
  const out = []
  const walk = (n) => {
    for (const c of n.children || []) {
      if (c.name === name) out.push(c)
      if (c.children) walk(c)
    }
  }
  walk(node)
  return out
}
export function child(node, name) {
  return (node.children || []).find((c) => c.name === name)
}
export function textOf(node, name) {
  const c = child(node, name)
  return c ? (c.children || []).map((x) => x.text || "").join("") : undefined
}
export function errorOf(text) {
  const r = xml(text)
  return {
    code: textOf(child(r, "Error") || { children: [] }, "Code"),
    message: textOf(child(r, "Error") || { children: [] }, "Message"),
  }
}
export function randomBytesBuffer(n) {
  return randomBytes(n)
}
