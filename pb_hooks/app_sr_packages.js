const a = require(__hooks + "/app_sr_auth.js"),
  s = require(__hooks + "/app_sr_schema.js"),
  rows = require(__hooks + "/app_sr_rows.js"),
  rt = require(__hooks + "/app_sr_routes.js"),
  z = require(__hooks + "/app_sr_archive.js"),
  files = require(__hooks + "/app_sr_files.js"),
  admin = require(__hooks + "/app_sr_admin.js")
const MAX_RECORDS = 5000
function error(e, err) {
  if (e.written()) return
  return e.json(err.status || 422, { error: err.status ? err.message : "Archive operation failed" })
}
function build(app, p, r, bucketOnly = false) {
  a.requirePerm(app, p, r, "read")
  const kind = r.getString("kind"),
    defs = s.columns(r),
    entries = Object.create(null),
    records = [],
    c = a.backing(app, r),
    data = a.list(app, c.id, "id != ''", {}, "id", MAX_RECORDS + 1)
  if (data.length > MAX_RECORDS) a.fail(413, "Package limited to " + MAX_RECORDS + " records")
  let total = 0,
    fileCount = 0
  function content(row, file, name) {
    const b = z.stored(app, row, file, z.MAX_ARCHIVE)
    if ((total += b.length) > z.MAX_ARCHIVE || ++fileCount > 900) a.fail(413, "Archive content exceeds safe limit")
    const entry = "files/" + String(fileCount).padStart(6, "0")
    entries[entry] = b
    return { entry, name: String(name), size: b.length, sha256: z.sha256(b) }
  }
  for (const row of data) {
    if (kind === "tables") {
      const data = rows.dataOnly(r, row),
        attachments = {}
      for (const col of defs.filter((x) => x.type === "file")) {
        const names = row.getStringSlice(col.key)
        if (names.length) attachments[col.key] = names.map((n) => content(row, n, n))
      }
      records.push({ data, attachments })
    } else {
      const info = files.info(row)
      if (bucketOnly) {
        const entry = files.canonical(info.path) + (info.folder ? "/" : "")
        if (Object.prototype.hasOwnProperty.call(entries, entry)) a.fail(409, "Duplicate archive path")
        const b = info.folder ? new Uint8Array(0) : z.stored(app, row, row.getString("blob"), z.MAX_ARCHIVE)
        if ((total += b.length) > z.MAX_ARCHIVE) a.fail(413, "Archive too large")
        entries[entry] = b
      } else
        records.push({
          path: info.path,
          folder: info.folder,
          description: info.description,
          file: info.folder
            ? null
            : content(row, row.getString("blob"), info.original_name || info.path.split("/").pop()),
        })
    }
  }
  if (bucketOnly) return { entries }
  const manifest = {
    format: "stasharoo-resource",
    version: 1,
    kind,
    name: r.getString("label"),
    description: r.getString("description"),
    columns: defs,
    file_config: kind === "buckets" ? a.json(r, "file_config", {}) : {},
    records,
  }
  entries["manifest.json"] = z.utf8(JSON.stringify(manifest))
  return { manifest, entries }
}
function unpack(entries) {
  if (!entries["manifest.json"]) a.fail(422, "Missing manifest")
  let m
  try {
    m = JSON.parse(z.text(entries["manifest.json"]))
  } catch {
    a.fail(422, "Invalid manifest")
  }
  if (
    !m ||
    m.format !== "stasharoo-resource" ||
    m.version !== 1 ||
    !["tables", "buckets"].includes(m.kind) ||
    !Array.isArray(m.records) ||
    m.records.length > MAX_RECORDS ||
    !Array.isArray(m.columns) ||
    m.columns.length > 100
  )
    a.fail(422, "Unsupported resource package")
  const used = new Set(["manifest.json"])
  function file(f) {
    if (
      !f ||
      typeof f.entry !== "string" ||
      !/^files\/\d{6}$/.test(f.entry) ||
      used.has(f.entry) ||
      !Object.prototype.hasOwnProperty.call(entries, f.entry) ||
      typeof f.name !== "string" ||
      !f.name ||
      f.name.length > 255 ||
      /[\\/\x00-\x1f\x7f]/.test(f.name)
    )
      a.fail(422, "Invalid file reference")
    const b = entries[f.entry]
    if (f.size !== b.length || f.sha256 !== z.sha256(b)) a.fail(422, "File checksum mismatch")
    used.add(f.entry)
  }
  if (m.kind === "tables") {
    const defs = m.columns.map((c) => s.parse(c))
    if (new Set(defs.map((x) => x.key)).size !== defs.length) a.fail(422, "Duplicate columns")
    for (const record of m.records) {
      if (
        !record ||
        !record.data ||
        typeof record.data !== "object" ||
        Array.isArray(record.data) ||
        !record.attachments ||
        typeof record.attachments !== "object" ||
        Array.isArray(record.attachments)
      )
        a.fail(422, "Invalid row")
      for (const k of Object.keys(record.data)) {
        const c = defs.find((x) => x.key === k)
        if (!c || c.type === "file") a.fail(422, "Unknown data column")
      }
      for (const k of Object.keys(record.attachments)) {
        const c = defs.find((x) => x.key === k && x.type === "file"),
          f = record.attachments[k]
        if (!c || !Array.isArray(f) || f.length > c.max_files) a.fail(422, "Invalid attachment field")
        for (const item of f) {
          file(item)
          if (item.size > c.max_size) a.fail(413, "Attachment exceeds column limit")
        }
      }
    }
  } else {
    if (m.columns.length) a.fail(422, "Bucket package cannot have columns")
    const paths = new Map()
    for (const r of m.records) {
      if (!r || typeof r.folder !== "boolean") a.fail(422, "Invalid bucket item")
      const path = files.canonical(r.path)
      if (paths.has(path)) a.fail(422, "Duplicate logical path")
      paths.set(path, r.folder)
      if (!r.folder) file(r.file)
      else if (r.file !== null) a.fail(422, "Folder cannot contain bytes")
    }
    for (const path of paths.keys()) {
      const parts = path.split("/")
      parts.pop()
      let prefix = ""
      for (const part of parts) {
        prefix = prefix ? prefix + "/" + part : part
        if (paths.get(prefix) !== true) a.fail(422, "Missing parent folder")
      }
    }
  }
  if (Object.keys(entries).some((k) => !used.has(k))) a.fail(422, "Unexpected archive entries")
  return m
}
function materialize(app, p, m, entries, b) {
  // Full archive was validated before collection creation; native validators
  // and resource creation happen in one DB transaction. Native file cleanup
  // under rollback still requires target-runtime acceptance tests.
  const r = s.create(app, p, m.kind, {
      slug: b.slug || undefined,
      name: b.name || m.name,
      description: m.description || "",
      columns: m.columns,
      file_config: m.file_config,
    }),
    c = a.backing(app, r),
    defs = s.columns(r),
    actor = p.kind + ":" + p.id,
    maxima = {}
  let total = 0
  for (const key of Object.keys(entries)) total += entries[key].length
  admin.enforceGrowth(app, total)
  function file(f) {
    const bytes = entries[f.entry]
    if (bytes.length > admin.uploadLimit(app)) a.fail(413, "File exceeds upload limit")
    return $filesystem.fileFromBytes(Array.from(bytes), f.name)
  }
  for (const item of m.records) {
    const row = new Record(c)
    row.set("revision", 1)
    row.set("created_by", actor)
    row.set("updated_by", actor)
    if (m.kind === "tables") {
      for (const d of defs) {
        if (d.type === "file") {
          if (item.attachments[d.key]) row.set(d.key, item.attachments[d.key].map(file))
          continue
        }
        const v = item.data[d.key]
        if (v !== undefined) row.set(d.key, v)
        if (d.generated === "increment") {
          if (!Number.isSafeInteger(v) || v < 1) a.fail(422, "Invalid generated sequence")
          maxima[d.id] = Math.max(maxima[d.id] || 0, v)
        }
        if (
          d.generated === "uuid" &&
          (typeof v !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v))
        )
          a.fail(422, "Invalid generated UUID")
      }
    } else {
      row.set("path", item.path)
      row.set("folder", item.folder)
      row.set("description", String(item.description || "").slice(0, 4000))
      if (!item.folder) {
        const f = file(item.file)
        row.set("blob", f)
        const m = require(__hooks + "/app_sr_file_meta.js").checked(app, r, f)
        for (const k of Object.keys(m)) row.set(k, m[k])
      }
    }
    app.save(row)
  }
  for (const id of Object.keys(maxima))
    a.save(app, "sr_counters", { counter_key: "sequence:" + r.id + ":" + id, value: maxima[id] })
  a.event(app, p, r, "package_imported", "", { records: m.records.length })
  return a.describe(app, p, r)
}
function route(e, op) {
  if (op === "export" || op === "bucketZip") {
    try {
      let payload, name
      e.app.runInTransaction((app) => {
        const p = a.principal(e, app),
          r = rt.ref(e, app, p, op === "bucketZip" ? "buckets" : rt.kind(e))
        payload = z.encode(build(app, p, r, op === "bucketZip").entries)
        name = r.getString("slug") + ".zip"
      })
      return z.send(e, payload, name)
    } catch (err) {
      return error(e, err)
    }
  }
  if (op === "clone")
    return rt.write(e, (app, p, b) => {
      const source = rt.ref(e, app, p),
        pack = build(app, p, source)
      unpack(pack.entries)
      if (!b.slug && !b.name) b = Object.assign({}, b, { name: source.getString("label") + " copy" })
      return materialize(app, p, pack.manifest, pack.entries, b)
    })
  return rt.write(
    e,
    (app, p, b, pack) => materialize(app, p, pack.m, pack.entries, b),
    () => {
      const entries = z.decode(z.upload(e))
      return { entries, m: unpack(entries) }
    },
  )
}
module.exports = { build, unpack, materialize, route }
