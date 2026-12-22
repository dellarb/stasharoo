// Shared authorisation. All backing and metadata collections are superuser-only.
const lib = require(__hooks + "/core_lib.js")
const roles = require(__hooks + "/core_roles.js")
const features = require(__hooks + "/core_permissions.js")
const ALL = ["read", "create", "update", "delete", "manage_structure", "control_access", "delete_resource"]
function fail(status, message) {
  throw lib.HttpError(status, message)
}
function json(r, k, fallback) {
  const s = r.getString(k)
  return s ? JSON.parse(s) : fallback
}
function list(app, c, filter, params = {}, sort = "", limit = 0, offset = 0) {
  return app.findRecordsByFilter(c, filter, sort, limit, offset, params)
}
function first(app, c, filter, params) {
  return list(app, c, filter, params, "", 1)[0] || null
}
function byId(app, c, id) {
  return first(app, c, "id = {:id}", { id: String(id) })
}
function save(app, c, values, r) {
  r = r || new Record(app.findCollectionByNameOrId(c))
  for (const k of Object.keys(values)) r.set(k, values[k])
  app.save(r)
  return r
}
function permissions(v) {
  if (!Array.isArray(v) || v.some((x) => !ALL.includes(x))) fail(422, "Unknown permission")
  return [...new Set(v)]
}
function secret() {
  return $security.randomStringWithAlphabet(64, "0123456789abcdef")
}
// Recoverable secrets (S3 signing keys, webhook bearer tokens) are sealed with the settings encryption key
// when one is configured, so a copy of the database alone does not reveal them.
const SEALED = "enc1:"
function sealKey() {
  const name = $app.encryptionEnv(),
    key = name ? String($os.getenv(name)) : ""
  return key.length === 32 ? key : ""
}
function seal(value) {
  const key = sealKey()
  return value && key ? SEALED + $security.encrypt(value, key) : value
}
function unseal(value) {
  if (!value.startsWith(SEALED)) return value
  try {
    return toString($security.decrypt(value.slice(SEALED.length), sealKey()))
  } catch (x) {
    return ""
  }
}
function touch(app, k) {
  if (k.getString("last_used") && Date.now() - Date.parse(k.getString("last_used")) <= 60000) return
  try {
    save(app, "sr_keys", { last_used: new Date().toISOString() }, k)
  } catch (x) {}
}
function principal(e, app = e.app) {
  const header = String(e.request.header.get("X-Stasharoo-Key") || e.request.header.get("Authorization") || "")
  const token = header.replace(/^Bearer\s+/i, "")
  if (token.startsWith("srk_")) {
    const match = /^srk_([a-z0-9]{15})\.([a-f0-9]{64})$/.exec(token)
    if (!match) fail(401, "Invalid API key")
    const k = byId(app, "sr_keys", match[1])
    if (
      !k ||
      !k.getBool("enabled") ||
      (k.getString("expires") && Date.parse(k.getString("expires")) <= Date.now()) ||
      !$security.equal(k.getString("digest"), $security.sha256(match[2]))
    )
      fail(401, "Invalid API key")
    touch(app, k)
    return {
      kind: "key",
      id: k.id,
      admin: k.getBool("administrator"),
      manager: k.getString("manager"),
      global: json(k, "global_grants", {}),
      provision: json(k, "provision", []),
    }
  }
  if (!e.auth || e.auth.collection().name !== "users") fail(401, "Authentication required")
  const u = lib.liveUser(app, e.auth.id)
  if (!roles.isLive(u) || !roles.isKnown(u.getString("role"))) fail(401, "Account inactive")
  return {
    kind: "user",
    id: u.id,
    admin: roles.isAdmin(u),
    manager: u.id,
    global: {},
    provision: ["tables.create", "buckets.create", "keys.create"].filter((key) =>
      features.hasPermission({ app, auth: u }, key),
    ),
  }
}
function effective(app, p, r) {
  if (p.admin || (p.kind === "user" && r.getString("owner") === p.id)) return ALL.slice()
  const g = first(app, "sr_grants", "resource = {:r} && principal_kind = {:k} && principal_id = {:p}", {
    r: r.id,
    k: p.kind,
    p: p.id,
  })
  return [...new Set((p.global[r.getString("kind")] || []).concat(g ? json(g, "permissions", []) : []))].filter((x) =>
    ALL.includes(x),
  )
}
function requirePerm(app, p, r, ...wanted) {
  const have = effective(app, p, r)
  if (!have.length) fail(404, "Resource not found")
  if (wanted.some((x) => !have.includes(x))) fail(403, "Permission required: " + wanted.join(", "))
  return have
}
function humanOwner(p, r) {
  return p.admin || (p.kind === "user" && p.id === r.getString("owner"))
}
function resource(app, p, kind, ref, trashed = false) {
  const r = first(app, "sr_resources", "kind = {:k} && (id = {:r} || slug = {:r})", { k: kind, r: ref })
  if (!r || (!trashed && r.getString("trashed_at"))) fail(404, "Resource not found")
  requirePerm(app, p, r)
  return r
}
function provision(p, kind) {
  if (!p.admin && !p.provision.includes(kind + ".create")) fail(403, "Creation not permitted")
}
function owner(app, id) {
  const u = lib.liveUser(app, id)
  if (!roles.isLive(u)) fail(422, "An active human owner is required")
  return u.id
}
function grant(app, r, kind, id, perms) {
  const old = first(app, "sr_grants", "resource = {:r} && principal_kind = {:k} && principal_id = {:p}", {
    r: r.id,
    k: kind,
    p: id,
  })
  if (!perms.length) {
    if (old) app.delete(old)
    return
  }
  save(app, "sr_grants", { resource: r.id, principal_kind: kind, principal_id: id, permissions: perms }, old)
}
function backing(app, r) {
  const c = app.findCollectionByNameOrId(r.getString("backing"))
  if (c.type !== "base" || !/^sr_data_[a-f0-9]{24}$/.test(c.name)) fail(500, "Resource mapping invalid")
  return c
}
function counter(app, k) {
  const r = first(app, "sr_counters", "counter_key = {:k}", { k })
  const value = (r ? r.getInt("value") : 0) + 1
  if (!Number.isSafeInteger(value)) fail(409, "Counter exhausted")
  save(app, "sr_counters", { counter_key: k, value }, r)
  return value
}
function event(app, p, r, operation, record_id, delta, batch = "") {
  return save(app, "sr_events", {
    resource: r.id,
    actor: p.kind + ":" + p.id,
    operation,
    record_id: record_id || "",
    batch,
    cursor: counter(app, "event_cursor"),
    delta,
  })
}
function actorName(app, actor) {
  const i = String(actor).indexOf(":"),
    kind = actor.slice(0, i),
    x = byId(app, kind === "key" ? "sr_keys" : "users", actor.slice(i + 1))
  if (!x) return ""
  return kind === "key" ? x.getString("label") + " (API key)" : x.getString("full_name") || x.getString("email")
}
function describe(app, p, r) {
  return {
    id: r.id,
    kind: r.getString("kind"),
    slug: r.getString("slug"),
    name: r.getString("label"),
    description: r.getString("description"),
    owner: r.getString("owner"),
    schema_revision: r.getInt("schema_revision"),
    permissions: effective(app, p, r),
    public_read: r.getBool("public_read"),
    public_list: r.getBool("public_list"),
    trashed_at: r.getString("trashed_at"),
    file_config: json(r, "file_config", {}),
    public_cache_seconds: r.getInt("public_cache_seconds"),
  }
}
function keyInfo(k) {
  return {
    id: k.id,
    s3: !!k.getString("s3_secret"),
    name: k.getString("label"),
    manager: k.getString("manager"),
    enabled: k.getBool("enabled"),
    administrator: k.getBool("administrator"),
    expires: k.getString("expires"),
    last_used: k.getString("last_used"),
    global: json(k, "global_grants", {}),
    provision: json(k, "provision", []),
  }
}
function keyAccess(p, k) {
  if (!k || (!p.admin && (p.kind !== "user" || p.id !== k.getString("manager")))) fail(404, "Key not found")
  if (k.getBool("administrator") && !(p.kind === "user" && p.admin)) fail(403, "Human administrator required")
}
function keyOptions(p, b, k) {
  const v = {}
  if ("name" in b) {
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) fail(422, "Invalid name")
    v.label = b.name
  }
  if ("enabled" in b) {
    if (typeof b.enabled !== "boolean") fail(422, "Invalid enabled flag")
    v.enabled = b.enabled
  }
  if ("expires" in b) {
    if (b.expires !== "" && (!Number.isFinite(Date.parse(b.expires)) || Date.parse(b.expires) <= Date.now()))
      fail(422, "Invalid expiry")
    v.expires = b.expires ? new Date(b.expires).toISOString() : ""
  }
  if ("global" in b) {
    if (!p.admin) fail(403, "Admin required")
    const g = b.global
    if (!g || Object.keys(g).some((x) => !["tables", "buckets"].includes(x))) fail(422, "Invalid global permissions")
    v.global_grants = { tables: permissions(g.tables || []), buckets: permissions(g.buckets || []) }
  }
  if ("provision" in b) {
    if (!Array.isArray(b.provision) || b.provision.some((x) => !["tables.create", "buckets.create"].includes(x)))
      fail(422, "Invalid provisioning flags")
    if (!p.admin && b.provision.some((x) => !p.provision.includes(x))) fail(403, "Cannot delegate creation")
    v.provision = b.provision
  }
  if ("administrator" in b) {
    if (!(p.admin && p.kind === "user")) fail(403, "Human administrator required")
    if (typeof b.administrator !== "boolean") fail(422, "Invalid admin flag")
    v.administrator = b.administrator
  }
  return v
}
module.exports = {
  actorName,
  seal,
  unseal,
  touch,
  ALL,
  fail,
  json,
  list,
  first,
  byId,
  save,
  permissions,
  secret,
  principal,
  effective,
  requirePerm,
  humanOwner,
  resource,
  provision,
  owner,
  grant,
  backing,
  counter,
  event,
  describe,
  keyInfo,
  keyAccess,
  keyOptions,
}
