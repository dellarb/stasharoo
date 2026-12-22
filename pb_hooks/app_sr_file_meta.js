const a = require(__hooks + "/app_sr_auth.js")
function mime(b) {
  const starts = (values, off = 0) => values.every((x, i) => b[i + off] === x),
    ascii = (s, off = 0) =>
      starts(
        Array.from(s, (x) => x.charCodeAt(0)),
        off,
      )
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png"
  if (starts([255, 216, 255])) return "image/jpeg"
  if (ascii("GIF87a") || ascii("GIF89a")) return "image/gif"
  if (ascii("RIFF") && ascii("WEBP", 8)) return "image/webp"
  if (ascii("%PDF-")) return "application/pdf"
  if (starts([80, 75, 3, 4])) return "application/zip"
  // Unknown or ambiguous content is deliberately treated as binary.
  return "application/octet-stream"
}
function config(r) {
  return a.json(r, "file_config", {})
}
function checkSize(app, r, f) {
  const limit = require(__hooks + "/app_sr_admin.js").objectLimit(app, r)
  if (f.size > limit) a.fail(413, "File exceeds the maximum size of " + limit + " bytes")
}
// Let Go pipe the multipart reader directly to the native digest utility.
// Reopen for the portable fallback so a failed command cannot skip a prefix.
function digest(f) {
  const reader = f.reader.open()
  try {
    const cmd = $os.cmd("sha256sum")
    cmd.stdin = reader
    const result = toString(cmd.output()).split(/\s/)[0]
    if (/^[a-f0-9]{64}$/.test(result)) return result
  } catch {
  } finally {
    reader.close()
  }
  const h = require(__hooks + "/app_sr_hash.js").sha256(),
    rd = f.reader.open()
  try {
    for (let left = f.size; left > 0;) {
      const b = toBytes(rd, Math.min(left, 262144))
      if (!b.length) a.fail(422, "Incomplete file")
      h.update(b)
      left -= b.length
    }
    return h.hex()
  } finally {
    rd.close()
  }
}
function checked(app, r, f, sha256) {
  const cfg = config(r),
    name = String(f.originalName)
  if (sha256 === undefined) {
    // Archive imports retain their original cap, independently of bucket uploads.
    const limit = Math.min(require(__hooks + "/app_sr_admin.js").uploadLimit(app), cfg.max_size || 20971520)
    if (f.size > limit) a.fail(413, "File exceeds configured maximum")
    sha256 = digest(f)
  } else checkSize(app, r, f)
  const reader = f.reader.open()
  let type
  try {
    type = mime(toBytes(reader, 16))
  } finally {
    reader.close()
  }
  if (cfg.mime_types?.length && !cfg.mime_types.includes(type)) a.fail(422, "File MIME not allowed")
  if (cfg.extensions?.length && !cfg.extensions.some((x) => name.toLowerCase().endsWith("." + x)))
    a.fail(422, "File extension not allowed")
  return { mime_type: type, sha256, byte_size: f.size, original_name: name.slice(0, 255), etag: "", s3_meta: {} }
}
function parse(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) a.fail(422, "Invalid file configuration")
  const cfg = {}
  if ("max_size" in b) {
    if (!Number.isSafeInteger(b.max_size) || b.max_size < 1 || b.max_size > 1073741824) a.fail(422, "Invalid max size")
    cfg.max_size = b.max_size
  }
  if ("mime_types" in b) {
    if (
      !Array.isArray(b.mime_types) ||
      b.mime_types.length > 50 ||
      b.mime_types.some((x) => typeof x !== "string" || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(x))
    )
      a.fail(422, "Invalid MIME list")
    cfg.mime_types = [...new Set(b.mime_types)]
  }
  if ("extensions" in b) {
    if (
      !Array.isArray(b.extensions) ||
      b.extensions.length > 50 ||
      b.extensions.some((x) => typeof x !== "string" || !/^[a-z0-9]{1,12}$/.test(x))
    )
      a.fail(422, "Invalid extension list")
    cfg.extensions = [...new Set(b.extensions)]
  }
  return cfg
}
module.exports = { mime, config, checkSize, digest, checked, parse }
