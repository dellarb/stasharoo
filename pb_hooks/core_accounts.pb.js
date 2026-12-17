/// <reference path="../pb_data/types.d.ts" />
// CORE FILE (pocketbase-base). Do not edit in an app.
//
// Account administration. Admin only. These hooks are the ONLY way to create,
// delete, change role, suspend or restore an account: the `users` API rules
// lock those fields over REST, so every change passes the guards here and is
// audited in the same transaction.
//
//   POST /api/app/admin/invite         { email, full_name?, role? }
//   POST /api/app/admin/resend-invite  { user_id }
//   POST /api/app/admin/set-role       { user_id, role }
//   POST /api/app/admin/suspend        { user_id, reason? }
//   POST /api/app/admin/restore        { user_id }
//   POST /api/app/admin/delete         { user_id }   tombstone: keeps the record
//   POST /api/app/admin/purge          { user_id }   hard-delete a tombstone
//
// Suspend, delete and set-role rotate the account's tokenKey (core_auth.pb.js),
// so sessions already open are cut off, not just new sign-ins.

routerAdd("POST", "/api/app/admin/invite", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const body = lib.bodyOf(e)
    const email = lib.normaliseEmail(body.email)
    if (!lib.isEmail(email)) throw lib.HttpError(400, "a valid email address is required")
    const role = body.role || roles.defaultRole()
    if (!roles.isKnown(role)) throw lib.HttpError(400, "invalid role")
    const fullName = String(body.full_name || "").trim()

    let user
    e.app.runInTransaction((tx) => {
      const existing = lib.findByEmail(tx, email)
      if (existing) {
        throw lib.HttpError(409, existing.getBool("suspended")
          ? "that account exists but is suspended; restore it instead"
          : "that email already has an account")
      }
      user = new Record(tx.findCollectionByNameOrId("users"))
      user.set("email", email)
      user.set("role", role)
      user.set("full_name", fullName)
      // Unknowable throwaway: the invitee sets a password via the reset link.
      user.setPassword($security.randomString(40))
      user.setVerified(false)
      tx.save(user)
      lib.audit(tx, actor, { id: user.id, email: email }, "invite_created", role)
    })

    const sent = lib.sendInvite(e.app, user)
    return e.json(200, { ok: true, user_id: user.id, email: email, invite_url: sent.invite_url, mailed: sent.mailed })
  } catch (err) {
    return lib.fail(e, err)
  }
})

routerAdd("POST", "/api/app/admin/resend-invite", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const user = lib.liveUser(e.app, lib.bodyOf(e).user_id)
    if (!user) throw lib.HttpError(404, "no such account")
    if (user.verified()) throw lib.HttpError(409, "that account has already accepted its invitation")
    if (user.getBool("suspended")) throw lib.HttpError(409, "that account is suspended")
    lib.audit(e.app, actor, { id: user.id, email: user.getString("email") }, "invite_resent", "")
    const sent = lib.sendInvite(e.app, user)
    return e.json(200, { ok: true, user_id: user.id, email: user.getString("email"), invite_url: sent.invite_url, mailed: sent.mailed })
  } catch (err) {
    return lib.fail(e, err)
  }
})

routerAdd("POST", "/api/app/admin/set-role", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const body = lib.bodyOf(e)
    const userId = String(body.user_id || "")
    const role = String(body.role || "")
    if (!roles.isKnown(role)) throw lib.HttpError(400, "invalid role")
    if (userId === actor.id) throw lib.HttpError(400, "you cannot change your own role")
    let unchanged = false
    e.app.runInTransaction((tx) => {
      const user = lib.liveUser(tx, userId)
      if (!user) throw lib.HttpError(404, "no such account")
      const previous = user.getString("role")
      if (previous === role) {
        unchanged = true
        return
      }
      if (previous === "admin") lib.requireAnotherAdmin(tx, userId)
      user.set("role", role)
      tx.save(user) // rotates tokenKey (core_auth.pb.js): the user signs in again under the new role
      lib.audit(tx, actor, { id: userId, email: user.getString("email") }, "role_changed", previous + " -> " + role)
    })
    return e.json(200, { ok: true, user_id: userId, role: role, unchanged: unchanged })
  } catch (err) {
    return lib.fail(e, err)
  }
})

routerAdd("POST", "/api/app/admin/suspend", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const body = lib.bodyOf(e)
    const userId = String(body.user_id || "")
    if (userId === actor.id) throw lib.HttpError(400, "you cannot suspend yourself")
    const reason = String(body.reason || "").trim().slice(0, 500)
    e.app.runInTransaction((tx) => {
      const user = lib.liveUser(tx, userId)
      if (!user) throw lib.HttpError(404, "no such account")
      if (user.getBool("suspended")) throw lib.HttpError(409, "already suspended")
      if (user.getString("role") === "admin") lib.requireAnotherAdmin(tx, userId)
      user.set("suspended", true)
      user.set("suspended_reason", reason)
      tx.save(user) // rotates tokenKey (core_auth.pb.js)
      lib.audit(tx, actor, { id: userId, email: user.getString("email") }, "suspended", reason)
    })
    return e.json(200, { ok: true, user_id: userId })
  } catch (err) {
    return lib.fail(e, err)
  }
})

routerAdd("POST", "/api/app/admin/restore", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const userId = String(lib.bodyOf(e).user_id || "")
    e.app.runInTransaction((tx) => {
      const user = lib.liveUser(tx, userId)
      if (!user) throw lib.HttpError(404, "no such account")
      if (!user.getBool("suspended")) throw lib.HttpError(409, "not suspended")
      user.set("suspended", false)
      user.set("suspended_reason", "")
      tx.save(user)
      lib.audit(tx, actor, { id: userId, email: user.getString("email") }, "reinstated", "")
    })
    return e.json(200, { ok: true, user_id: userId })
  } catch (err) {
    return lib.fail(e, err)
  }
})

/**
 * Tombstone: keep the record (and the history pointing at it), destroy the
 * credential. The email is scrambled so the address can be invited again.
 */
routerAdd("POST", "/api/app/admin/delete", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const userId = String(lib.bodyOf(e).user_id || "")
    if (userId === actor.id) throw lib.HttpError(400, "you cannot delete your own account")
    e.app.runInTransaction((tx) => {
      const user = lib.liveUser(tx, userId)
      if (!user) throw lib.HttpError(404, "no such account")
      if (user.getString("role") === "admin") lib.requireAnotherAdmin(tx, userId)
      const email = user.getString("email")
      user.set("deleted_at", new Date().toISOString())
      user.set("suspended", false)
      user.set("suspended_reason", "")
      user.set("email", "deleted+" + user.id + "@invalid.local")
      user.setPassword($security.randomString(40))
      user.setVerified(false)
      tx.save(user) // rotates tokenKey (core_auth.pb.js)
      // The only place the real address survives once scrambled.
      lib.audit(tx, actor, { id: user.id, email: email }, "deleted", "")
    })
    return e.json(200, { ok: true, user_id: userId })
  } catch (err) {
    return lib.fail(e, err)
  }
})

/** Hard-delete a tombstone. Audit rows stay (they hold text ids, not relations). */
routerAdd("POST", "/api/app/admin/purge", (e) => {
  const lib = require(`${__hooks}/core_lib.js`)
  const roles = require(`${__hooks}/core_roles.js`)
  const actor = roles.requireRole(e, "admin")
  if (!actor) return
  try {
    const userId = String(lib.bodyOf(e).user_id || "")
    e.app.runInTransaction((tx) => {
      let target
      try {
        target = tx.findRecordById("users", userId)
      } catch {
        throw lib.HttpError(404, "no such account")
      }
      if (!target.getString("deleted_at")) throw lib.HttpError(409, "only a deleted account can be purged")
      lib.audit(tx, actor, { id: target.id, email: target.getString("email") }, "purged", "")
      tx.delete(target)
    })
    return e.json(200, { ok: true, user_id: userId })
  } catch (err) {
    return lib.fail(e, err)
  }
})

/**
 * The account list for the admin page. A route rather than REST because
 * PocketBase hides other users' emails unless `manageRule` passes, and granting
 * admins `manageRule` would also let them set passwords over REST.
 *
 *   GET /api/app/admin/accounts            live accounts
 *   GET /api/app/admin/accounts?deleted=1  tombstones
 */
routerAdd("GET", "/api/app/admin/accounts", (e) => {
  const roles = require(`${__hooks}/core_roles.js`)
  if (!roles.requireRole(e, "admin")) return
  const permissionProjection = require(`${__hooks}/core_permissions.js`).adminProjection(e.app)
  const deleted = e.request.url.query().get("deleted") === "1"
  const rows = e.app.findRecordsByFilter("users", deleted ? "deleted_at != ''" : "deleted_at = ''",
    deleted ? "-deleted_at" : "created", 10000, 0)
  const oidcLinked = require(`${__hooks}/core_oidc_runtime.js`).linkedUserIds(e.app)
  return e.json(200, {
    items: rows.map((u) => ({
      id: u.id,
      email: u.getString("email"),
      full_name: u.getString("full_name"),
      phone: u.getString("phone"),
      role: u.getString("role"),
      verified: u.verified(),
      suspended: u.getBool("suspended"),
      suspended_reason: u.getString("suspended_reason"),
      deleted_at: u.getString("deleted_at"),
      oidc_linked: !!oidcLinked[u.id],
      created: u.getString("created"),
      updated: u.getString("updated"),
      ...permissionProjection(u),
    })),
  })
})
