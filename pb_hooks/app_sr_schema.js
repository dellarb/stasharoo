const a = require(__hooks + "/app_sr_auth.js")
const sl = require(__hooks + "/app_sr_slug.js")
const reserved = [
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
// Literals in PocketBase filter expressions; refused for new columns only.
const literals = ["null", "true", "false"]
const types = {
  text: "text",
  long_text: "text",
  integer: "number",
  decimal: "number",
  boolean: "bool",
  date: "date",
  datetime: "date",
  email: "email",
  url: "url",
  single_select: "select",
  multiple_select: "select",
  json: "json",
  file: "file",
}
function columns(r) {
  return a.json(r, "columns", [])
}
function parse(c, old) {
  if (
    !c ||
    typeof c !== "object" ||
    typeof c.key !== "string" ||
    !/^[a-z][a-z0-9_]{0,47}$/.test(c.key) ||
    reserved.includes(c.key) ||
    (!old && literals.includes(c.key)) ||
    !Object.prototype.hasOwnProperty.call(types, c.type)
  )
    a.fail(422, "Invalid column")
  const d = {
    id: old ? old.id : a.secret().slice(0, 16),
    key: c.key,
    label: String(c.label || c.key).slice(0, 200),
    type: c.type,
    required: c.required === true,
    unique: c.unique === true,
    indexed: c.indexed === true,
  }
  if (c.generated) {
    if (
      !["increment", "uuid"].includes(c.generated) ||
      (c.generated === "increment" && c.type !== "integer") ||
      (c.generated === "uuid" && c.type !== "text")
    )
      a.fail(422, "Invalid generated column")
    d.generated = c.generated
    d.unique = true
  }
  if (["single_select", "multiple_select"].includes(c.type)) {
    if (
      !Array.isArray(c.values) ||
      !c.values.length ||
      c.values.length > 100 ||
      c.values.some((v) => typeof v !== "string" || !v || v.length > 200) ||
      new Set(c.values).size !== c.values.length
    )
      a.fail(422, "Invalid choices")
    d.values = c.values
  }
  if (c.min !== undefined || c.max !== undefined) {
    for (const k of ["min", "max"])
      if (c[k] !== undefined) {
        if (typeof c[k] !== "number" || !Number.isFinite(c[k])) a.fail(422, "Invalid bounds")
        d[k] = c[k]
      }
    if (d.min !== undefined && d.max !== undefined && d.min > d.max) a.fail(422, "Invalid bounds")
  }
  if (c.type === "file") {
    d.max_size = Math.min(Number(c.max_size) || 5242880, 20971520)
    d.max_files = Math.min(Number(c.max_files) || 1, 10)
    if (!Number.isInteger(d.max_files) || d.max_files < 1 || !Number.isInteger(d.max_size) || d.max_size < 1)
      a.fail(422, "Invalid file limits")
    d.mime_types = Array.isArray(c.mime_types) ? c.mime_types : []
  }
  if (d.unique && !["text", "long_text", "integer", "decimal", "email", "url", "date", "datetime"].includes(d.type))
    a.fail(422, "Uniqueness unsupported for this type")
  if (d.indexed && ["file", "json", "multiple_select"].includes(d.type)) a.fail(422, "Index unsupported for this type")
  if ("default" in c) {
    if (d.generated || d.type === "file") a.fail(422, "Invalid default")
    d.default = c.default
  }
  return d
}
function native(c) {
  const f = { name: c.key, type: types[c.type], required: c.required }
  if (f.type === "text") {
    f.max = c.max === undefined ? 65536 : c.max
    if (c.min !== undefined) f.min = c.min
  }
  if (f.type === "number") {
    f.onlyInt = c.type === "integer"
    if (c.min !== undefined) f.min = c.min
    if (c.max !== undefined) f.max = c.max
  }
  if (f.type === "select") {
    f.values = c.values
    f.maxSelect = c.type === "single_select" ? 1 : c.values.length
  }
  if (f.type === "json") f.maxSize = 262144
  if (f.type === "file") {
    f.protected = true
    f.maxSize = c.max_size
    f.maxSelect = c.max_files
    f.mimeTypes = c.mime_types
  }
  return f
}
function indexes(c, defs) {
  for (const d of defs) if (d.unique || d.indexed) c.addIndex("idx_" + c.name + "_" + d.id, d.unique, d.key, "")
}
function create(app, p, kind, b) {
  a.provision(p, kind)
  if (b.slug === undefined || b.slug === null || b.slug === "")
    b = Object.assign({}, b, {
      slug:
        typeof b.name === "string"
          ? sl.slug(
              b.name,
              kind === "buckets" ? "bucket" : "table",
              (x) => !!a.first(app, "sr_resources", "kind = {:k} && slug = {:s}", { k: kind, s: x }),
            )
          : "",
    })
  if (
    typeof b.slug !== "string" ||
    !/^[a-z][a-z0-9-]{1,63}$/.test(b.slug) ||
    /^[a-z0-9]{15}$/.test(b.slug) ||
    ["by-id", "new", "bulk", "schema"].includes(b.slug)
  )
    a.fail(422, "Invalid slug")
  if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) a.fail(422, "Invalid resource name")
  if (a.first(app, "sr_resources", "kind = {:k} && slug = {:s}", { k: kind, s: b.slug }))
    a.fail(409, "Slug already in use")
  const who = a.owner(app, p.admin && b.owner ? b.owner : p.manager)
  require(__hooks + "/app_sr_admin.js").enforceCreate(app, kind, who)
  const taken = new Set(),
    defs =
      kind === "tables"
        ? (b.columns || []).map((c) => {
            if (c && typeof c === "object" && (c.key === undefined || c.key === null || c.key === "")) {
              c = Object.assign({}, c, { key: sl.key(c.label, (k) => taken.has(k)) })
            }
            const d = parse(c)
            taken.add(d.key)
            return d
          })
        : []
  if (defs.length > 100 || new Set(defs.map((x) => x.key)).size !== defs.length)
    a.fail(422, "Invalid or duplicate columns")
  const common = [
    { name: "created", type: "autodate", onCreate: true },
    { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    { name: "revision", type: "number", onlyInt: true },
    { name: "created_by", type: "text", max: 64 },
    { name: "updated_by", type: "text", max: 64 },
  ]
  const files = [
    { name: "path", type: "text", required: true, max: 1024 },
    { name: "description", type: "text", max: 4000 },
    { name: "folder", type: "bool" },
    { name: "blob", type: "file", protected: true, maxSelect: 1, maxSize: 1073741824 },
    { name: "original_name", type: "text", max: 255 },
    { name: "byte_size", type: "number", onlyInt: true },
    { name: "mime_type", type: "text", max: 100 },
    { name: "sha256", type: "text", max: 64 },
    { name: "etag", type: "text", max: 80 },
    { name: "s3_meta", type: "json", maxSize: 16384 },
  ]
  const coll = new Collection({
    name: "sr_data_" + a.secret().slice(0, 24),
    type: "base",
    fields: common.concat(kind === "tables" ? defs.map(native) : files),
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
  })
  indexes(coll, defs)
  if (kind === "buckets") coll.addIndex("idx_" + coll.name + "_path", true, "path", "")
  app.save(coll)
  const r = a.save(app, "sr_resources", {
    kind,
    slug: b.slug,
    label: b.name,
    description: String(b.description || ""),
    owner: who,
    backing: coll.id,
    columns: defs,
    schema_revision: 1,
    file_config:
      kind === "buckets" && b.file_config ? require(__hooks + "/app_sr_file_meta.js").parse(b.file_config) : {},
  })
  if (p.kind === "key" && !p.admin)
    a.grant(
      app,
      r,
      "key",
      p.id,
      a.ALL.filter((x) => x !== "delete_resource"),
    )
  a.event(app, p, r, "resource_created", "", { columns: defs })
  return r
}
function add(app, p, r, b) {
  a.requirePerm(app, p, r, "manage_structure")
  const defs = columns(r),
    retired = (k) => !!a.first(app, "sr_counters", "counter_key = {:k}", { k: "retired:" + r.id + ":" + k })
  if (b && typeof b === "object" && (b.key === undefined || b.key === null || b.key === ""))
    b = Object.assign({}, b, { key: sl.key(b.label, (k) => retired(k) || defs.some((x) => x.key === k)) })
  const d = parse(b)
  if (
    a.first(app, "sr_counters", "counter_key = {:k}", { k: "retired:" + r.id + ":" + d.key }) ||
    defs.length >= 100 ||
    defs.some((x) => x.key === d.key)
  )
    a.fail(409, "Duplicate or too many columns")
  // Required/generated/default changes on populated tables need a validated backfill.
  const c = a.backing(app, r)
  if ((d.required || d.generated || d.unique || "default" in d) && a.list(app, c.id, "id != ''", {}, "", 1).length)
    a.fail(409, "Adding this column to a populated table requires a validated backfill")
  const constructors = {
    text: TextField,
    number: NumberField,
    bool: BoolField,
    date: DateField,
    email: EmailField,
    url: URLField,
    select: SelectField,
    json: JSONField,
    file: FileField,
  }
  const f = native(d)
  c.fields.add(new constructors[f.type](f))
  indexes(c, [d])
  app.save(c)
  a.save(app, "sr_resources", { columns: defs.concat([d]), schema_revision: r.getInt("schema_revision") + 1 }, r)
  a.event(app, p, r, "column_added", "", { column: d })
  return d
}
module.exports = { columns, create, add, parse, native }
