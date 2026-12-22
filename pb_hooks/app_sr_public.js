const a = require(__hooks + "/app_sr_auth.js"),
  rts = require(__hooks + "/app_sr_routes.js"),
  rows = require(__hooks + "/app_sr_rows.js"),
  schema = require(__hooks + "/app_sr_schema.js"),
  files = require(__hooks + "/app_sr_files.js")
function headers(e) {
  const h = e.response.header()
  h.set("Cache-Control", "private, no-store")
  h.set("Referrer-Policy", "no-referrer")
  h.set("X-Robots-Tag", "noindex, nofollow")
  h.set("X-Content-Type-Options", "nosniff")
}
function lookup(app, kind, ref) {
  const r = a.first(app, "sr_resources", "kind = {:k} && (id = {:r} || slug = {:r}) && trashed_at = ''", {
    k: kind,
    r: ref,
  })
  if (!r) a.fail(404, "Not found")
  return r
}
function publicResource(app, kind, ref, listing = false) {
  const r = lookup(app, kind, ref)
  if (!r.getBool("public_read") || (listing && !r.getBool("public_list"))) a.fail(404, "Not found")
  return r
}
function publication(e) {
  return rts.write(e, (app, p, b) => {
    const r = rts.ref(e, app, p)
    a.requirePerm(app, p, r, "read", "control_access")
    if (
      b.confirm !== r.getString("slug") ||
      typeof b.public_read !== "boolean" ||
      ("public_list" in b && typeof b.public_list !== "boolean")
    )
      a.fail(422, "Confirm publication with slug and explicit boolean flags")
    if (b.public_list && (r.getString("kind") !== "buckets" || !b.public_read))
      a.fail(422, "Listing requires public bucket downloads")
    const before = { public_read: r.getBool("public_read"), public_list: r.getBool("public_list") }
    const cache = b.public_cache_seconds === undefined ? r.getInt("public_cache_seconds") : b.public_cache_seconds
    if (!Number.isSafeInteger(cache) || cache < 0 || cache > 86400) a.fail(422, "Invalid public cache age")
    const after = {
      public_read: b.public_read,
      public_list: b.public_read && r.getString("kind") === "buckets" && b.public_list === true,
      public_cache_seconds: b.public_read ? cache : 0,
    }
    a.save(app, "sr_resources", after, r)
    a.event(app, p, r, "publication_changed", "", { before, after })
    return after
  })
}
function safeColumn(c) {
  const out = { id: c.id, key: c.key, label: c.label, type: c.type, required: c.required }
  if (c.values) out.values = c.values
  return out
}
function safeRow(r, row) {
  const out = { id: row.id }
  for (const c of schema.columns(r)) {
    out[c.key] = c.type === "file" ? row.getStringSlice(c.key) : rows.val(row, c)
  }
  return out
}
function page(e) {
  const q = e.request.url.query(),
    limit = Number(q.get("limit") || 50),
    page = Number(q.get("page") || 1)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(page) || page < 1 || page > 10000)
    a.fail(422, "Invalid page")
  return { limit, page }
}
function publicTable(e, op) {
  return rts.response(e, () => {
    headers(e)
    const app = e.app,
      r = publicResource(app, "tables", rts.path(e, "ref"))
    if (op === "schema") return { columns: schema.columns(r).map(safeColumn) }
    if (op === "row") return safeRow(r, rows.rowBy(app, r, rts.path(e, "id")))
    return require(__hooks + "/app_sr_query.js").query(e, app, null, r, true)
  })
}
function listBucket(e, app, r) {
  const pg = page(e),
    result = a.list(app, a.backing(app, r).id, "id != ''", {}, "path", pg.limit + 1, (pg.page - 1) * pg.limit)
  return {
    ...pg,
    has_more: result.length > pg.limit,
    files: result
      .slice(0, pg.limit)
      .map((row) => ({
        id: row.id,
        path: row.getString("path"),
        folder: row.getBool("folder"),
        byte_size: row.getInt("byte_size"),
      })),
  }
}
function publicList(e) {
  return rts.response(e, () => {
    headers(e)
    return listBucket(e, e.app, publicResource(e.app, "buckets", rts.path(e, "ref"), true))
  })
}
function attachment(app, r, id, field, file) {
  const d = schema.columns(r).find((c) => c.key === field && c.type === "file")
  if (!d) a.fail(404, "Not found")
  const row = rows.rowBy(app, r, id)
  if (!row.getStringSlice(d.key).includes(file)) a.fail(404, "Not found")
  return { row, file, target: "att:" + $security.sha256(JSON.stringify([id, d.id, file])).slice(0, 32) }
}
function target(e, app, r, b) {
  if (r.getString("kind") === "buckets") {
    if (!b.file_id) return { target: "bucket", suffix: "" }
    const row = files.find(app, r, b.file_id)
    if (row.getBool("folder")) a.fail(422, "Select a file or whole bucket")
    return { target: row.id, suffix: "/file" }
  }
  if (!b.record_id || !b.field || !b.file_id) a.fail(422, "Specify a record, field and attachment")
  const t = attachment(app, r, b.record_id, b.field, b.file_id)
  return {
    target: t.target,
    suffix: "/attachments/" + [b.record_id, b.field, b.file_id].map(encodeURIComponent).join("/"),
  }
}
function links(e, op) {
  return rts.write(e, (app, p, b) => {
    const r = rts.ref(e, app, p)
    a.requirePerm(app, p, r, "read", "control_access")
    const t = target(e, app, r, b),
      old = a.first(app, "sr_shares", "resource = {:r} && target = {:t}", { r: r.id, t: t.target })
    if (op === "delete") {
      if (old) app.delete(old)
      a.event(app, p, r, "share_revoked", "", { target: t.target })
      return { revoked: true }
    }
    const expiry = b.expires || ""
    if (expiry && (!Number.isFinite(Date.parse(expiry)) || Date.parse(expiry) <= Date.now()))
      a.fail(422, "Invalid expiry")
    const token = a.secret()
    a.save(
      app,
      "sr_shares",
      {
        resource: r.id,
        target: t.target,
        digest: $security.sha256(token),
        expires: expiry ? new Date(expiry).toISOString() : "",
      },
      old,
    )
    a.event(app, p, r, "share_issued", "", { target: t.target, expires: expiry })
    return { url: "/share/" + token + t.suffix, expires: expiry }
  })
}
function share(e) {
  const app = e.app,
    token = rts.path(e, "token")
  if (!/^[a-f0-9]{64}$/.test(token)) a.fail(404, "Not found")
  const s = a.first(app, "sr_shares", "digest = {:d}", { d: $security.sha256(token) }),
    r = s && a.byId(app, "sr_resources", s.getString("resource"))
  if (
    !s ||
    !r ||
    r.getString("trashed_at") ||
    (s.getString("expires") && Date.parse(s.getString("expires")) <= Date.now())
  )
    a.fail(404, "Not found")
  return { r, target: s.getString("target") }
}
function sharedList(e) {
  return rts.response(e, () => {
    headers(e)
    const { r, target } = share(e)
    if (r.getString("kind") !== "buckets" || target !== "bucket") a.fail(404, "Not found")
    return listBucket(e, e.app, r)
  })
}
function content(e, mode) {
  try {
    headers(e)
    const app = e.app
    let r, row, stored, name
    if (mode === "public-attachment") {
      r = publicResource(app, "tables", rts.path(e, "ref"))
      const t = attachment(app, r, rts.path(e, "id"), rts.path(e, "field"), rts.path(e, "file"))
      row = t.row
      stored = t.file
      name = t.file
    } else if (mode === "share-attachment") {
      const sh = share(e)
      r = sh.r
      if (r.getString("kind") !== "tables") a.fail(404, "Not found")
      const t = attachment(app, r, rts.path(e, "id"), rts.path(e, "field"), rts.path(e, "file"))
      if (t.target !== sh.target) a.fail(404, "Not found")
      row = t.row
      stored = t.file
      name = t.file
    } else {
      if (mode === "public-id" || mode === "public-path") {
        r = publicResource(app, "buckets", rts.path(e, "ref"))
        row = mode === "public-path" ? files.byPath(app, r, rts.path(e, "path")) : files.find(app, r, rts.path(e, "id"))
      } else {
        const sh = share(e)
        r = sh.r
        if (r.getString("kind") !== "buckets") a.fail(404, "Not found")
        if (mode === "share-file") {
          if (sh.target === "bucket") a.fail(404, "Not found")
          row = files.find(app, r, sh.target)
        } else {
          if (sh.target !== "bucket") a.fail(404, "Not found")
          row = files.find(app, r, rts.path(e, "id"))
        }
      }
      if (row.getBool("folder")) a.fail(404, "Not found")
      stored = row.getString("blob")
      name = row.getString("original_name") || row.getString("path").split("/").pop()
    }
    return files.download(e, app, row, stored, name, mode.startsWith("public-") ? r.getInt("public_cache_seconds") : 0)
  } catch (err) {
    return e.json(err.status || 404, { error: "Not found" })
  }
}
module.exports = { publication, publicTable, publicList, links, sharedList, content }
