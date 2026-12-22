// Bounded incremental hashes/checksums used while streaming S3 request bodies and multipart parts.
// Pure JS so it works in the stock PocketBase JSVM; no buffering of whole objects is required.
const u8 = (value) => (value instanceof Uint8Array ? value : new Uint8Array(value))
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
function b64(input) {
  const b = u8(input),
    out = []
  let i = 0
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2]
    out.push(B64[n >>> 18], B64[(n >>> 12) & 63], B64[(n >>> 6) & 63], B64[n & 63])
  }
  const left = b.length - i
  if (left === 1) {
    const n = b[i] << 16
    out.push(B64[n >>> 18], B64[(n >>> 12) & 63], "==")
  } else if (left === 2) {
    const n = (b[i] << 16) | (b[i + 1] << 8)
    out.push(B64[n >>> 18], B64[(n >>> 12) & 63], B64[(n >>> 6) & 63], "=")
  }
  return out.join("")
}
function bitLength(total) {
  const hi = Math.floor(total / 536870912) >>> 0,
    lo = ((total % 536870912) * 8) >>> 0
  return [hi, lo]
}
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]
function sha256() {
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19
  const buf = new Uint8Array(64),
    bview = new DataView(buf.buffer),
    w = new Uint32Array(64)
  let bl = 0,
    total = 0
  const rr = (x, k) => (x >>> k) | (x << (32 - k))
  function block(v, off) {
    for (let i = 0; i < 16; i++) w[i] = v.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15],
        y = w[i - 2]
      w[i] = (w[i - 16] + (rr(x, 7) ^ rr(x, 18) ^ (x >>> 3)) + w[i - 7] + (rr(y, 17) ^ rr(y, 19) ^ (y >>> 10))) >>> 0
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      j = h7
    for (let i = 0; i < 64; i++) {
      const t1 = (j + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) >>> 0
      const t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      j = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + j) >>> 0
  }
  return {
    update(input) {
      const d = u8(input)
      total += d.length
      let i = 0
      if (bl) {
        const take = Math.min(64 - bl, d.length)
        buf.set(d.subarray(0, take), bl)
        bl += take
        i = take
        if (bl === 64) {
          block(bview, 0)
          bl = 0
        }
      }
      if (i + 64 <= d.length) {
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
        for (; i + 64 <= d.length; i += 64) block(v, i)
      }
      if (i < d.length) {
        bl = d.length - i
        buf.set(d.subarray(i), 0)
      }
    },
    digest() {
      const bits = bitLength(total),
        pad = new Uint8Array(bl)
      pad.set(buf.subarray(0, bl))
      const tail = new Uint8Array(bl < 56 ? 64 : 128)
      tail.set(pad)
      tail[bl] = 128
      const tv = new DataView(tail.buffer)
      tv.setUint32(tail.length - 8, bits[0], false)
      tv.setUint32(tail.length - 4, bits[1], false)
      block(tv, 0)
      if (tail.length === 128) block(tv, 64)
      const out = new Uint8Array(32),
        ov = new DataView(out.buffer)
      ;[h0, h1, h2, h3, h4, h5, h6, h7].forEach((x, i) => ov.setUint32(i * 4, x >>> 0, false))
      return out
    },
    hex() {
      return Array.from(this.digest(), (x) => x.toString(16).padStart(2, "0")).join("")
    },
    b64() {
      return b64(this.digest())
    },
  }
}
function sha1() {
  let h0 = 0x67452301,
    h1 = 0xefcdab89,
    h2 = 0x98badcfe,
    h3 = 0x10325476,
    h4 = 0xc3d2e1f0
  const buf = new Uint8Array(64),
    bview = new DataView(buf.buffer),
    w = new Uint32Array(80)
  let bl = 0,
    total = 0
  const rotl = (x, k) => (x << k) | (x >>> (32 - k))
  function block(v, off) {
    for (let i = 0; i < 16; i++) w[i] = v.getUint32(off + i * 4, false)
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1) >>> 0
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4
    for (let i = 0; i < 80; i++) {
      let f, k
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const t = (rotl(a, 5) + f + e + k + w[i]) >>> 0
      e = d
      d = c
      c = rotl(b, 30) >>> 0
      b = a
      a = t
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }
  return {
    update(input) {
      const d = u8(input)
      total += d.length
      let i = 0
      if (bl) {
        const take = Math.min(64 - bl, d.length)
        buf.set(d.subarray(0, take), bl)
        bl += take
        i = take
        if (bl === 64) {
          block(bview, 0)
          bl = 0
        }
      }
      if (i + 64 <= d.length) {
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
        for (; i + 64 <= d.length; i += 64) block(v, i)
      }
      if (i < d.length) {
        bl = d.length - i
        buf.set(d.subarray(i), 0)
      }
    },
    digest() {
      const bits = bitLength(total),
        pad = new Uint8Array(bl)
      pad.set(buf.subarray(0, bl))
      const tail = new Uint8Array(bl < 56 ? 64 : 128)
      tail.set(pad)
      tail[bl] = 128
      const tv = new DataView(tail.buffer)
      tv.setUint32(tail.length - 8, bits[0], false)
      tv.setUint32(tail.length - 4, bits[1], false)
      block(tv, 0)
      if (tail.length === 128) block(tv, 64)
      const out = new Uint8Array(20),
        ov = new DataView(out.buffer)
      ;[h0, h1, h2, h3, h4].forEach((x, i) => ov.setUint32(i * 4, x >>> 0, false))
      return out
    },
    hex() {
      return Array.from(this.digest(), (x) => x.toString(16).padStart(2, "0")).join("")
    },
    b64() {
      return b64(this.digest())
    },
  }
}
const MD5S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4,
  11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]
const MD5K = new Uint32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0)
function md5() {
  let a0 = 0x67452301,
    b0 = 0xefcdab89,
    c0 = 0x98badcfe,
    d0 = 0x10325476
  const buf = new Uint8Array(64),
    bview = new DataView(buf.buffer),
    x = new Uint32Array(16)
  let bl = 0,
    total = 0
  const rotl = (v, k) => (v << k) | (v >>> (32 - k))
  function block(v, off) {
    for (let i = 0; i < 16; i++) x[i] = v.getUint32(off + i * 4, true)
    let a = a0,
      b = b0,
      c = c0,
      d = d0
    for (let i = 0; i < 64; i++) {
      let f, g
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) & 15
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) & 15
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) & 15
      }
      const t = d
      d = c
      c = b
      b = (b + rotl((a + f + MD5K[i] + x[g]) >>> 0, MD5S[i])) >>> 0
      a = t
    }
    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }
  return {
    update(input) {
      const d = u8(input)
      total += d.length
      let i = 0
      if (bl) {
        const take = Math.min(64 - bl, d.length)
        buf.set(d.subarray(0, take), bl)
        bl += take
        i = take
        if (bl === 64) {
          block(bview, 0)
          bl = 0
        }
      }
      if (i + 64 <= d.length) {
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength)
        for (; i + 64 <= d.length; i += 64) block(v, i)
      }
      if (i < d.length) {
        bl = d.length - i
        buf.set(d.subarray(i), 0)
      }
    },
    digest() {
      const bits = bitLength(total),
        pad = new Uint8Array(bl)
      pad.set(buf.subarray(0, bl))
      const tail = new Uint8Array(bl < 56 ? 64 : 128)
      tail.set(pad)
      tail[bl] = 128
      const tv = new DataView(tail.buffer)
      tv.setUint32(tail.length - 8, bits[1], true)
      tv.setUint32(tail.length - 4, bits[0], true)
      block(tv, 0)
      if (tail.length === 128) block(tv, 64)
      const out = new Uint8Array(16),
        ov = new DataView(out.buffer)
      ;[a0, b0, c0, d0].forEach((x, i) => ov.setUint32(i * 4, x >>> 0, true))
      return out
    },
    hex() {
      return Array.from(this.digest(), (x) => x.toString(16).padStart(2, "0")).join("")
    },
    b64() {
      return b64(this.digest())
    },
  }
}
function crcTable(poly) {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? poly ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
}
const CRC32_T = crcTable(0xedb88320),
  CRC32C_T = crcTable(0x82f63b78)
function crc(kind) {
  const t = kind === "crc32c" ? CRC32C_T : CRC32_T
  let c = 0xffffffff
  return {
    update(input) {
      const d = u8(input)
      for (let i = 0; i < d.length; i++) c = t[(c ^ d[i]) & 255] ^ (c >>> 8)
    },
    digest() {
      const n = ~c >>> 0
      return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
    },
    hex() {
      return Array.from(this.digest(), (x) => x.toString(16).padStart(2, "0")).join("")
    },
    b64() {
      return b64(this.digest())
    },
  }
}
function create(name) {
  switch (String(name).toLowerCase()) {
    case "sha256":
      return sha256()
    case "sha1":
      return sha1()
    case "md5":
      return md5()
    case "crc32":
      return crc("crc32")
    case "crc32c":
      return crc("crc32c")
    default:
      return null
  }
}
function emptySha256() {
  return sha256().hex()
}

const nativeChoice = {}
function cmdOut(args) {
  if (typeof $os === "undefined" || !$os || !$os.cmd) return null
  try {
    let out
    if (args.length === 2) out = $os.cmd(args[0], args[1]).output()
    else if (args.length === 3) out = $os.cmd(args[0], args[1], args[2]).output()
    else if (args.length === 4) out = $os.cmd(args[0], args[1], args[2], args[3]).output()
    else if (args.length === 5) out = $os.cmd(args[0], args[1], args[2], args[3], args[4]).output()
    else return null
    return typeof toString === "function" ? toString(out) : String(out)
  } catch {
    return null
  }
}
// Optional OS hash utility acceleration (busybox/coreutils). Returns lowercase hex or null when unavailable.
function nativeHex(alg, path) {
  if (typeof $os === "undefined" || !$os || !$os.cmd) return null
  const algs = {
    sha256: [
      ["sha256sum", path],
      ["busybox", "sha256sum", path],
    ],
    sha1: [
      ["sha1sum", path],
      ["busybox", "sha1sum", path],
    ],
    md5: [
      ["md5sum", path],
      ["busybox", "md5sum", path],
    ],
    crc32: [
      ["busybox", "crc32", path],
      ["crc32", path],
      ["cksum", "-a", "crc32b", path],
      ["busybox", "cksum", "-a", "crc32b", path],
    ],
  }
  const list = algs[alg]
  if (!list) return null
  const tryOne = (i) => {
    const out = cmdOut(list[i])
    if (out === null || !out.trim()) return null
    const tok = out.trim().split(/\s+/)[0]
    if (alg === "crc32" && list[i][0] === "cksum") {
      const n = Number(tok)
      if (!Number.isInteger(n) || n < 0) return null
      return (n >>> 0).toString(16).padStart(8, "0")
    }
    if (!/^[0-9a-fA-F]+$/.test(tok)) return null
    return tok.toLowerCase().padStart(alg === "sha256" ? 64 : alg === "sha1" ? 40 : alg === "md5" ? 32 : 8, "0")
  }
  if (nativeChoice[alg] !== undefined) {
    if (nativeChoice[alg] < 0) return null
    return tryOne(nativeChoice[alg])
  }
  for (let i = 0; i < list.length; i++) {
    const h = tryOne(i)
    if (h) {
      nativeChoice[alg] = i
      return h
    }
  }
  nativeChoice[alg] = -1
  return null
}
module.exports.nativeHex = nativeHex

module.exports = {
  create,
  b64,
  sha256,
  sha1,
  md5,
  crc32: () => crc("crc32"),
  crc32c: () => crc("crc32c"),
  emptySha256,
  nativeHex,
}
