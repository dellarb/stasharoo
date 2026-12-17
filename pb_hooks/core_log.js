// CORE FILE. Small convention for native PocketBase structured logs.
// Use constant component/event identifiers and explicitly selected scalar fields.
// Never pass request bodies, credentials, tokens, PII or raw errors.
// Logs are diagnostic, not the transactional audit trail.
function log(app, level, component, event, fields) {
  if (["debug", "info", "warn", "error"].indexOf(level) === -1) {
    throw new Error("invalid log level")
  }
  const identifier = /^[a-z][a-z0-9_.-]{0,63}$/
  if (!identifier.test(component) || !identifier.test(event)) {
    throw new Error("invalid log component or event")
  }
  const args = ["component", component, "event", event]
  for (const key of Object.keys(fields || {}).slice(0, 20)) {
    if (!identifier.test(key) || key === "component" || key === "event") continue
    // Defence in depth only: callers must still select non-sensitive values.
    if (/password|passwd|secret|token|authorization|cookie|credential|api.?key|email|phone|otp|session|private.?key/i.test(key)) continue
    const value = fields[key]
    if (typeof value === "string") args.push(key, value.slice(0, 512))
    else if (typeof value === "boolean" || (typeof value === "number" && isFinite(value))) args.push(key, value)
  }
  const logger = app.logger()
  logger[level](event, ...args)
}
module.exports = { log }
