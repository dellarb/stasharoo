// CORE FILE (pocketbase-base). Do not edit in an app.
//
// Shared helpers for core hooks. Apps may require and use them:
//   const lib = require(__hooks + "/core_lib.js")
//
// JSVM notes (PocketBase):
//   * every routerAdd/on* callback is evaluated as its own program, so helpers
//     must be `require`d from inside the callback, never captured from the top
//     level of a *.pb.js file;
//   * this is a plain module (not *.pb.js), so it is only loaded by require.

/** Append an audit row. Pass the transaction app so it commits with the change. */
function audit(app, actor, target, action, detail) {
  const record = new Record(app.findCollectionByNameOrId("audit_log"))
  record.set("actor_id", actor ? actor.id : "")
  record.set("actor_email", actor ? actor.getString("email") : "")
  record.set("target_id", target.id)
  record.set("target_email", target.email || "")
  record.set("action", action)
  record.set("detail", detail || "")
  app.save(record)
}

/** The JSON body of a router request. */
function bodyOf(e) {
  const info = e.requestInfo()
  return (info && info.body) || {}
}

/**
 * The app's public origin, from PB_PUBLIC_URL (validated at boot). Every link
 * in mail and API responses is built from it, so they can never disagree.
 */
function publicBase() {
  return String($os.getenv("PB_PUBLIC_URL") || "").replace(/\/$/, "")
}

/**
 * An absolute link into the core shell: PB_PUBLIC_URL + app_config.basePath +
 * "/" + `hash` (e.g. "#/auth/reset/<token>"). Auth links are hash routes, so
 * they reach the app whatever the server does with the path.
 */
function appLink(hash) {
  const roles = require(`${__hooks}/core_roles.js`)
  return module.exports.publicBase() + roles.basePath() + "/" + (hash || "")
}

function normaliseEmail(email) {
  return String(email || "").trim().toLowerCase()
}

function isEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

/** A users record by email, or null. */
function findByEmail(app, email) {
  try {
    return app.findAuthRecordByEmail("users", normaliseEmail(email))
  } catch {
    return null
  }
}

/** A live (not tombstoned) users record by id, or null. */
function liveUser(app, userId) {
  let user
  try {
    user = app.findRecordById("users", String(userId || ""))
  } catch {
    return null
  }
  return user.getString("deleted_at") ? null : user
}

/**
 * Throw unless some other usable admin exists. Call inside the transaction.
 * An invitation that was never accepted (unverified) does not count: its link
 * may have expired, and nobody can sign in to it.
 */
function requireAnotherAdmin(app, userId) {
  const others = app.findRecordsByFilter(
    "users",
    "role = 'admin' && suspended = false && deleted_at = '' && verified = true && id != {:id}",
    "", 1, 0, { id: userId },
  )
  if (others.length === 0) throw new HttpError(409, "that is the last active admin")
}

/** Uniform JSON error for route handlers. */
function fail(e, err) {
  const status = err && err.status ? err.status : 400
  const message = err && err.message ? err.message : String(err)
  return e.json(status, { error: message })
}

/** An error carrying an HTTP status, for `fail`. */
function HttpError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

/** Read a core_meta value (parsed JSON), or null. */
function getMeta(app, key) {
  let rec
  try {
    rec = app.findFirstRecordByFilter("core_meta", "key = {:key}", { key: key })
  } catch {
    return null
  }
  // A json field reads back as raw bytes in the JSVM; parse its text.
  const raw = rec.getString("value")
  return raw ? JSON.parse(raw) : null
}

/** Write a core_meta value (insert or update). */
function setMeta(app, key, value) {
  let rec
  try {
    rec = app.findFirstRecordByFilter("core_meta", "key = {:key}", { key: key })
  } catch {
    rec = new Record(app.findCollectionByNameOrId("core_meta"))
    rec.set("key", key)
  }
  rec.set("value", value)
  app.save(rec)
}

/** Send a simple HTML mail through the configured SMTP. Throws on failure. */
function sendMail(app, to, subject, html) {
  const meta = app.settings().meta
  app.newMailClient().send(new MailerMessage({
    from: { address: meta.senderAddress, name: meta.senderName },
    to: [{ address: to }],
    subject: subject,
    html: html,
  }))
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
}


/**
 * Create the invite link and try to mail it. Never throws: the account exists
 * either way and the admin gets the link back to hand over directly.
 */
function sendInvite(app, user) {
  const lib = module.exports
  const passwordAuth = app.findCollectionByNameOrId("users").passwordAuth.enabled
  const url = passwordAuth
    ? lib.appLink("#/auth/reset/" + user.newPasswordResetToken())
    : lib.appLink("")
  const name = app.settings().meta.appName
  const action = passwordAuth ? "Set your password" : "Sign in"
  let mailed = false
  try {
    lib.sendMail(app, user.getString("email"), "You're invited to " + name,
      "<p>Hello,</p>\n<p>You've been invited to " + lib.escapeHtml(name) + ".</p>\n" +
      "<p><a class=\"btn\" href=\"" + url + "\">" + action + "</a></p>\n" +
      (passwordAuth ? "<p>The link works once and expires; ask an admin for a new one if needed.</p>\n" : "") +
      "<p>Thanks,<br/>" + lib.escapeHtml(name) + "</p>")
    mailed = true
  } catch (err) {
    console.warn("invite mail failed for " + user.getString("email") + ": " + err)
  }
  return { invite_url: url, mailed: mailed }
}

module.exports = {
  sendInvite,
  audit,
  bodyOf,
  publicBase,
  appLink,
  normaliseEmail,
  isEmail,
  findByEmail,
  liveUser,
  requireAnotherAdmin,
  fail,
  HttpError,
  getMeta,
  setMeta,
  sendMail,
  escapeHtml,
}
