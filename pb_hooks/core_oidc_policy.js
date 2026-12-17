// CORE FILE (pocketbase-base). Pure OIDC configuration and identity policy.
// This module does not authenticate anyone, fetch URLs or issue tokens.
// Keep all input handling testable without a PocketBase runtime.
//
// Trust settings (who the provider is, and what its assertions are allowed to
// do) are environment-only: an app admin edits presentation and session length
// in the UI, never the issuer, client, secret, auto-linking or MFA trust.
const schema = {
  enabled: ["OIDC_ENABLED", false, "ui"],
  displayName: ["OIDC_DISPLAY_NAME", "Single Sign-On", "ui"],
  autoRedirect: ["OIDC_AUTO_REDIRECT", false, "ui"],
  sessionMaxMinutes: ["OIDC_SESSION_MAX_MINUTES", 60, "ui"],
  issuer: ["OIDC_ISSUER_URL", "", "env"],
  clientId: ["OIDC_CLIENT_ID", "", "env"],
  clientSecret: ["OIDC_CLIENT_SECRET", "", "env"],
  autoLink: ["OIDC_AUTO_LINK", false, "env"],
  trustProviderMfa: ["OIDC_TRUST_PROVIDER_MFA", false, "env"],
}
const envOnly = Object.keys(schema).filter(key => schema[key][2] === "env")
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
function parse(key, value) {
  const fallback = schema[key][1]
  if (typeof fallback === "boolean") {
    if (value === true || value === "true" || value === "1") return true
    if (value === false || value === "false" || value === "0") return false
    throw new Error(schema[key][0] + " must be true or false")
  }
  if (typeof fallback === "number") {
    if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 1440)
      throw new Error(schema[key][0] + " must be a whole number from 1 to 1440")
    return Number(value)
  }
  if (typeof value !== "string" || value.length > (key === "clientSecret" ? 8192 : 2048))
    throw new Error(schema[key][0] + " is invalid")
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(schema[key][0] + " contains control characters")
  return key === "clientSecret" ? value : value.trim()
}
// `stored` holds UI-saved values; env-only keys in it are ignored, so a value
// written by an older build can never become a trust setting.
function resolve(stored, environment) {
  const values = {}, managed = {}, errors = []
  for (const key of Object.keys(schema)) {
    const [envName, fallback, source] = schema[key]
    const fromEnv = own(environment, envName)
    managed[key] = fromEnv || source === "env"
    const value = fromEnv ? environment[envName] : source === "ui" && own(stored, key) ? stored[key] : fallback
    try { values[key] = parse(key, value) }
    catch (err) { errors.push(String(err.message)); values[key] = fallback }
  }
  return { values, managed, errors }
}
function patch(stored, changes, managed) {
  const result = {}
  for (const key of Object.keys(stored || {})) if (own(schema, key) && schema[key][2] === "ui") result[key] = stored[key]
  for (const key of Object.keys(changes)) {
    if (!own(schema, key)) throw new Error("Unknown OIDC setting")
    if (schema[key][2] === "env") throw new Error(schema[key][0] + " can only be set in the environment")
    if (managed[key]) throw new Error(schema[key][0] + " is managed by environment")
    result[key] = parse(key, changes[key])
  }
  return result
}
function publicView(resolved) {
  const values = Object.assign({}, resolved.values)
  const hasSecret = !!values.clientSecret
  delete values.clientSecret
  return { values, managed: resolved.managed, errors: resolved.errors, hasSecret, envOnly: envOnly.slice() }
}
// Syntactic check only; returns the origin (scheme://host[:port]).
function endpoint(url, allowHttp) {
  if (typeof url !== "string" || !/^https?:\/\/[^/?#]+(?:\/[^?#]*)?(?:\?[^#]*)?$/.test(url)
      || /[\s\\@]/.test(url) || (!allowHttp && !url.startsWith("https://")))
    throw new Error("OIDC endpoint must be an absolute " + (allowHttp ? "" : "HTTPS ") + "URL")
  const origin = url.match(/^https?:\/\/[^/?#]+/)[0]
  if (/%/.test(origin)) throw new Error("Invalid OIDC endpoint authority")
  return origin.toLowerCase()
}
// Every URL the server fetches or sends users to must be on the issuer's own
// origin or on an origin the operator listed (OIDC_TRUSTED_ORIGINS).
function trustedOrigin(url, issuer, extra, allowHttp) {
  const origin = endpoint(url, allowHttp)
  const allowed = [endpoint(issuer, allowHttp)].concat((extra || []).map(x => String(x).trim().toLowerCase()).filter(Boolean))
  if (allowed.indexOf(origin) === -1) throw new Error("OIDC endpoint origin " + origin + " is not the issuer's or listed in OIDC_TRUSTED_ORIGINS")
  return origin
}
function validateConfig(c, allowHttp) {
  const errors = []
  if (!c.displayName || c.displayName.length > 100) errors.push("Provider display name is required (max 100 characters)")
  if (!c.issuer || !c.clientId || !c.clientSecret)
    errors.push("OIDC_ISSUER_URL, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be set in the environment")
  if (c.issuer) {
    try {
      endpoint(c.issuer, allowHttp)
      if (c.issuer.includes("?")) throw new Error("Issuer must not include a query")
    } catch (err) { errors.push("issuer: " + err.message) }
  }
  return errors
}
// Validate the discovery document. No manual endpoint overrides.
function metadata(c, document, allowHttp, extraOrigins) {
  if (!document || document.issuer !== c.issuer) throw new Error("Discovery issuer mismatch")
  if (!Array.isArray(document.code_challenge_methods_supported) ||
      !document.code_challenge_methods_supported.includes("S256")) throw new Error("Provider must support PKCE S256")
  if (!Array.isArray(document.response_types_supported) || !document.response_types_supported.includes("code"))
    throw new Error("Provider must support authorization code flow")
  const out = {
    authURL: document.authorization_endpoint,
    tokenURL: document.token_endpoint,
    jwksURL: document.jwks_uri,
  }
  for (const key of ["authURL", "tokenURL", "jwksURL"]) trustedOrigin(out[key], c.issuer, extraOrigins, allowHttp)
  return out
}
// Claims MUST already have passed signature/algorithm verification in a trusted
// runtime. This function adds policy validation; it is not a JWT verifier.
function validateClaims(claims, c, nonce, nowSeconds) {
  if (!claims || claims.iss !== c.issuer || typeof claims.sub !== "string" ||
      !claims.sub || claims.sub.length > 255 || typeof nonce !== "string" || !nonce ||
      claims.nonce !== nonce) throw new Error("OIDC identity or transaction mismatch")
  const aud = typeof claims.aud === "string" ? [claims.aud] : claims.aud
  if (!Array.isArray(aud) || !aud.includes(c.clientId) ||
      aud.some(x => typeof x !== "string") ||
      (aud.length > 1 && claims.azp !== c.clientId) ||
      (claims.azp !== undefined && claims.azp !== c.clientId)) throw new Error("OIDC audience mismatch")
  if (!Number.isFinite(claims.exp) || claims.exp <= nowSeconds ||
      !Number.isFinite(claims.iat) || claims.iat > nowSeconds + 60 ||
      claims.iat >= claims.exp ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + 60)))
    throw new Error("OIDC token timing invalid")
  return { issuer: claims.iss, subject: claims.sub }
}
const email = v => typeof v === "string" ? v.trim().toLowerCase() : ""
// No account creation: PBB is invite-only and invitations precreate the local
// account. A future registration mechanism must be integrated explicitly,
// never inferred from OAuth createData.
function accountDecision(input) {
  const { identity, local, existingLink, conflictingLink, proofUserId, autoLink, claims } = input
  if (!identity || !identity.issuer || !identity.subject || !local || !local.id ||
      local.suspended || local.deleted_at || conflictingLink) return "deny"
  if (proofUserId && proofUserId !== local.id) return "deny"
  if (existingLink) return existingLink.issuer === identity.issuer &&
    existingLink.subject === identity.subject && existingLink.userId === local.id ? "existing" : "deny"
  if (proofUserId && proofUserId === local.id) return "manual"
  if (autoLink && claims && claims.email_verified === true &&
      email(claims.email) && email(claims.email) === email(local.email)) return "automatic"
  return "proof_required"
}
module.exports = { schema, envOnly, resolve, patch, publicView, endpoint, trustedOrigin, validateConfig, metadata, validateClaims, accountDecision }
