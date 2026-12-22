// AWS Signature Version 4 verification (header and presigned-URL forms) for the S3 API.
// Pure JS: the JSVM can only HMAC with string keys, but the SigV4 key chain needs binary keys.
const z = require(__hooks + "/app_sr_archive.js")
const SKEW = 900000,
  MAX_EXPIRES = 604800
function err(status, code, message) {
  throw Object.assign(new Error(message), { status, code, s3: true })
}
function utf8(s) {
  const o = []
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i)
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(++i) - 0xdc00)
    if (c < 128) o.push(c)
    else if (c < 2048) o.push(192 | (c >> 6), 128 | (c & 63))
    else if (c < 65536) o.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63))
    else o.push(240 | (c >> 18), 128 | ((c >> 12) & 63), 128 | ((c >> 6) & 63), 128 | (c & 63))
  }
  return Uint8Array.from(o)
}
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16))
const sha = (b) => unhex(z.sha256(b))
function hmac(key, msg) {
  if (key.length > 64) key = sha(key)
  const k = new Uint8Array(64),
    i = new Uint8Array(64 + msg.length),
    o = new Uint8Array(96)
  k.set(key)
  for (let n = 0; n < 64; n++) {
    i[n] = k[n] ^ 0x36
    o[n] = k[n] ^ 0x5c
  }
  i.set(msg, 64)
  o.set(sha(i), 64)
  return sha(o)
}
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
function dec(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "))
  } catch {
    return s
  }
}
function parseQuery(raw) {
  const q = {}
  for (const part of String(raw || "").split("&")) {
    if (!part) continue
    const i = part.indexOf("="),
      k = dec(i < 0 ? part : part.slice(0, i))
    if (!(k in q)) q[k] = i < 0 ? "" : dec(part.slice(i + 1))
  }
  return q
}
function canonicalQuery(raw, skip) {
  const items = []
  for (const part of String(raw || "").split("&")) {
    if (!part) continue
    const i = part.indexOf("="),
      k = dec(i < 0 ? part : part.slice(0, i))
    if (k === skip) continue
    items.push([enc(k), enc(i < 0 ? "" : dec(part.slice(i + 1)))])
  }
  items.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0))
  return items.map((x) => x[0] + "=" + x[1]).join("&")
}
function stamp(s) {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(s || "")
  if (!m) err(403, "AccessDenied", "Invalid signing date")
  return Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])
}
// req: {method,path(decoded),rawQuery,host,header(name)->string}. lookup(accessKeyId)->secret|null.
function verify(req, lookup, now = Date.now(), equal = (x, y) => x === y) {
  const q = parseQuery(req.rawQuery),
    presigned = "X-Amz-Algorithm" in q
  let credential, signedHeaders, signature, amzDate, payload
  if (presigned) {
    if (q["X-Amz-Algorithm"] !== "AWS4-HMAC-SHA256") err(400, "InvalidRequest", "Unsupported signature algorithm")
    credential = q["X-Amz-Credential"]
    signedHeaders = q["X-Amz-SignedHeaders"]
    signature = q["X-Amz-Signature"]
    amzDate = q["X-Amz-Date"]
    payload = "UNSIGNED-PAYLOAD"
    const expires = Number(q["X-Amz-Expires"])
    if (!Number.isInteger(expires) || expires < 1 || expires > MAX_EXPIRES)
      err(400, "AuthorizationQueryParametersError", "Invalid X-Amz-Expires")
    const t = stamp(amzDate)
    if (t > now + SKEW) err(403, "RequestTimeTooSkewed", "Request time is in the future")
    if (now > t + expires * 1000) err(403, "AccessDenied", "Request has expired")
  } else {
    const auth = req.header("Authorization"),
      m = /^AWS4-HMAC-SHA256\s+Credential=([^,\s]+),\s*SignedHeaders=([^,\s]+),\s*Signature=([a-f0-9]{64})$/.exec(
        auth || "",
      )
    if (!m) err(403, "AccessDenied", "Missing or unsupported Authorization header")
    credential = m[1]
    signedHeaders = m[2]
    signature = m[3]
    amzDate = req.header("x-amz-date")
    payload = req.header("x-amz-content-sha256")
    if (!amzDate) err(403, "AccessDenied", "Missing x-amz-date")
    if (!payload) err(400, "InvalidRequest", "Missing x-amz-content-sha256")
    if (Math.abs(now - stamp(amzDate)) > SKEW)
      err(403, "RequestTimeTooSkewed", "The difference between the request time and the server time is too large")
  }
  const c = String(credential || "").split("/")
  if (c.length !== 5 || c[3] !== "s3" || c[4] !== "aws4_request" || c[1] !== String(amzDate).slice(0, 8))
    err(403, "AuthorizationHeaderMalformed", "Malformed credential scope")
  const secret = lookup(c[0])
  if (!secret) err(403, "InvalidAccessKeyId", "The access key ID does not exist or is not enabled")
  const names = String(signedHeaders || "").split(";")
  if (!names.includes("host") || names.some((n) => !n || n !== n.toLowerCase()))
    err(403, "AccessDenied", "host must be a signed header")
  if (!presigned && !names.includes("x-amz-content-sha256"))
    err(403, "AccessDenied", "x-amz-content-sha256 must be a signed header")
  const headers = names
    .map(
      (n) =>
        n +
        ":" +
        String(n === "host" ? req.host : req.header(n))
          .trim()
          .replace(/\s+/g, " ") +
        "\n",
    )
    .join("")
  const canonicalPath =
    "/" +
    req.path
      .split("/")
      .slice(1)
      .map((s) => enc(s))
      .join("/")
  const canonical = [
    req.method,
    canonicalPath,
    canonicalQuery(req.rawQuery, presigned ? "X-Amz-Signature" : null),
    headers,
    names.join(";"),
    payload,
  ].join("\n")
  const scope = c.slice(1).join("/"),
    toSign = "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + z.sha256(utf8(canonical))
  let key = utf8("AWS4" + secret)
  for (const part of [c[1], c[2], "s3", "aws4_request"]) key = hmac(key, utf8(part))
  const sigHex = hex(hmac(key, utf8(toSign)))
  if (!equal(sigHex, String(signature).toLowerCase()))
    err(403, "SignatureDoesNotMatch", "The request signature we calculated does not match the signature you provided")
  return {
    accessKey: c[0],
    region: c[2],
    presigned,
    payload,
    amzDate,
    signed: names,
    signature: String(signature).toLowerCase(),
    signingKey: key,
    scope,
  }
}
module.exports = { verify, hmac, utf8, hex, sha, enc, dec, parseQuery, canonicalQuery, err }
