/// <reference path="../pb_data/types.d.ts" />
// CORE FILE (pocketbase-base). Do not edit in an app.
//
// On `serve` boot, after migrations:
//   1. validate the environment (core_config.js) — refuse to start on any error
//   2. sync users.role select values to the app_config.js ladder, and every
//      ruleAtLeast() snapshot in collection rules (core_roles.syncRules)
//   3. apply settings from env: app name/URL, sender, SMTP, rate limits,
//      superuser IP allowlist, trusted proxy headers (only when set)
//   4. apply auth config to `users`: password/OTP, MFA rule, token lifetime,
//      new-location alert, mail templates; superuser MFA per the resolved
//      SUPERUSER_MFA (env, else app_config.superuserMfa, else off). When an
//      MFA requirement becomes stricter, sessions that
//      did not pass it are ended (tokenKey rotated)
//   5. bootstrap the first app admin, once (persistent marker in core_meta);
//      never takes over an existing account unless BOOTSTRAP_RECOVERY=1
//
// Other CLI commands (superuser, migrate) load hooks too; they skip all of this
// so a maintenance command never fails on, or mutates via, serve-time config.

onBootstrap((e) => {
  e.next()

  if (($os.args || []).indexOf("serve") === -1) return

  const roles = require(`${__hooks}/core_roles.js`)
  const lib = require(`${__hooks}/core_lib.js`)
  const app = e.app
  const cfg = require(`${__hooks}/core_config.js`).read(app)
  const version = require(`${__hooks}/core_version.js`).version

  // `serve` applies migrations only after onBootstrap, and everything below
  // needs the schema. Applying them here first is what serve would do next;
  // already-applied migrations are skipped.
  app.runAllMigrations()

  const settings = app.settings()
  // Mail can come from env (SMTP_*) or from the settings saved in /_/. The
  // dashboard is the normal place to configure it; env only overrides when it
  // actually says something, so a UI-configured install survives a restart.
  // A missing relay is a warning, not a refusal: refusing would leave a fresh
  // instance with no running /_/ to configure it in (SMTP_REQUIRED=1 opts in).
  const smtpEnv = !!cfg.smtp.host
  const smtpReady = smtpEnv || settings.smtp.enabled
  if (!smtpReady) {
    if (cfg.smtpRequired) {
      cfg.errors.push("SMTP is not configured and SMTP_REQUIRED=1: set it in /_/ (Settings > Mail settings) or via SMTP_HOST/SMTP_SENDER_ADDRESS")
    } else {
      console.warn("pocketbase-base: no mail relay configured: set one in /_/ (Settings > Mail settings) or via SMTP_HOST." +
        " Until then invites, sign-in codes and links, MFA codes and password resets cannot be delivered")
    }
  }
  // An emailed superuser code with no relay locks every superuser out of /_/.
  if (cfg.superuserMfa === "on" && !smtpReady) {
    cfg.errors.push("SUPERUSER_MFA=on needs working SMTP: set it in /_/ or via SMTP_HOST (codes could not be delivered)")
  }
  if (!cfg.encrypted) {
    console.warn("pocketbase-base: settings encryption is off (no --encryptionEnv key); stored settings such as the SMTP password are not encrypted")
  }
  if (cfg.errors.length) {
    throw new Error("pocketbase-base: refusing to start:\n  - " + cfg.errors.join("\n  - "))
  }
  if (cfg.production && cfg.mfa === "off") {
    console.warn("pocketbase-base: AUTH_MFA=off in production; consider all (or at least admin)")
  }
  const proxyHeaders = cfg.proxyHeadersSet ? cfg.proxyHeaders : (settings.trustedProxy.headers || [])
  if (cfg.production && cfg.superuserIPsAny) {
    console.warn("pocketbase-base: SUPERUSER_IPS=any: PocketBase does not restrict the superuser API by address;" +
      " the proxy or platform in front must block /_/ and /api/collections/_superusers")
  } else if (cfg.production && cfg.superuserMfa === "off") {
    console.warn("pocketbase-base: SUPERUSER_MFA=off: the superuser API is protected by SUPERUSER_IPS" +
      (proxyHeaders.length ? " and " + proxyHeaders.join(",") : "") + " only. Keep /_/ blocked at the proxy")
  }
  if (cfg.production && cfg.superuserIPs.length && !proxyHeaders.length) {
    console.warn("pocketbase-base: SUPERUSER_IPS is set but no trusted proxy header is; if a proxy sits in front," +
      " the allowlist sees the proxy's IP (or nothing useful). Set TRUSTED_PROXY_HEADERS too, or neither")
  }

  // --- 2. role ladder ------------------------------------------------------
  const users = app.findCollectionByNameOrId("users")
  // Populate the type-specific auth options (otp, mfa, templates) for editing.
  users.unmarshalJSON(users.marshalJSON())
  const values = roles.values()
  const roleField = users.fields.getByName("role")
  const stray = app.findRecordsByFilter(
    "users",
    values.map((_, i) => `role != {:r${i}}`).join(" && "),
    "", 5, 0,
    values.reduce((acc, v, i) => { acc["r" + i] = v; return acc }, {}),
  )
  if (stray.length) {
    throw new Error("pocketbase-base: refusing to start: users hold roles missing from app_config.js: " +
      stray.map((u) => u.getString("email") + "=" + u.getString("role")).join(", "))
  }
  const synced = roles.syncRules(app)
  if (synced.errors.length) {
    throw new Error("pocketbase-base: refusing to start:\n  - " + synced.errors.join("\n  - "))
  }
  require(`${__hooks}/core_permissions.js`).sync(app)
  if (synced.changed.length) {
    console.log("pocketbase-base: re-applied role rules to the current ladder: " + synced.changed.join(", "))
  }

  // --- 3. settings ----------------------------------------------------------
  const meta = settings.meta
  meta.appName = cfg.appName
  meta.appURL = cfg.publicUrl
  // Sender: env wins when given, otherwise whatever /_/ holds (untouched).
  if (cfg.senderAddressFromEnv) meta.senderAddress = cfg.senderAddress
  if (cfg.senderNameFromEnv) meta.senderName = cfg.senderName
  // SMTP: env wins when SMTP_HOST is set; otherwise leave the dashboard values
  // exactly as they are (this is the normal case).
  if (smtpEnv) {
    settings.smtp.enabled = true
    settings.smtp.host = cfg.smtp.host
    settings.smtp.port = cfg.smtp.port
    settings.smtp.username = cfg.smtp.username
    settings.smtp.password = cfg.smtp.password
    settings.smtp.tls = cfg.smtp.tls
  }
  settings.rateLimits.enabled = cfg.rateLimits === "on"
  // Superuser API (and /_/) only from these IPs; empty = anywhere (dev, or
  // SUPERUSER_IPS=any). Real client IPs need a trusted proxy header.
  settings.superuserIPs = cfg.superuserIPs
  // Only trust a header your proxy sets; the rightmost IP is the one the proxy
  // appended, so a client cannot forge it. Unset: left exactly as stored, so a
  // host that manages this setting itself is not overridden.
  if (cfg.proxyHeadersSet) {
    settings.trustedProxy.headers = cfg.proxyHeaders
    settings.trustedProxy.useLeftmostIP = false
  }
  // PocketBase's defaults cover "*:auth", "*:create" and the API as a whole;
  // add tighter limits for the endpoints that send mail.
  const extra = [
    { label: "*:requestOTP", maxRequests: 3, duration: 60 },
    { label: "*:requestPasswordReset", maxRequests: 3, duration: 60 },
    { label: "*:requestVerification", maxRequests: 3, duration: 60 },
    // Unauthenticated, and each call stores a pending SSO transaction.
    { label: "POST /api/app/oidc/start", maxRequests: 20, duration: 10 },
  ]
  const have = settings.rateLimits.rules.map((r) => r.label)
  const missing = extra.filter((r) => have.indexOf(r.label) === -1)
  if (missing.length) settings.rateLimits.rules = settings.rateLimits.rules.concat(missing)
  app.save(settings)

  // --- 4. auth config + templates -----------------------------------------
  roleField.values = values
  users.passwordAuth.enabled = cfg.password
  users.otp.enabled = cfg.otp
  users.otp.length = 6
  users.otp.duration = 600
  users.mfa.enabled = cfg.mfa !== "off"
  users.mfa.rule = cfg.mfa === "all" || cfg.mfa === "off" ? "" : roles.recordFilterAtLeast(cfg.mfa)
  // PocketBase's new-location alert tells the reader to change their password;
  // without password sign-in that advice cannot be followed.
  users.authAlert.enabled = cfg.password
  // Each auth-refresh issues a new token of this lifetime, and the browser
  // refreshes before expiry while it is open (sliding session, useAuth.ts).
  // The resolved idle sign-out (AUTH_IDLE_MINUTES env or app_config.idleMinutes;
  // frontend, default off) signs an idle browser out.
  users.authToken.duration = cfg.sessionHours * 3600

  const link = lib.appLink
  const page = (blurb, href, label, after) =>
    "<p>Hello,</p>\n<p>" + blurb + "</p>\n" +
    (href ? "<p><a class=\"btn\" href=\"" + href + "\" target=\"_blank\" rel=\"noopener\">" + label + "</a></p>\n" : "") +
    (after || "") +
    "<p>If you didn't ask for this, you can ignore this email.</p>\n<p>Thanks,<br/>{APP_NAME}</p>"

  users.resetPasswordTemplate.subject = "Reset your {APP_NAME} password"
  users.resetPasswordTemplate.body = page("Click below to choose a new password.",
    link("#/auth/reset/{TOKEN}"), "Reset password")
  users.verificationTemplate.body = page("Click below to verify your email address.",
    link("#/auth/confirm-verification/{TOKEN}"), "Verify")
  users.otp.emailTemplate.subject = "Your {APP_NAME} sign-in code: {OTP}"
  users.otp.emailTemplate.body = page("Use the button to sign in, or enter this code: <strong>{OTP}</strong>",
    link("#/auth/otp/{OTP_ID}/{OTP}"), "Sign in",
    "<p>The link and code expire in 10 minutes and work once.</p>\n")
  app.save(users)

  // OIDC: invalid env refuses to start; an unreachable provider only leaves
  // SSO off (retried by cron) so local sign-in always survives.
  const oidcStatus = require(__hooks + "/core_oidc_runtime.js").applyAtBoot(app)

  // Superusers: same token lifetime; the emailed second factor is opt-in
  // (resolved on). Explicit off: a database that booted with it on
  // converges back without a manual dashboard edit.
  const supers = app.findCollectionByNameOrId("_superusers")
  supers.unmarshalJSON(supers.marshalJSON())
  supers.authToken.duration = cfg.sessionHours * 3600
  supers.otp.enabled = cfg.superuserMfa === "on"
  supers.mfa.enabled = cfg.superuserMfa === "on"
  supers.mfa.rule = ""
  app.save(supers)

  // MFA is checked at sign-in only; auth-refresh never asks for it. So when a
  // requirement becomes stricter (AUTH_MFA off -> admin, admin -> all, a
  // ladder change that widens the rule, SUPERUSER_MFA off -> on), sessions
  // issued without the second factor would live on, renewed indefinitely.
  // End them: rotate tokenKey for everyone the new policy covers. Compared
  // with the policy recorded at the last boot; a database without a record
  // (first boot, or an app adopting this version) is treated as changed.
  const policy = { users: users.mfa.enabled ? "rule:" + users.mfa.rule : "off", superusers: cfg.superuserMfa }
  const last = lib.getMeta(app, "mfa_policy") || {}
  const rotate = (collection, filter) => {
    const recs = app.findRecordsByFilter(collection, filter, "", 0, 0)
    for (const r of recs) {
      r.refreshTokenKey()
      app.saveNoValidate(r)
    }
    return recs.length
  }
  if (policy.users !== "off" && policy.users !== last.users) {
    const n = rotate("users", users.mfa.rule || "id != ''")
    if (n) console.log("pocketbase-base: MFA policy changed; ended " + n + " user session(s) that must now pass MFA")
  }
  if (policy.superusers === "on" && last.superusers !== "on") {
    const n = rotate("_superusers", "id != ''")
    if (n) console.log("pocketbase-base: SUPERUSER_MFA turned on; ended " + n + " superuser session(s)")
  }
  if (policy.users !== last.users || policy.superusers !== last.superusers) lib.setMeta(app, "mfa_policy", policy)

  // --- 5. first admin, once -----------------------------------------------
  if (cfg.bootstrapEmail) {
    if (lib.getMeta(app, "bootstrap_admin")) {
      console.log("pocketbase-base: bootstrap admin already done; BOOTSTRAP_ADMIN_* is ignored and can be removed")
    } else {
      // An existing database (e.g. an app adopting the base) has no marker.
      // Promoting someone and overwriting their password must be deliberate.
      if (lib.findByEmail(app, cfg.bootstrapEmail) && !cfg.bootstrapRecovery) {
        throw new Error("pocketbase-base: refusing to start: BOOTSTRAP_ADMIN_EMAIL " + cfg.bootstrapEmail +
          " already has an account. Remove BOOTSTRAP_ADMIN_*, or set BOOTSTRAP_RECOVERY=1 to make it an admin" +
          " and reset its password (once; then remove all three)")
      }
      app.runInTransaction((tx) => {
        const coll = tx.findCollectionByNameOrId("users")
        let user = lib.findByEmail(tx, cfg.bootstrapEmail)
        const created = !user
        if (!user) {
          user = new Record(coll)
          user.set("email", cfg.bootstrapEmail)
        }
        user.set("role", "admin")
        user.set("suspended", false)
        user.set("suspended_reason", "")
        user.set("deleted_at", "")
        user.setPassword(cfg.bootstrapPassword)
        user.setVerified(true)
        tx.save(user)
        lib.setMeta(tx, "bootstrap_admin", { user_id: user.id, email: cfg.bootstrapEmail, at: new Date().toISOString() })
        lib.audit(tx, null, { id: user.id, email: cfg.bootstrapEmail }, "bootstrap_admin", created ? "created" : "promoted")
      })
      console.log("pocketbase-base: bootstrap admin ready: " + cfg.bootstrapEmail)
    }
  }

  console.log("pocketbase-base " + version + ": " + cfg.appName + " at " + cfg.publicUrl + (cfg.basePath || "") +
    " | auth=" + cfg.authMethods.join(",") + " mfa=" + cfg.mfa +
    " superuserMfa=" + cfg.superuserMfa + " smtp=" + (smtpReady ? (smtpEnv ? "env" : "settings") : "off") + " rateLimits=" + cfg.rateLimits +
    " env=" + cfg.appEnv + " session=" + cfg.sessionHours + "h idle=" + cfg.idleMinutes + "m" +
    " superuserIPs=" + (cfg.superuserIPs.join(",") || "any") + " proxyHeaders=" + (proxyHeaders.join(",") || "none") +
    " encryption=" + (cfg.encrypted ? "on" : "off") + " oidc=" + oidcStatus)
})
