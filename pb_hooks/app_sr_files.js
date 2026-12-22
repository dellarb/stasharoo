const a = require(__hooks + "/app_sr_auth.js")
const routes = require(__hooks + "/app_sr_routes.js")
const rows = require(__hooks + "/app_sr_rows.js")
const schema = require(__hooks + "/app_sr_schema.js")
const meta = require(__hooks + "/app_sr_file_meta.js"),
  archive = require(__hooks + "/app_sr_archive.js")
function canonical(path) {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 1024 ||
    /[\\%\x00-\x1f\x7f]/.test(path) ||
    path.startsWith("/") ||
    path.endsWith("/")
  )
    a.fail(422, "Invalid logical path")
  const parts = path.split("/")
  if (parts.length > 24 || parts.some((x) => !x || x === "." || x === ".." || x.length > 255 || x.trim() !== x))
    a.fail(422, "Invalid path segment")
  return path
}
function info(row) {
  return {
    id: row.id,
    path: row.getString("path"),
    description: row.getString("description"),
    folder: row.getBool("folder"),
    original_name: row.getString("original_name"),
    byte_size: row.getInt("byte_size"),
    mime_type: row.getString("mime_type"),
    sha256: row.getString("sha256"),
    created: row.getString("created"),
    updated: row.getString("updated"),
    _revision: row.getInt("revision"),
  }
}
function find(app, r, id) {
  const row = a.byId(app, a.backing(app, r).id, id)
  if (!row) a.fail(404, "File not found")
  return row
}
function byPath(app, r, path) {
  const row = a.first(app, a.backing(app, r).id, "path = {:p}", { p: canonical(path) })
  if (!row) a.fail(404, "File not found")
  return row
}
function parents(app, c, path) {
  const parts = path.split("/")
  parts.pop()
  let prefix = ""
  for (const part of parts) {
    prefix = prefix ? prefix + "/" + part : part
    const row = a.first(app, c.id, "path = {:p}", { p: prefix })
    if (!row || !row.getBool("folder")) a.fail(409, "Create parent folders first")
  }
}
function revision(row, b) {
  if (b._revision !== undefined && Number(b._revision) !== row.getInt("revision")) a.fail(409, "Revision conflict")
}
function list(e, app, p, r) {
  a.requirePerm(app, p, r, "read")
  const q = e.request.url.query(),
    search = q.get("q") || "",
    limit = Number(q.get("limit") || 100),
    page = Number(q.get("page") || 1)
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500 ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100000 ||
    search.length > 200
  )
    a.fail(422, "Invalid query")
  const result = a.list(
    app,
    a.backing(app, r).id,
    search ? "path ~ {:q}" : "id != ''",
    search ? { q: search } : {},
    "path",
    limit + 1,
    (page - 1) * limit,
  )
  return { files: result.slice(0, limit).map(info), has_more: result.length > limit, page, limit }
}
function clearShare(app, r, id) {
  const old = a.first(app, "sr_shares", "resource = {:r} && target = {:t}", { r: r.id, t: id })
  if (old) app.delete(old)
}
function mutate(e, app, p, r, op, b, upload) {
  const c = a.backing(app, r),
    actor = p.kind + ":" + p.id
  if (op === "create" || op === "folder") {
    a.requirePerm(app, p, r, "create")
    const path = canonical(b.path),
      folder = op === "folder"
    parents(app, c, path)
    if (a.first(app, c.id, "path = {:p}", { p: path })) a.fail(409, "Path already exists")
    const values = {
      path,
      folder,
      description: String(b.description || "").slice(0, 4000),
      revision: 1,
      created_by: actor,
      updated_by: actor,
    }
    if (!folder) {
      const f = upload.file
      require(__hooks + "/app_sr_admin.js").enforceGrowth(app, f.size)
      values.blob = f
      Object.assign(values, meta.checked(app, r, f, upload.sha256))
    }
    const row = a.save(app, c.id, values)
    a.event(app, p, r, folder ? "folder_created" : "file_created", row.id, { after: info(row) })
    return a.effective(app, p, r).includes("read") ? info(row) : { id: row.id, _revision: 1 }
  }
  const row = find(app, r, routes.path(e, "id"))
  revision(row, b)
  const old = info(row)
  if (op === "delete") {
    a.requirePerm(app, p, r, "delete")
    if (
      old.folder &&
      a
        .list(app, c.id, "path ~ {:q}", { q: old.path + "/" }, "", 0)
        .some((x) => x.getString("path").startsWith(old.path + "/"))
    )
      a.fail(409, "Delete folder contents first")
    clearShare(app, r, row.id)
    a.event(app, p, r, "file_deleted", row.id, { before: old })
    app.delete(row)
    return { id: row.id, deleted: true }
  }
  a.requirePerm(app, p, r, "update")
  const values = { revision: old._revision + 1, updated_by: actor }
  if (op === "replace") {
    if (old.folder) a.fail(422, "Cannot replace folder content")
    const f = upload.file
    require(__hooks + "/app_sr_admin.js").enforceGrowth(app, f.size)
    values.blob = f
    Object.assign(values, meta.checked(app, r, f, upload.sha256))
    clearShare(app, r, row.id)
  } else {
    if ("description" in b) values.description = String(b.description).slice(0, 4000)
    if ("path" in b && b.path !== old.path) {
      const next = canonical(b.path)
      parents(app, c, next)
      if (a.first(app, c.id, "path = {:p}", { p: next })) a.fail(409, "Path already exists")
      if (old.folder) {
        if (next.startsWith(old.path + "/")) a.fail(422, "Cannot move a folder into itself")
        const children = a
          .list(app, c.id, "path ~ {:q}", { q: old.path + "/" }, "", 1001)
          .filter((x) => x.getString("path").startsWith(old.path + "/"))
        if (children.length > 1000) a.fail(413, "Folder move exceeds limit")
        for (const child of children) {
          const to = canonical(next + child.getString("path").slice(old.path.length))
          if (a.first(app, c.id, "path = {:p}", { p: to })) a.fail(409, "Path collision")
          const before = info(child)
          a.save(app, c.id, { path: to, revision: before._revision + 1, updated_by: actor }, child)
          a.event(app, p, r, "file_moved", child.id, { before, after: info(child) })
        }
      }
      values.path = next
    }
  }
  a.save(app, c.id, values, row)
  a.event(app, p, r, op === "replace" ? "file_replaced" : "file_updated", row.id, { before: old, after: info(row) })
  return a.effective(app, p, r).includes("read") ? info(row) : { id: row.id, _revision: values.revision }
}
function fileRoute(e, op) {
  if (op === "list" || op === "get")
    return routes.read(e, (app, p) => {
      const r = routes.ref(e, app, p, "buckets")
      a.requirePerm(app, p, r, "read")
      return op === "list" ? list(e, app, p, r) : info(find(app, r, routes.path(e, "id")))
    })
  const save = (upload) =>
    routes.write(e, (app, p, b) => mutate(e, app, p, routes.ref(e, app, p, "buckets"), op, b, upload))
  if (op !== "create" && op !== "replace") return save()
  // Parse and hash before opening the transaction. Recheck permissions, limits
  // and quota inside mutate before saving the original multipart file.
  let upload
  try {
    const app = e.app,
      p = a.principal(e, app),
      r = routes.ref(e, app, p, "buckets")
    a.requirePerm(app, p, r, op === "create" ? "create" : "update")
    // PocketBase wraps the replay buffer inside the route body limiter.
    // Multipart parsing caches the form itself. Keep the limiter, skipping
    // only the duplicate replay copy on this single-pass path.
    const body = e.request.body,
      replay = body.readCloser
    if (replay && typeof replay.reread === "function" && replay.readCloser) body.readCloser = replay.readCloser
    e.request.parseMultipartForm(1048576)
    const files = e.findUploadedFiles("file")
    if (files.length !== 1) a.fail(422, "Exactly one file required")
    const file = files[0]
    meta.checkSize(app, r, file)
    upload = { file, sha256: meta.digest(file) }
  } catch (error) {
    return routes.response(e, () => {
      throw error
    })
  }
  return save(upload)
}
function download(e, app, row, stored, name, cache = 0) {
  if (!stored || !name) a.fail(404, "File not found")
  const fs = app.newFilesystem()
  try {
    const h = e.response.header()
    // Files whose type and tag were recorded at write time stream straight from storage; legacy rows are sniffed and hashed.
    const known =
        stored === row.getString("blob") &&
        row.getString("mime_type") &&
        (row.getString("etag") || row.getString("sha256")),
      bytes = known ? null : archive.stored(app, row, stored, 20971520),
      type = known ? row.getString("mime_type") : meta.mime(bytes),
      hash = known ? row.getString("etag") || row.getString("sha256") : archive.sha256(bytes),
      safe = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"].includes(type)
    h.set("Cache-Control", cache > 0 ? "public, max-age=" + cache : "private, no-store")
    h.set("X-Content-Type-Options", "nosniff")
    h.set("ETag", '"' + hash + '"')
    h.set("Content-Type", type)
    h.set("Content-Disposition", (safe ? "inline" : "attachment") + "; filename*=UTF-8''" + encodeURIComponent(name))
    h.set("Content-Security-Policy", "default-src 'none'; sandbox")
    if (!safe) e.request.url.rawQuery = (e.request.url.rawQuery ? e.request.url.rawQuery + "&" : "") + "download=1"
    return fs.serve(e.response, e.request, row.baseFilesPath() + "/" + stored, name)
  } finally {
    fs.close()
  }
}
function downloadRoute(e, byLogicalPath = false) {
  try {
    const app = e.app,
      p = a.principal(e, app),
      r = routes.ref(e, app, p, "buckets")
    a.requirePerm(app, p, r, "read")
    const row = byLogicalPath ? byPath(app, r, routes.path(e, "path")) : find(app, r, routes.path(e, "id"))
    if (row.getBool("folder")) a.fail(404, "File not found")
    return download(
      e,
      app,
      row,
      row.getString("blob"),
      row.getString("original_name") || row.getString("path").split("/").pop(),
    )
  } catch (err) {
    if (e.written()) return
    return e.json(err.status || 404, { error: err.status ? err.message : "File not available" })
  }
}
function attachment(e, op) {
  if (op === "download") {
    try {
      const app = e.app,
        p = a.principal(e, app),
        r = routes.ref(e, app, p, "tables")
      a.requirePerm(app, p, r, "read")
      const d = schema.columns(r).find((c) => c.key === routes.path(e, "field") && c.type === "file")
      if (!d) a.fail(404, "Attachment field not found")
      const row = rows.rowBy(app, r, routes.path(e, "id")),
        file = routes.path(e, "file")
      if (!row.getStringSlice(d.key).includes(file)) a.fail(404, "Attachment not found")
      return download(e, app, row, file, file)
    } catch (err) {
      if (e.written()) return
      return e.json(err.status || 404, { error: err.status ? err.message : "Attachment not available" })
    }
  }
  return routes.write(e, (app, p, b) => {
    const r = routes.ref(e, app, p, "tables")
    a.requirePerm(app, p, r, "update")
    const d = schema.columns(r).find((c) => c.key === routes.path(e, "field") && c.type === "file")
    if (!d) a.fail(404, "Attachment field not found")
    const row = rows.rowBy(app, r, routes.path(e, "id"))
    revision(row, b)
    const before = row.getStringSlice(d.key)
    if (op === "delete") {
      const f = routes.path(e, "file")
      if (!before.includes(f)) a.fail(404, "Attachment not found")
      row.set(d.key + "-", f)
    } else {
      const fs = e.findUploadedFiles("file")
      if (
        !fs.length ||
        fs.length > d.max_files ||
        fs.some((f) => f.size > Math.min(d.max_size, require(__hooks + "/app_sr_admin.js").uploadLimit(app)))
      )
        a.fail(422, "Invalid files")
      require(__hooks + "/app_sr_admin.js").enforceGrowth(
        app,
        fs.reduce((n, f) => n + f.size, 0),
      )
      row.set(b.operation === "append" ? d.key + "+" : d.key, fs)
    }
    const rev = row.getInt("revision") + 1
    row.set("revision", rev)
    row.set("updated_by", p.kind + ":" + p.id)
    app.save(row)
    a.event(app, p, r, "attachments_changed", row.id, {
      field: d.id,
      before_count: before.length,
      after_count: row.getStringSlice(d.key).length,
      revision: rev,
    })
    return a.effective(app, p, r).includes("read") ? rows.snapshot(r, row) : { id: row.id, _revision: rev }
  })
}
module.exports = { canonical, info, find, byPath, list, fileRoute, download, downloadRoute, attachment, clearShare }
