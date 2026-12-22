// Derives URL slugs and column keys from human names. Pure functions; no PocketBase APIs.
// Keep in sync with frontend/src/app/pages/slug.ts.
const slugReserved = ["by-id", "new", "bulk", "schema"]
const keyReserved = [
  "id",
  "created",
  "updated",
  "_revision",
  "created_by",
  "updated_by",
  "revision",
  "constructor",
  "prototype",
  "__proto__",
]
function words(text, sep) {
  const s = String(text == null ? "" : text)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, sep)
  return s.replace(new RegExp("^" + sep + "+|" + sep + "+$", "g"), "")
}
function fit(s, sep, max) {
  return s.slice(0, max).replace(new RegExp(sep + "+$"), "")
}
function withSuffix(base, sep, max, n) {
  const tail = sep + n
  return fit(base, sep, max - tail.length) + tail
}
function pick(base, sep, max, taken) {
  if (!taken(base)) return base
  for (let n = 2; n < 1000; n++) {
    const c = withSuffix(base, sep, max, n)
    if (!taken(c)) return c
  }
  return withSuffix(base, sep, max, Date.now())
}
// Resource slug: /^[a-z][a-z0-9-]{1,63}$/, never a 15-char id lookalike or a reserved route word.
function slug(name, fallback, taken) {
  let s = fit(words(name, "-"), "-", 64)
  if (s && !/^[a-z]/.test(s)) s = fit(String(fallback || "item")[0] + "-" + s, "-", 64)
  if (s.length < 2 || slugReserved.includes(s)) s = fallback || "item"
  if (/^[a-z0-9]{15}$/.test(s)) s = s + "-1"
  return pick(s, "-", 64, taken || (() => false))
}
// Column key: /^[a-z][a-z0-9_]{0,47}$/ and not reserved.
function key(label, taken) {
  let s = fit(words(label, "_"), "_", 48)
  if (s && !/^[a-z]/.test(s)) s = fit("f_" + s, "_", 48)
  if (!s) s = "field"
  if (keyReserved.includes(s)) s = fit("field_" + s, "_", 48)
  return pick(s, "_", 48, taken || (() => false))
}
module.exports = { slug, key }
