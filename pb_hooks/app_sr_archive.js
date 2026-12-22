// Archive boundaries: no ZIP64, multi-disk, encrypted files or symlinks.
// Only raw deflate of preflighted entries; never pass hostile input to unzipSync.
const a = require(__hooks + "/app_sr_auth.js")
const MAX_ARCHIVE = 8 * 1024 * 1024,
  MAX_EXPANDED = 16 * 1024 * 1024,
  MAX_ENTRIES = 1000
function vendor() {
  return require(__hooks + "/vendor/fflate/index.js")
}
function bytes(input) {
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}
function utf8(s) {
  return vendor().strToU8(String(s))
}
function text(b) {
  return vendor().strFromU8(b)
}
function crc(b) {
  let c = -1
  for (let i = 0; i < b.length; i++) {
    c ^= b[i]
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
  }
  return ~c >>> 0
}
function path(name) {
  if (
    typeof name !== "string" ||
    !name ||
    name.length > 1024 ||
    /[\\%:\x00-\x1f\x7f]/.test(name) ||
    name.startsWith("/")
  )
    a.fail(422, "Unsafe archive path")
  const parts = name.replace(/\/$/, "").split("/")
  if (parts.length > 24 || parts.some((p) => !p || p === "." || p === ".." || p.length > 255 || p.trim() !== p))
    a.fail(422, "Unsafe archive path")
  return name
}
function decode(input) {
  const b = bytes(input)
  if (b.length > MAX_ARCHIVE || b.length < 22) a.fail(413, "Invalid or oversized ZIP")
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength),
    u16 = (i) => d.getUint16(i, true),
    u32 = (i) => d.getUint32(i, true)
  let e = -1
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--)
    if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === b.length) {
      e = i
      break
    }
  if (e < 0) a.fail(422, "Missing ZIP directory")
  const count = u16(e + 10),
    dir = u32(e + 16),
    dirSize = u32(e + 12)
  if (u16(e + 4) || u16(e + 6) || u16(e + 8) !== count || count > MAX_ENTRIES || dir + dirSize !== e || dir > e)
    a.fail(422, "Unsupported ZIP directory")
  let pos = dir,
    total = 0
  const meta = [],
    names = new Set(),
    ranges = []
  for (let i = 0; i < count; i++) {
    if (pos + 46 > e || u32(pos) !== 0x02014b50) a.fail(422, "Invalid ZIP directory entry")
    const flags = u16(pos + 8),
      method = u16(pos + 10),
      checksum = u32(pos + 16),
      compressed = u32(pos + 20),
      expanded = u32(pos + 24),
      nl = u16(pos + 28),
      xl = u16(pos + 30),
      cl = u16(pos + 32),
      attrs = u32(pos + 38),
      off = u32(pos + 42)
    if (
      (flags & ~0x80e) !== 0 ||
      ![0, 8].includes(method) ||
      u16(pos + 34) ||
      !nl ||
      pos + 46 + nl + xl + cl > e ||
      ((attrs >>> 16) & 0xf000) === 0xa000 ||
      compressed > MAX_ARCHIVE ||
      expanded > MAX_EXPANDED ||
      (method === 0 && compressed !== expanded)
    )
      a.fail(422, "Unsupported ZIP entry")
    const name = path(text(b.subarray(pos + 46, pos + 46 + nl)))
    if (names.has(name) || (name.endsWith("/") && expanded !== 0)) a.fail(422, "Duplicate or invalid directory entry")
    names.add(name)
    total += expanded
    if (total > MAX_EXPANDED || expanded > Math.max(1, compressed) * 1032)
      a.fail(413, "Archive expansion limit exceeded")
    if (off + 30 > dir || u32(off) !== 0x04034b50 || u16(off + 6) !== flags || u16(off + 8) !== method)
      a.fail(422, "Invalid ZIP local header")
    const localNL = u16(off + 26),
      localXL = u16(off + 28),
      start = off + 30 + localNL + localXL,
      end = start + compressed
    if (start > dir || end > dir || text(b.subarray(off + 30, off + 30 + localNL)) !== name)
      a.fail(422, "ZIP local entry mismatch")
    if (!(flags & 8) && (u32(off + 14) !== checksum || u32(off + 18) !== compressed || u32(off + 22) !== expanded))
      a.fail(422, "ZIP local size mismatch")
    let rangeEnd = end
    if (flags & 8) {
      const sign = end + 4 <= dir && u32(end) === 0x08074b50,
        at = end + (sign ? 4 : 0)
      if (at + 12 > dir || u32(at) !== checksum || u32(at + 4) !== compressed || u32(at + 8) !== expanded)
        a.fail(422, "Invalid ZIP data descriptor")
      rangeEnd = at + 12
    }
    ranges.push([off, rangeEnd])
    meta.push({ name, start, end, expanded, checksum, method })
    pos += 46 + nl + xl + cl
  }
  if (pos !== e) a.fail(422, "Invalid ZIP central directory size")
  ranges.sort((x, y) => x[0] - y[0])
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) a.fail(422, "Overlapping ZIP entries")
  const out = Object.create(null)
  for (const m of meta) {
    let data
    try {
      data =
        m.method === 0
          ? b.slice(m.start, m.end)
          : vendor().inflateSync(b.subarray(m.start, m.end), { out: new Uint8Array(m.expanded) })
    } catch {
      a.fail(422, "Invalid deflate stream")
    }
    if (data.length !== m.expanded || crc(data) !== m.checksum) a.fail(422, "ZIP checksum or size mismatch")
    out[m.name] = data
  }
  return out
}
function encode(entries) {
  const safe = Object.create(null)
  let size = 0,
    count = 0
  for (const k of Object.keys(entries)) {
    path(k)
    const v = bytes(entries[k])
    if (++count > MAX_ENTRIES || (size += v.length) > MAX_EXPANDED) a.fail(413, "Archive export exceeds limits")
    safe[k] = v
  }
  const result = vendor().zipSync(safe, { level: 0 })
  if (result.length > MAX_ARCHIVE) a.fail(413, "Archive exceeds 8 MiB limit")
  return result
}
// SHA-256 on bytes, not an encoding of the bytes.
function sha256(input) {
  const h = require(__hooks + "/app_sr_hash.js").sha256()
  h.update(bytes(input))
  return h.hex()
}
function upload(e, key = "file", cap = MAX_ARCHIVE) {
  const fs = e.findUploadedFiles(key)
  if (fs.length !== 1 || fs[0].size > cap) a.fail(413, "Upload exceeds safe limit")
  return uploadedBytes(fs[0], cap)
}
function uploadedBytes(f, cap) {
  if (f.size > cap) a.fail(413, "Upload exceeds safe limit")
  const reader = f.reader.open()
  try {
    const b = bytes(toBytes(reader, cap + 1))
    if (b.length !== f.size || b.length > cap) a.fail(422, "Upload size mismatch")
    return b
  } finally {
    reader.close()
  }
}
function stored(app, row, file, cap = MAX_EXPANDED) {
  const fs = app.newFilesystem()
  try {
    const r = fs.getReader(row.baseFilesPath() + "/" + file)
    try {
      const n = r.size()
      if (n > cap) a.fail(413, "File exceeds export limit")
      const b = bytes(toBytes(r, cap + 1))
      if (b.length !== n || b.length > cap) a.fail(409, "Stored file size mismatch")
      return b
    } finally {
      r.close()
    }
  } finally {
    fs.close()
  }
}
function send(e, b, name, type = "application/zip") {
  e.response.header().set("Cache-Control", "private, no-store")
  e.response.header().set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(name))
  return e.blob(200, type, Array.from(b))
}
module.exports = {
  decode,
  encode,
  utf8,
  text,
  crc,
  sha256,
  path,
  upload,
  uploadedBytes,
  stored,
  send,
  MAX_ARCHIVE,
  MAX_EXPANDED,
}
