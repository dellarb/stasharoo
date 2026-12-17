// CORE FILE (pocketbase-base). OIDC sign-in on top of PocketBase's native
// OAuth2: one generic provider named "oidc" on the users collection.
//
// PocketBase exchanges the code and verifies the ID token (signature, issuer,
// audience, expiry). This module adds what native OAuth2 lacks for an
// invite-only app: a server-side one-time transaction (state, nonce, PKCE),
// account-selection policy, linking that needs a fresh local sign-in, a
// bounded non-renewable session, unlinking and an audit trail.
//
// core_meta keys:
//   oidc_config_v1       UI-saved presentation/session values (never trust settings)
//   oidc_namespace_v1    applied provider: { namespace, issuer, active, metadata }
//   oidc_status_v1       last apply problem, shown to admins
//   oidc_tx_<sha(state)> pending sign-in transactions (10 minutes, one use)
//   oidc_grant_<userId>  link grant from a fresh local sign-in (5 minutes, one use)
const policy = require(__hooks + "/core_oidc_policy.js")
const lib = require(__hooks + "/core_lib.js")
const KEY = "oidc_config_v1"
const NS = "oidc_namespace_v1"
const STATUS = "oidc_status_v1"
const TX = "oidc_tx_"
const GRANT = "oidc_grant_"
const TX_TTL = 10 * 60000
const GRANT_TTL = 5 * 60000
const MAX_PENDING = 5000
const env = name => String($os.getenv(name) || "")

function environment() {
  const result = {}
  for (const [name] of Object.values(policy.schema)) {
    const value = env(name)
    if (value !== "") result[name] = value
  }
  return result
}
function storedValues(app) {
  const raw = lib.getMeta(app, KEY)
  return (raw && raw.values) || {}
}
function read(app) { return policy.resolve(storedValues(app), environment()) }
function allowHttp() { return env("APP_ENV") === "development" }
function extraOrigins() { return env("OIDC_TRUSTED_ORIGINS").split(",").map(x => x.trim()).filter(Boolean) }
function callback() { return lib.publicBase() + "/api/app/oidc/callback" }
function namespace(c) { return $security.sha256(JSON.stringify([c.issuer, c.clientId])) }
function log(app, level, event, fields) {
  try { require(__hooks + "/core_log.js").log(app, level, "oidc", event, fields || {}) } catch (_) { /* logging never breaks auth */ }
}
function safeError(message) {
  const error = new Error(message)
  error.oidcSafe = true
  return error
}
function ago(ms) { return new Date(Date.now() - ms).toISOString().replace("T", " ") }
function deleteMeta(app, key) {
  try { app.delete(app.findFirstRecordByFilter("core_meta", "key = {:k}", { k: key })) } catch (_) { /* already gone */ }
}

// ---------------------------------------------------------------------------
// Configuration state

function configured(app) {
  const r = read(app), c = r.values
  if (r.errors.length || !c.enabled || policy.validateConfig(c, allowHttp()).length) throw new Error("OIDC is not configured")
  const applied = lib.getMeta(app, NS)
  if (!applied || applied.active !== true || applied.namespace !== namespace(c) || !applied.metadata)
    throw new Error("OIDC is not active")
  return { c, applied }
}
function active(app) {
  try { return configured(app) } catch (_) { return null }
}
function publicView(app) {
  const a = active(app)
  return a ? { enabled: true, displayName: a.c.displayName, autoRedirect: a.c.autoRedirect, callbackURL: callback() } : null
}
function adminView(app) {
  const r = read(app), status = lib.getMeta(app, STATUS)
  return Object.assign(policy.publicView(r), {
    callbackURL: callback(),
    active: !!active(app),
    validationErrors: r.values.enabled ? policy.validateConfig(r.values, allowHttp()) : [],
    lastError: status && status.error ? String(status.error) : "",
  })
}
function setStatus(app, error) {
  const old = lib.getMeta(app, STATUS)
  if ((old && old.error || "") === error) return
  try { lib.setMeta(app, STATUS, { error, at: new Date().toISOString() }) } catch (_) { /* diagnostic only */ }
}

// Discovery is the only outbound request this module makes. The URL is on the
// operator-chosen issuer; the endpoints it returns must be on the issuer's
// origin or one listed in OIDC_TRUSTED_ORIGINS.
function discover(c) {
  const url = c.issuer.replace(/\/$/, "") + "/.well-known/openid-configuration"
  let response
  try { response = $http.send({ url, method: "GET", timeout: 10, headers: { Accept: "application/json" } }) }
  catch (_) { throw new Error("discovery request failed") }
  if (response.statusCode !== 200 || !response.body || response.body.length > 262144)
    throw new Error("discovery response rejected (HTTP " + response.statusCode + ")")
  return policy.metadata(c, response.json, allowHttp(), extraOrigins())
}
// Network first, outside any write transaction. On a provider outage keep the
// endpoints discovered earlier for the same issuer/client, if there are any.
function prepare(app, c) {
  const existing = lib.getMeta(app, NS)
  try { return { metadata: discover(c), stale: "" } }
  catch (err) {
    const message = String(err && err.message || "discovery failed")
    if (existing && existing.namespace === namespace(c) && existing.metadata) {
      // A changed origin allowlist (or a development-to-production move)
      // also applies to cached endpoints. Never revive a disallowed endpoint.
      try {
        for (const key of ["authURL", "tokenURL", "jwksURL"])
          policy.trustedOrigin(existing.metadata[key], c.issuer, extraOrigins(), allowHttp())
        return { metadata: existing.metadata, stale: message }
      } catch (_) { throw safeError("OIDC cached endpoints no longer satisfy the trusted origin policy") }
    }
    throw safeError("OIDC discovery failed: " + message)
  }
}
// OAuth MFA challenges carry only a method, not an issuer or provider ID.
// Invalidate them on disable/reset so an old first factor cannot cross a
// provider boundary. On unlink, invalidate only that user's pending challenge.
function clearOidcMfa(tx, collectionId, userId) {
  const filter = "collectionRef = {:collection} && method = 'oauth2'" + (userId ? " && recordRef = {:user}" : "")
  const params = { collection: collectionId }
  if (userId) params.user = userId
  for (const row of tx.findRecordsByFilter("_mfas", filter, "", 0, 0, params)) tx.delete(row)
}
function commit(tx, c, metadata) {
  const ns = namespace(c), existing = lib.getMeta(tx, NS)
  const users = tx.findCollectionByNameOrId("users")
  users.unmarshalJSON(users.marshalJSON())
  if ((users.oauth2.providers || []).some(p => p.name !== "oidc"))
    throw safeError("The users collection has other OAuth2 providers configured in /_/; remove them to use OIDC")
  // A link only means something for the issuer/client that created it. A new
  // provider (or links of unknown origin) starts from none: users link again.
  let removed = 0
  if (!existing || existing.namespace !== ns) {
    for (const link of tx.findAllExternalAuthsByCollection(users)) {
      if (link.provider() !== "oidc") continue
      const user = tx.findRecordById(users, link.recordRef())
      tx.delete(link)
      user.refreshTokenKey()
      tx.save(user)
      removed++
    }
    clearOidcMfa(tx, users.id)
  }
  users.oauth2.enabled = true
  // Native generic provider must use verified ID-token claims. Do not configure
  // a UserInfo URL: the native provider would then skip ID-token validation.
  users.oauth2.providers = [{
    name: "oidc", displayName: c.displayName, clientId: c.clientId,
    clientSecret: c.clientSecret, authURL: metadata.authURL, tokenURL: metadata.tokenURL,
    userInfoURL: "", pkce: true, extra: { jwksURL: metadata.jwksURL, issuers: [c.issuer] },
  }]
  users.oauth2.mappedFields = { id: "", name: "", username: "", avatarURL: "" }
  tx.save(users)
  lib.setMeta(tx, NS, { namespace: ns, issuer: c.issuer, active: true, metadata })
  if (removed) lib.audit(tx, null, { id: "oidc_configuration" }, "oidc_links_reset", String(removed))
}
function deactivate(tx) {
  const existing = lib.getMeta(tx, NS)
  // PBB disabled by default must not touch an independently configured
  // native PocketBase provider. Only deactivate a provider PBB applied.
  if (!existing || !existing.active) return
  const users = tx.findCollectionByNameOrId("users")
  users.unmarshalJSON(users.marshalJSON())
  const providers = users.oauth2.providers || []
  if (providers.some(p => p.name === "oidc")) {
    const rest = providers.filter(p => p.name !== "oidc")
    users.oauth2.providers = rest
    users.oauth2.enabled = rest.length > 0
    tx.save(users)
  }
  clearOidcMfa(tx, users.id)
  lib.setMeta(tx, NS, Object.assign({}, existing, { active: false }))
}
// Never throws: on failure OIDC stays off and local sign-in keeps working.
function applyNow(app, c) {
  try {
    const p = prepare(app, c)
    app.runInTransaction(tx => commit(tx, c, p.metadata))
    setStatus(app, p.stale ? "Provider discovery failed (" + p.stale + "); using the endpoints discovered earlier" : "")
    if (p.stale) log(app, "warn", "discovery_stale", {})
    return p.stale ? "stale" : "on"
  } catch (err) {
    const message = err && err.oidcSafe ? String(err.message) : "OIDC could not be applied"
    try { app.runInTransaction(tx => deactivate(tx)) } catch (_) { /* best effort */ }
    setStatus(app, message)
    log(app, "error", "apply_failed", { reason: message })
    return "error"
  }
}
// Boot: invalid environment refuses to start (like every other env setting);
// a provider that cannot be reached never does — local sign-in must survive.
function applyAtBoot(app) {
  const r = read(app), c = r.values
  if (r.errors.length) throw new Error("pocketbase-base: refusing to start: " + r.errors.join("; "))
  if (!c.enabled) {
    app.runInTransaction(tx => deactivate(tx))
    setStatus(app, "")
    return "off"
  }
  const errors = policy.validateConfig(c, allowHttp())
  if (errors.length) {
    if (r.managed.enabled) throw new Error("pocketbase-base: refusing to start: OIDC_ENABLED=true but " + errors.join("; "))
    app.runInTransaction(tx => deactivate(tx))
    setStatus(app, errors.join("; "))
    return "error"
  }
  return applyNow(app, c)
}
function cleanup(app) {
  for (const [prefix, ttl] of [[TX, TX_TTL], [GRANT, GRANT_TTL]]) {
    const rows = app.findRecordsByFilter("core_meta", "key ~ {:p} && updated < {:cut}", "", 1000, 0,
      { p: prefix + "%", cut: ago(ttl + 60000) })
    for (const row of rows) { try { app.delete(row) } catch (_) { /* raced */ } }
  }
}
// Cron: purge expired one-time rows; retry a provider that was unreachable.
function maintain(app) {
  try { cleanup(app) } catch (_) { log(app, "warn", "cleanup_failed", {}) }
  const r = read(app), c = r.values
  if (r.errors.length || !c.enabled || policy.validateConfig(c, allowHttp()).length) return
  const status = lib.getMeta(app, STATUS)
  if (active(app) && !(status && status.error)) return
  applyNow(app, c)
}
function saveSettings(app, actor, changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length)
    throw safeError("Invalid settings")
  const environmentNow = environment()
  const plan = stored => {
    const r = policy.resolve(stored, environmentNow)
    let next
    try { next = policy.patch(stored, changes, r.managed) } catch (err) { throw safeError(err.message) }
    const effective = policy.resolve(next, environmentNow)
    const errors = effective.errors.concat(effective.values.enabled ? policy.validateConfig(effective.values, allowHttp()) : [])
    if (errors.length) throw safeError(errors.join("; "))
    return { next, c: effective.values }
  }
  const first = plan(storedValues(app))
  const prepared = first.c.enabled ? prepare(app, first.c) : null
  app.runInTransaction(tx => {
    const { next, c } = plan(storedValues(tx))
    if (c.enabled && !prepared) throw safeError("Settings changed while saving; try again")
    lib.setMeta(tx, KEY, { values: next })
    if (c.enabled) commit(tx, c, prepared.metadata)
    else deactivate(tx)
    lib.audit(tx, actor, { id: "oidc_configuration" }, "oidc_config_update", Object.keys(changes).sort().join(","))
  })
  setStatus(app, prepared && prepared.stale ? "Provider discovery failed (" + prepared.stale + "); using the endpoints discovered earlier" : "")
  return adminView(app)
}

// ---------------------------------------------------------------------------
// Sign-in

// RequestInfo is exposed on both router and native record-auth events.
// PocketBase normalizes header names to snake_case.
function requestHeader(e, name) {
  const info = e.requestInfo()
  return String((info.headers || {})[name] || "")
}
function headerToken(e) {
  return requestHeader(e, "authorization").replace(/^Bearer\s+/i, "")
}
function refreshable(e) {
  try { return $security.parseUnverifiedJWT(headerToken(e)).refreshable === true } catch (_) { return false }
}
function liveLocal(user) {
  return !!user && user.collection().name === "users" && !user.getBool("suspended") && !user.getString("deleted_at")
}
function pkce(verifier) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new Error("Invalid verifier")
  const hex = $security.sha256(verifier)
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  let out = "", bits = 0, value = 0
  for (let i = 0; i < hex.length; i += 2) {
    value = (value << 8) | parseInt(hex.slice(i, i + 2), 16); bits += 8
    while (bits >= 6) { bits -= 6; out += alphabet[(value >>> bits) & 63] }
  }
  if (bits) out += alphabet[(value << (6 - bits)) & 63]
  return out
}
function pendingCount(app) {
  return app.countRecords("core_meta", $dbx.exp("key LIKE {:p} ESCAPE '\\'", { p: "oidc\\_tx\\_%" }))
}
function start(e) {
  const a = active(e.app)
  if (!a) throw new ForbiddenError("Single sign-on is not available")
  const body = lib.bodyOf(e)
  const challenge = String(body.challenge || "")
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new BadRequestError("Invalid PKCE challenge")
  let proofUserId = "", grantHash = ""
  if (body.link === true) {
    // Linking needs a fresh local sign-in, not just any session: a stolen or
    // forgotten-open session must not be able to plant a lasting SSO identity.
    if (!liveLocal(e.auth) || !refreshable(e)) throw new ForbiddenError("Sign in locally before linking")
    const grant = String(body.grant || "")
    if (!/^[A-Za-z0-9]{48}$/.test(grant)) throw new ForbiddenError("Confirm your local sign-in before linking")
    proofUserId = e.auth.id
    grantHash = $security.sha256(grant)
  }
  const state = $security.randomString(48), nonce = $security.randomString(48)
  e.app.runInTransaction(tx => {
    if (proofUserId) {
      const g = lib.getMeta(tx, GRANT + proofUserId)
      if (!g || g.hash !== grantHash || !(g.expires > Date.now())) throw new ForbiddenError("Confirm your local sign-in before linking")
      deleteMeta(tx, GRANT + proofUserId)
    }
    if (pendingCount(tx) >= MAX_PENDING) {
      cleanup(tx)
      if (pendingCount(tx) >= MAX_PENDING) throw new ApiError(429, "Single sign-on is busy. Try again shortly.")
    }
    lib.setMeta(tx, TX + $security.sha256(state), {
      challenge, nonce, proofUserId, namespace: a.applied.namespace, expires: Date.now() + TX_TTL,
    })
  })
  const params = { response_type: "code", client_id: a.c.clientId, redirect_uri: callback(), scope: "openid profile email",
    state, nonce, code_challenge: challenge, code_challenge_method: "S256" }
  const q = Object.keys(params).map(k => encodeURIComponent(k) + "=" + encodeURIComponent(params[k])).join("&")
  const authURL = a.applied.metadata.authURL
  return { state, authorizationURL: authURL + (authURL.includes("?") ? "&" : "?") + q }
}
// Router middleware: refuse an "oidc" code exchange that does not belong to a
// live transaction BEFORE PocketBase calls the provider's token endpoint.
function guardExchange(e) {
  if (e.request.method !== "POST" || !/^\/api\/collections\/[^/]+\/auth-with-oauth2\/?$/.test(e.request.url.path)) return e.next()
  if (lib.bodyOf(e).provider !== "oidc" || !lib.getMeta(e.app, NS)) return e.next()
  const state = requestHeader(e, "x_pbb_oidc_state")
  const row = /^[A-Za-z0-9]{48}$/.test(state) ? lib.getMeta(e.app, TX + $security.sha256(state)) : null
  if (!row || !(row.expires > Date.now())) throw new ForbiddenError("Single sign-on expired or was not started here. Start again.")
  return e.next()
}
function consume(e, applied) {
  const state = requestHeader(e, "x_pbb_oidc_state")
  const body = lib.bodyOf(e)
  if (!/^[A-Za-z0-9]{48}$/.test(state) || body.redirectURL !== callback() || body.provider !== "oidc")
    throw new ForbiddenError("Invalid OIDC transaction")
  let data
  // Writes are serialized, so of two concurrent uses only one finds the row.
  // A wrong verifier rolls back and leaves the transaction unused.
  e.app.runInTransaction(tx => {
    const k = TX + $security.sha256(state)
    let row
    try { row = tx.findFirstRecordByFilter("core_meta", "key = {:k}", { k }) } catch (_) { throw new ForbiddenError("OIDC transaction expired") }
    data = JSON.parse(row.getString("value"))
    if (!(data.expires > Date.now()) || data.namespace !== applied.namespace || data.challenge !== pkce(String(body.codeVerifier || "")))
      throw new ForbiddenError("Invalid OIDC transaction")
    tx.delete(row)
  })
  return data
}
function notifyLinked(app, user, how, displayName) {
  try { lib.audit(app, user, { id: user.id, email: user.getString("email") }, "oidc_link", how) }
  catch (_) { log(app, "error", "audit_write_failed", { user_id: user.id }) }
  try {
    const appName = app.settings().meta.appName
    lib.sendMail(app, user.getString("email"), "Single sign-on was linked to your " + appName + " account",
      "<p>A " + lib.escapeHtml(displayName) + " identity was just linked to your " + lib.escapeHtml(appName) +
      " account, so it can now be used to sign in.</p>" +
      "<p>If this was not you, unlink it under Settings and tell an administrator.</p>")
  } catch (_) { log(app, "warn", "link_notice_not_sent", { user_id: user.id }) }
}
// Native PocketBase supplies a cryptographically verified OIDC identity and
// selects the local record (existing link, authenticated account, or email).
// PBB authorizes that selection before allowing the native finalizer to run.
// Native unique indexes enforce both subject and per-user/provider uniqueness.
function authWithOAuth(e) {
  if (e.providerName !== "oidc" || !lib.getMeta(e.app, NS)) return e.next()
  const a = active(e.app)
  if (!a) throw new ForbiddenError("Single sign-on is not available")
  const c = a.c
  const transaction = consume(e, a.applied)
  const external = e.oAuth2User || e.oauth2User
  if (!external || !external.rawUser) throw new ForbiddenError("OIDC verified identity unavailable")
  const claims = JSON.parse(JSON.stringify(external.rawUser))
  const identity = policy.validateClaims(claims, c, transaction.nonce, Math.floor(Date.now() / 1000))
  if (identity.subject !== external.id || !e.record || e.isNewRecord)
    throw new ForbiddenError("An existing local account is required")
  const user = e.record
  const links = e.app.findAllExternalAuthsByRecord(user).filter(link => link.provider() === "oidc")
  const match = links.find(link => link.providerId() === identity.subject)
  if (transaction.proofUserId && (!e.auth || e.auth.id !== transaction.proofUserId || !refreshable(e)))
    throw new ForbiddenError("Local linking proof is missing")
  const decision = policy.accountDecision({
    identity, local: { id: user.id, email: user.getString("email"), suspended: user.getBool("suspended"), deleted_at: user.getString("deleted_at") },
    existingLink: match ? { issuer: c.issuer, subject: identity.subject, userId: user.id } : null,
    conflictingLink: links.some(link => link.providerId() !== identity.subject),
    proofUserId: transaction.proofUserId, autoLink: c.autoLink, claims,
  })
  if (decision !== "existing" && decision !== "manual" && decision !== "automatic")
    throw new ForbiddenError("Local account access or linking proof required")
  // Never let an unverified native email claim cause password/verification
  // changes in the native finalizer. Invitations remain authoritative.
  if (!user.getBool("verified") && !(claims.email_verified === true &&
      String(claims.email || "").trim().toLowerCase() === user.getString("email").trim().toLowerCase()))
    throw new ForbiddenError("Verify the local account first")
  // The native finalizer commits a new link before the auth response, which
  // throws when MFA still needs a second factor. Audit the link either way.
  let failure = null
  try { e.next() } catch (err) { failure = err }
  if (!match && e.app.findAllExternalAuthsByRecord(user).some(l => l.provider() === "oidc" && l.providerId() === identity.subject))
    notifyLinked(e.app, user, decision, c.displayName)
  if (failure) throw failure
}
function authResponse(e) {
  if (!lib.getMeta(e.app, NS)) return e.next()
  const a = active(e.app)
  const body = lib.bodyOf(e)
  let oidc = e.authMethod === "oauth2" && body.provider === "oidc"
  const mfaId = String(body.mfaId || "")
  if (!oidc && mfaId && (e.authMethod === "password" || e.authMethod === "otp")) {
    try {
      const mfa = e.app.findMFAById(mfaId)
      oidc = mfa.method() === "oauth2" && mfa.recordRef() === e.record.id && mfa.collectionRef() === e.record.collection().id
    } catch (_) { /* normal native MFA rejection */ }
  }
  if (oidc) {
    if (!a) throw new ForbiddenError("Single sign-on is no longer available; sign in again")
    e.token = e.record.newStaticAuthToken(a.c.sessionMaxMinutes * 60000000000)
    e.meta = { pbbOidc: true }
    if (e.authMethod === "oauth2" && a.c.trustProviderMfa) e.authMethod = ""
    e.next() // throws while a native MFA second factor is still required
    try { lib.audit(e.app, e.record, { id: e.record.id, email: e.record.getString("email") }, "oidc_login", "success") }
    catch (_) { log(e.app, "error", "audit_write_failed", { user_id: e.record.id }) }
    return
  }
  // A fresh local sign-in that asks for it gets a one-time link grant.
  if (a && body.oidcLink === true && (e.authMethod === "password" || e.authMethod === "otp") && liveLocal(e.record)) {
    const grant = $security.randomString(48), key = GRANT + e.record.id
    lib.setMeta(e.app, key, { hash: $security.sha256(grant), expires: Date.now() + GRANT_TTL })
    e.meta = { pbbOidcLinkGrant: grant }
    try { e.next() } catch (err) { deleteMeta(e.app, key); throw err }
    return
  }
  return e.next()
}

// ---------------------------------------------------------------------------
// Links

function linkedUserIds(app) {
  const ids = {}
  try {
    const users = app.findCollectionByNameOrId("users")
    for (const link of app.findAllExternalAuthsByCollection(users)) if (link.provider() === "oidc") ids[link.recordRef()] = true
  } catch (_) { /* none */ }
  return ids
}
// Removes the user's OIDC link and ends all their sessions (an SSO session
// issued through a planted link must not outlive the unlink).
function unlink(app, userId, actor, how) {
  let removed = 0
  app.runInTransaction(tx => {
    let user
    try { user = tx.findRecordById("users", userId) } catch (_) { throw lib.HttpError(404, "no such account") }
    for (const link of tx.findAllExternalAuthsByRecord(user)) {
      if (link.provider() === "oidc") { tx.delete(link); removed++ }
    }
    if (!removed) throw lib.HttpError(409, "no single sign-on identity is linked")
    clearOidcMfa(tx, user.collection().id, user.id)
    deleteMeta(tx, GRANT + user.id)
    user.refreshTokenKey()
    tx.save(user)
    lib.audit(tx, actor, { id: user.id, email: user.getString("email") }, "oidc_unlink", how)
  })
  return removed
}
// A tombstoned account keeps no identity: the person can be invited again
// and link the same provider account to the new record.
function dropLinks(app, user) {
  for (const link of app.findAllExternalAuthsByRecord(user)) if (link.provider() === "oidc") app.delete(link)
}
// Native external-auth DELETE would otherwise remove a link without ending
// its sessions. Require the existing atomic PBB unlink operation instead.
function guardNativeUnlink(e) {
  const managed = lib.getMeta(e.app, NS)
  const users = e.app.findCollectionByNameOrId("users")
  if (managed && e.record.getString("collectionRef") === users.id && e.record.getString("provider") === "oidc")
    throw new ForbiddenError("Use Single sign-on in Settings or the accounts page to unlink and end sessions")
  return e.next()
}
function myIdentity(app, user) {
  const linked = app.findAllExternalAuthsByRecord(user).some(link => link.provider() === "oidc")
  return { available: !!active(app), linked }
}
module.exports = {
  read, adminView, saveSettings, publicView, applyAtBoot, maintain, start, guardExchange,
  authWithOAuth, authResponse, unlink, dropLinks, linkedUserIds, myIdentity, callback, guardNativeUnlink,
}
