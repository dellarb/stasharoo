// PocketBase's default limit covers /api/ only. These are the app's other request paths, some of them anonymous.
// Added once if missing, so an operator's own values in /_/ are kept. RATE_LIMITS=off still disables everything.
onBootstrap((e) => {
  e.next()
  const settings = e.app.settings()
  const have = settings.rateLimits.rules.map((r) => r.label)
  const missing = [
    { label: "/public/", maxRequests: 120, duration: 10 },
    { label: "/share/", maxRequests: 120, duration: 10 },
    { label: "/inbound/", maxRequests: 600, duration: 10 },
    { label: "/outbound/", maxRequests: 100, duration: 10 },
    { label: "/s3/", maxRequests: 2000, duration: 10 },
  ].filter((r) => have.indexOf(r.label) === -1)
  if (!missing.length) return
  settings.rateLimits.rules = settings.rateLimits.rules.concat(missing)
  e.app.save(settings)
})
