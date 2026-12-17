// CORE FILE (pocketbase-base). Do not edit in an app.
//
// Reads and validates the environment once per boot. Any problem is collected
// and reported together; core_boot.pb.js refuses to start the server if there
// is one, so a misconfigured deploy fails loudly instead of half-working.
//
//   APP_ENV                  required: production | development
//   PB_PUBLIC_URL            required, http(s) origin the browser uses (https in production)
//   (settings encryption)    the variable named by PocketBase's --encryptionEnv flag, 32 chars
//                            (the Docker image passes --encryptionEnv=PB_ENCRYPTION_KEY; a
//                            host may name its own). Required in production
//   APP_NAME                 optional, overrides app_config.appName
//   AUTH_METHODS             password,otp (default "password"); "otp" = magic link + code
//   AUTH_MFA                 off | all | <role>  (default off); needs password AND otp
//   AUTH_SESSION_HOURS       token lifetime, 1-720 (default: app_config.sessionHours,
//                            else 8). The browser renews the token while it is open
//                            (sliding), so this is how long an UNUSED session survives
//   AUTH_IDLE_MINUTES        browser signs out after this much inactivity, 0 = never
//                            (default: app_config.idleMinutes, else 0)
//   SMTP_HOST/PORT/USERNAME/PASSWORD/TLS     optional; OVERRIDES the SMTP settings saved in
//                            /_/. Configure mail in the dashboard; use these as a fallback
//                            for a fresh database or a broken dashboard
//   SMTP_SENDER_ADDRESS/SENDER_NAME          sender for every mail (same: overrides /_/)
//   SMTP_REQUIRED            0 (default) | 1 — 1 refuses to boot until a relay is configured.
//                            Default: boot and warn, so /_/ stays reachable to set mail up
//   RATE_LIMITS              on (default) | off (refused in production)
//   SUPERUSER_IPS            IPs/CIDRs allowed to use superuser APIs, or "any" (required in
//                            production; "any" = a proxy/platform in front restricts it)
//   SUPERUSER_MFA            off | on — emailed code as a second superuser factor.
//                            Default: app_config.superuserMfa, else off. Must be stated
//                            in production (env or app_config; no implicit default there)
//   TRUSTED_PROXY_HEADERS    e.g. X-Forwarded-For: client-IP header set by your proxy.
//                            Unset = leave the stored setting alone (a host may manage it);
//                            "none" = clear it
//   BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD   first app admin, once only
//   BOOTSTRAP_RECOVERY       1 lets the bootstrap take over an existing account
//   DEV_SUPERUSER_SYNC       read only to refuse it in production (see docker/entrypoint.sh)

const roles = require(`${__hooks}/core_roles.js`)
const appConfig = require(`${__hooks}/app_config.js`)

function env(name, fallback) {
  const v = $os.getenv(name)
  return v === undefined || v === null || v === "" ? fallback : String(v).trim()
}

function list(name) {
  return env(name, "").split(",").map((s) => s.trim()).filter(Boolean)
}

function intIn(errors, name, fallback, min, max) {
  const raw = env(name, String(fallback))
  const n = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN
  if (!(n >= min && n <= max)) errors.push(name + " must be a whole number from " + min + " to " + max + " (got " + JSON.stringify(raw) + ")")
  return n
}

/**
 * An integer setting with three layers: the env var (wins), then the app's
 * app_config.js value, then `fallback`. An invalid value at the winning
 * layer is a boot error naming that layer; an app_config.js without the key
 * (every app_config written before the key existed) falls through.
 */
function intSetting(errors, name, configName, configValue, fallback, min, max) {
  if (env(name, "") !== "") return intIn(errors, name, fallback, min, max)
  if (configValue === undefined || configValue === null || configValue === "") return fallback
  const raw = String(configValue).trim()
  const n = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN
  if (!(n >= min && n <= max)) {
    errors.push("app_config." + configName + " must be a whole number from " + min + " to " + max + " (got " + JSON.stringify(configValue) + ")")
  }
  return n
}

const IP = /^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-fA-F:]*:[0-9a-fA-F:.]*(\/\d{1,3})?)$/

/**
 * `app` is optional (only for the settings-encryption check); it defaults to
 * the global $app.
 */
function read(app) {
  const errors = []
  const cfg = {}

  try {
    cfg.roles = roles.ladder()
  } catch (err) {
    errors.push(String(err.message || err))
    cfg.roles = []
  }

  cfg.appEnv = env("APP_ENV", "")
  if (cfg.appEnv !== "production" && cfg.appEnv !== "development") {
    errors.push("APP_ENV must be production or development (got " + JSON.stringify(cfg.appEnv) + ")")
  }
  const prod = cfg.appEnv === "production"
  cfg.production = prod

  cfg.publicUrl = env("PB_PUBLIC_URL", "").replace(/\/$/, "")
  if (!/^https?:\/\/[^\s/]+$/.test(cfg.publicUrl)) {
    errors.push("PB_PUBLIC_URL must be an origin like https://app.example.com (got " + JSON.stringify(cfg.publicUrl) + ")")
  } else if (prod && !/^https:/.test(cfg.publicUrl)) {
    errors.push("PB_PUBLIC_URL must be https in production")
  }

  // Settings are encrypted only when PocketBase was started with
  // --encryptionEnv=<VAR> and <VAR> holds a key. Ask PocketBase which variable
  // it uses rather than assuming one: a host may manage its own key, and a
  // PB_ENCRYPTION_KEY without the flag encrypts nothing.
  const encEnv = String((app || $app).encryptionEnv() || "")
  const key = encEnv ? env(encEnv, "") : ""
  cfg.encrypted = !!key
  if (key && key.length !== 32) errors.push(encEnv + " (settings encryption key) must be exactly 32 characters")
  if (prod && !key) {
    errors.push("settings encryption is required in production: start PocketBase with --encryptionEnv=<VAR> and a" +
      " 32-character key in <VAR> (the Docker image uses PB_ENCRYPTION_KEY)")
  }

  cfg.appName = env("APP_NAME", roles.appName() || "App")

  cfg.authMethods = env("AUTH_METHODS", "password").split(",").map((s) => s.trim()).filter(Boolean)
  for (const m of cfg.authMethods) {
    if (m !== "password" && m !== "otp") errors.push("AUTH_METHODS: unknown method " + JSON.stringify(m) + " (use password, otp)")
  }
  if (cfg.authMethods.length === 0) errors.push("AUTH_METHODS must list at least one method")
  cfg.password = cfg.authMethods.indexOf("password") !== -1
  cfg.otp = cfg.authMethods.indexOf("otp") !== -1

  cfg.mfa = env("AUTH_MFA", "off")
  if (cfg.mfa !== "off" && cfg.mfa !== "all" && cfg.roles.length && !roles.isKnown(cfg.mfa)) {
    errors.push("AUTH_MFA must be off, all, or a role from app_config (got " + JSON.stringify(cfg.mfa) + ")")
  }
  if (cfg.mfa !== "off" && !(cfg.password && cfg.otp)) {
    errors.push("AUTH_MFA needs both factors: set AUTH_METHODS=password,otp")
  }

  cfg.sessionHours = intSetting(errors, "AUTH_SESSION_HOURS", "sessionHours", appConfig.sessionHours, 8, 1, 720)
  cfg.idleMinutes = intSetting(errors, "AUTH_IDLE_MINUTES", "idleMinutes", appConfig.idleMinutes, 0, 0, 1440)

  try {
    cfg.basePath = roles.basePath()
  } catch (err) {
    errors.push(String(err.message || err))
    cfg.basePath = ""
  }

  cfg.smtp = {
    host: env("SMTP_HOST", ""),
    port: parseInt(env("SMTP_PORT", "587"), 10),
    username: env("SMTP_USERNAME", ""),
    password: env("SMTP_PASSWORD", ""),
    tls: env("SMTP_TLS", "false") === "true",
  }
  if (cfg.smtp.host && !(cfg.smtp.port > 0)) errors.push("SMTP_PORT must be a number")
  cfg.senderAddress = env("SMTP_SENDER_ADDRESS", "")
  cfg.senderName = env("SMTP_SENDER_NAME", cfg.appName)
  // Only write sender fields from env when env actually set them, so a UI edit
  // in /_/ is not reverted on every restart.
  cfg.senderAddressFromEnv = !!cfg.senderAddress
  cfg.senderNameFromEnv = !!env("SMTP_SENDER_NAME", "")
  if (cfg.smtp.host && !/^[^\s@]+@[^\s@]+$/.test(cfg.senderAddress)) {
    errors.push("SMTP_SENDER_ADDRESS is required when SMTP_HOST is set")
  }
  cfg.smtpRequired = env("SMTP_REQUIRED", "0")
  if (cfg.smtpRequired !== "0" && cfg.smtpRequired !== "1") errors.push("SMTP_REQUIRED must be 0 or 1")
  cfg.smtpRequired = cfg.smtpRequired === "1"

  // Env wins, then the app's stated choice in app_config.superuserMfa, then
  // off. An app_config without the key (written before it existed) falls
  // through to off outside production.
  const suEnv = env("SUPERUSER_MFA", "")
  const suConfig = appConfig.superuserMfa === undefined || appConfig.superuserMfa === null
    ? "" : String(appConfig.superuserMfa).trim()
  cfg.superuserMfa = suEnv || suConfig || "off"
  if (cfg.superuserMfa !== "off" && cfg.superuserMfa !== "on") {
    errors.push(suEnv
      ? "SUPERUSER_MFA must be off or on (got " + JSON.stringify(cfg.superuserMfa) + ")"
      : "app_config.superuserMfa must be off or on (got " + JSON.stringify(appConfig.superuserMfa) + ")")
  }
  // No implicit default in production: the operator must say which one they
  // want, in env or in the app's own config. `off` is a deliberate choice
  // (IP allowlist + proxy only), not a fallthrough, and `on` must not be
  // silently dropped by a typo elsewhere.
  if (prod && !suEnv && !suConfig) {
    errors.push("SUPERUSER_MFA must be set in production: off (IP allowlist only) or on (emailed code too)," +
      " via the SUPERUSER_MFA env var or superuserMfa in app_config.js")
  }
  // Independent of AUTH_METHODS: that governs `users`; the superuser code is
  // PocketBase's own OTP on `_superusers`, configured separately in core_boot.
  // Whether mail can actually be sent (env or stored /_/) is checked in
  // core_boot, where the saved settings are readable.

  cfg.rateLimits = env("RATE_LIMITS", "on")
  if (cfg.rateLimits !== "on" && cfg.rateLimits !== "off") errors.push("RATE_LIMITS must be on or off")
  if (prod && cfg.rateLimits === "off") errors.push("RATE_LIMITS=off is not allowed in production")

  // "any" is an explicit choice (a proxy or hosting platform in front already
  // restricts /_/ and the superuser API); empty is only allowed in development.
  const ips = list("SUPERUSER_IPS")
  cfg.superuserIPsAny = ips.length === 1 && ips[0] === "any"
  cfg.superuserIPs = cfg.superuserIPsAny ? [] : ips
  for (const ip of cfg.superuserIPs) {
    if (!IP.test(ip)) errors.push("SUPERUSER_IPS: not an IP or CIDR (or \"any\"): " + JSON.stringify(ip))
  }
  if (prod && cfg.superuserIPs.length === 0 && !cfg.superuserIPsAny) {
    errors.push("SUPERUSER_IPS is required in production: the IPs/CIDRs allowed to use the superuser API and /_/," +
      " or \"any\" when a proxy/platform in front restricts them")
  }

  // Unset: leave the stored trusted-proxy setting alone (a hosting platform may
  // own it). "none": clear it. Otherwise: exactly these headers.
  const proxy = list("TRUSTED_PROXY_HEADERS")
  cfg.proxyHeadersSet = proxy.length > 0
  cfg.proxyHeaders = proxy.length === 1 && proxy[0] === "none" ? [] : proxy
  for (const h of cfg.proxyHeaders) {
    if (!/^[A-Za-z0-9-]+$/.test(h)) errors.push("TRUSTED_PROXY_HEADERS: not a header name: " + JSON.stringify(h))
  }

  if (prod && env("DEV_SUPERUSER_SYNC", "0") === "1") errors.push("DEV_SUPERUSER_SYNC=1 is not allowed in production")

  cfg.bootstrapEmail = env("BOOTSTRAP_ADMIN_EMAIL", "").toLowerCase()
  cfg.bootstrapPassword = env("BOOTSTRAP_ADMIN_PASSWORD", "")
  cfg.bootstrapRecovery = env("BOOTSTRAP_RECOVERY", "0") === "1"
  if (!!cfg.bootstrapEmail !== !!cfg.bootstrapPassword) {
    errors.push("BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be set together")
  }
  if (cfg.bootstrapPassword && cfg.bootstrapPassword.length < 10) {
    errors.push("BOOTSTRAP_ADMIN_PASSWORD must be at least 10 characters")
  }

  cfg.errors = errors
  return cfg
}

/** Public subset for /api/app/config. Never include secrets. */
function publicView(cfg) {
  return {
    appName: cfg.appName,
    authMethods: cfg.authMethods,
    roles: cfg.roles,
    sessionHours: cfg.sessionHours,
    idleMinutes: cfg.idleMinutes,
    basePath: cfg.basePath,
    pbbVersion: require(`${__hooks}/core_version.js`).version,
  }
}

module.exports = { read, publicView }
