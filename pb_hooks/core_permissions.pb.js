/// <reference path="../pb_data/types.d.ts" />
// CORE FILE. Only the existing app account administrator may edit direct grants.
routerAdd("POST", "/api/app/admin/set-permission", (e) => {
  const roles = require(__hooks + "/core_roles.js")
  const lib = require(__hooks + "/core_lib.js")
  const permissions = require(__hooks + "/core_permissions.js")
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    if (!permissions.definition().catalogue.length) throw lib.HttpError(404, "feature permissions are not configured")
    const body = lib.bodyOf(e)
    const unchanged = permissions.setDirect(e.app, actor, body.user_id, body.key, body.granted)
    return e.json(200, { ok: true, unchanged })
  } catch (err) { return lib.fail(e, err) }
})
