/// <reference path="../pb_data/types.d.ts" />
// CORE FILE (pocketbase-base). OIDC routes and hooks; logic in core_oidc_runtime.js.
routerAdd("GET", "/api/app/admin/oidc", e => {
  const actor = require(__hooks + "/core_roles.js").requireRole(e, "admin")
  if (!actor) return
  try { return e.json(200, require(__hooks + "/core_oidc_runtime.js").adminView(e.app)) }
  catch (_) { return e.json(400, { error: "OIDC configuration could not be read" }) }
})
routerAdd("POST", "/api/app/admin/oidc", e => {
  const actor = require(__hooks + "/core_roles.js").requireRole(e, "admin")
  if (!actor) return
  try { return e.json(200, require(__hooks + "/core_oidc_runtime.js").saveSettings(e.app, actor, require(__hooks + "/core_lib.js").bodyOf(e))) }
  catch (err) { return e.json(400, { error: err && err.oidcSafe ? String(err.message) : "OIDC configuration could not be saved" }) }
})
// Admin: remove a user's SSO identity and end their sessions.
routerAdd("POST", "/api/app/admin/oidc-unlink", e => {
  const lib = require(__hooks + "/core_lib.js")
  const actor = require(__hooks + "/core_roles.js").requireRole(e, "admin")
  if (!actor) return
  try {
    const userId = String(lib.bodyOf(e).user_id || "")
    require(__hooks + "/core_oidc_runtime.js").unlink(e.app, userId, actor, "admin")
    return e.json(200, { ok: true, user_id: userId })
  } catch (err) { return lib.fail(e, err) }
})
routerAdd("GET", "/api/app/oidc/me", e => {
  const roles = require(__hooks + "/core_roles.js")
  if (!e.auth || e.auth.collection().name !== "users" || !roles.atLeast(e.auth, roles.values()[0])) return e.json(401, { error: "not signed in" })
  return e.json(200, require(__hooks + "/core_oidc_runtime.js").myIdentity(e.app, e.auth))
})
// Self: unlink your own SSO identity. Ends every session, this one included.
routerAdd("POST", "/api/app/oidc/unlink", e => {
  const lib = require(__hooks + "/core_lib.js")
  const roles = require(__hooks + "/core_roles.js")
  if (!e.auth || e.auth.collection().name !== "users" || !roles.atLeast(e.auth, roles.values()[0])) return e.json(401, { error: "not signed in" })
  try {
    require(__hooks + "/core_oidc_runtime.js").unlink(e.app, e.auth.id, e.auth, "self")
    return e.json(200, { ok: true })
  } catch (err) { return lib.fail(e, err) }
})
routerAdd("POST", "/api/app/oidc/start", e => {
  return e.json(200, require(__hooks + "/core_oidc_runtime.js").start(e))
})
routerAdd("GET", "/api/app/oidc/callback", e => {
  const lib = require(__hooks + "/core_lib.js")
  const q = e.requestInfo().query
  const state = String(q.state || "")
  const code = String(q.code || "")
  const ok = /^[A-Za-z0-9]{48}$/.test(state) && code.length > 0 && code.length <= 8192 && !q.error
  e.response.header().set("Cache-Control", "no-store")
  e.response.header().set("Referrer-Policy", "no-referrer")
  return e.redirect(303, lib.appLink("#/oidc-callback?state=" + encodeURIComponent(state.slice(0, 48)) +
    (ok ? "&code=" + encodeURIComponent(code) : "&error=failed")))
}, $apis.skipSuccessActivityLog())

// Refuse an "oidc" code exchange without a live transaction before PocketBase
// calls the provider's token endpoint.
routerUse(e => require(__hooks + "/core_oidc_runtime.js").guardExchange(e))
onRecordAuthWithOAuth2Request(e => require(__hooks + "/core_oidc_runtime.js").authWithOAuth(e), "users")
onRecordAuthRequest(e => require(__hooks + "/core_oidc_runtime.js").authResponse(e), "users")
onRecordDeleteRequest(e => require(__hooks + "/core_oidc_runtime.js").guardNativeUnlink(e), "_externalAuths")
onRecordUpdate(e => {
  const deleting = !!e.record.getString("deleted_at") && !e.record.original().getString("deleted_at")
  e.next()
  if (deleting) require(__hooks + "/core_oidc_runtime.js").dropLinks(e.app, e.record)
}, "users")
// Purge expired one-time rows; retry a provider that was unreachable at boot.
cronAdd("pbb_oidc_maintain", "*/5 * * * *", () => require(__hooks + "/core_oidc_runtime.js").maintain($app))
