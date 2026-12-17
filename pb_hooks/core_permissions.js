// CORE FILE (pocketbase-base). Feature grants are independent of the role ladder.
const config = require(__hooks + "/app_config.js")
const roles = require(__hooks + "/core_roles.js")
const lib = require(__hooks + "/core_lib.js")
const COLLECTION = "core_feature_grants"
const KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/

function definition() {
  const entries = config.permissions === undefined ? [] : config.permissions
  if (!Array.isArray(entries)) throw new Error("app_config.permissions must be an array")
  const catalogue = []
  const keys = new Set()
  for (const entry of entries) {
    const key = typeof entry === "string" ? entry : entry && entry.key
    if (typeof key !== "string" || key.length > 80 || !KEY.test(key) || keys.has(key)) {
      throw new Error("app_config.permissions: invalid or duplicate feature permission " + JSON.stringify(key))
    }
    keys.add(key)
    catalogue.push({ key, label: String((entry && entry.label) || key) })
  }
  const presets = Object.create(null)
  for (const role of roles.ladder()) {
    const raw = config.roles.find(r => r.value === role.value)
    const grants = raw.permissions === undefined ? [] : raw.permissions
    if (!Array.isArray(grants) || grants.some(k => typeof k !== "string" || !keys.has(k))) {
      throw new Error("app_config.roles: unknown or invalid feature permission preset for role " + role.value)
    }
    presets[role.value] = Array.from(new Set(grants)).sort()
  }
  return { catalogue, keys, presets }
}

// Same native predicate everywhere. Unique aliases allow AND-ing two different
// feature checks without accidentally demanding both keys on one joined row.
// All comparisons must refer to the same joined grant row.
function ruleHasPermission(key) {
  if (!definition().keys.has(key)) return '(@request.auth.id = "" && @request.auth.id != "")'
  const alias = "pbbp_" + key.split("").map(c => c.charCodeAt(0).toString(16)).join("")
  const g = "@collection." + COLLECTION + ":" + alias
  return '(' + roles.RULE_LIVE + ' && @request.auth.id != "" && ' + g + '.permission_key ?= "' + key + '" && ' +
    '((' + g + '.user_id ?= @request.auth.id && ' + g + '.role ?= "") || ' +
    '(' + g + '.user_id ?= "" && ' + g + '.role ?= @request.auth.role)))'
}

function currentUser(e) {
  if (!e.auth || e.auth.collection().name !== "users") return null
  const user = lib.liveUser(e.app, e.auth.id)
  return roles.isLive(user) && roles.isKnown(user.getString("role")) ? user : null
}

function matchingGrant(app, user, key) {
  return app.findRecordsByFilter(COLLECTION,
    "permission_key = {:key} && ((user_id = {:id} && role = '') || (user_id = '' && role = {:role}))",
    "", 1, 0, { key, id: user.id, role: user.getString("role") }).length > 0
}

function hasPermission(e, key) {
  if (!definition().keys.has(key)) return false
  const user = currentUser(e)
  return !!user && matchingGrant(e.app, user, key)
}

function requirePermission(e, key) {
  if (!e.auth || e.auth.collection().name !== "users") {
    e.json(401, { error: "not signed in" }); return null
  }
  const user = currentUser(e)
  if (!user || !definition().keys.has(key) || !matchingGrant(e.app, user, key)) {
    e.json(403, { error: "feature permission required" }); return null
  }
  return user
}

function rows(app) {
  return app.findRecordsByFilter(COLLECTION, "id != ''", "", 0, 0)
}

function insert(app, key, userId, role) {
  const rec = new Record(app.findCollectionByNameOrId(COLLECTION))
  rec.set("permission_key", key)
  rec.set("user_id", userId)
  rec.set("role", role)
  app.save(rec)
}

// Called once per serve boot after migrations and role ladder sync. Persist role
// presets rather than embedding a stale snapshot of them in generated rules.
// Retired keys are purged; reintroducing one will not silently restore a direct
// grant. No token changes are necessary for feature grants.
function sync(app) {
  const def = definition()
  app.runInTransaction(tx => {
    const pending = new Set()
    for (const role of Object.keys(def.presets)) {
      for (const key of def.presets[role]) pending.add(role + ":" + key)
    }
    for (const row of rows(tx)) {
      const key = row.getString("permission_key")
      const userId = row.getString("user_id")
      const role = row.getString("role")
      if (userId && !role && def.keys.has(key)) continue
      if (!userId && role && pending.delete(role + ":" + key)) continue
      tx.delete(row)
      const target = userId ? lib.liveUser(tx, userId) : null
      lib.audit(tx, null, { id: userId || "role:" + role, email: target ? target.getString("email") : "" },
        userId ? "feature_permission_revoked" : "role_permission_revoked", key)
    }
    for (const pair of pending) {
      const [role, key] = pair.split(":")
      insert(tx, key, "", role)
      lib.audit(tx, null, { id: "role:" + role, email: "" }, "role_permission_granted", key)
    }
  })
}

// One checkbox mutation per request, not a whole-set replacement. This avoids
// losing unrelated grants when two administrators edit at the same time.
function setDirect(app, actor, userId, key, granted) {
  if (!definition().keys.has(key) || typeof granted !== "boolean") {
    throw lib.HttpError(400, "invalid feature permission or granted flag")
  }
  let unchanged = false
  app.runInTransaction(tx => {
    const caller = lib.liveUser(tx, actor.id)
    if (!roles.isAdmin(caller)) throw lib.HttpError(403, "admin access required")
    const user = lib.liveUser(tx, userId)
    if (!user) throw lib.HttpError(404, "no such account")
    const existing = tx.findRecordsByFilter(COLLECTION,
      "user_id = {:id} && role = '' && permission_key = {:key}", "", 1, 0, { id: user.id, key })
    if (granted === !!existing.length) { unchanged = true; return }
    if (granted) insert(tx, key, user.id, "")
    else tx.delete(existing[0])
    lib.audit(tx, caller, { id: user.id, email: user.getString("email") },
      granted ? "feature_permission_granted" : "feature_permission_revoked", key)
  })
  return unchanged
}

// Build the optional admin projection from persisted grants in one query.
function adminProjection(app) {
  const def = definition()
  if (!def.catalogue.length) return () => ({})
  const direct = Object.create(null), presets = Object.create(null)
  for (const row of rows(app)) {
    const key = row.getString("permission_key")
    if (!def.keys.has(key)) continue
    const user = row.getString("user_id"), role = row.getString("role")
    if (user && !role) (direct[user] || (direct[user] = [])).push(key)
    if (!user && role) (presets[role] || (presets[role] = [])).push(key)
  }
  return user => ({ feature_permissions: {
    catalogue: def.catalogue,
    direct: (direct[user.id] || []).sort(),
    role: (presets[user.getString("role")] || []).sort(),
  } })
}

module.exports = { definition, ruleHasPermission, hasPermission, requirePermission, sync, setDirect, adminProjection }
