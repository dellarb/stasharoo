/// <reference path="../pb_data/types.d.ts" />
// CORE FILE (pocketbase-base). Do not edit in an app.
//
//   GET /api/app/config   public: app name, enabled sign-in methods, role ladder,
//                         session hours, idle sign-out minutes, base path
//   GET <basePath>/...    the core shell's page, when app_config.basePath is set
//   GET /api/{path...}    JSON 404 for unknown API paths (instead of the SPA
//                         fallback's index.html); real routes are more specific
//
// Every response except the /_/ dashboard (which ships its own needs) gets
// security headers. The Content-Security-Policy is the main defence for the
// session token the SDK keeps in localStorage: no inline or third-party script
// can run to read it. An app that needs more (e.g. images from a CDN) sets
// `contentSecurityPolicy` in app_config.js.

routerAdd("GET", "/api/app/config", (e) => {
  const config = require(`${__hooks}/core_config.js`)
  const view = config.publicView(config.read())
  const oidc = require(__hooks + "/core_oidc_runtime.js").publicView(e.app)
  if (oidc) view.oidc = oidc
  return e.json(200, view)
})

routerAdd("GET", "/api/{path...}", () => {
  throw new NotFoundError("API route not found.")
})

// app_config.basePath (e.g. "/admin"): the core shell lives under that prefix,
// so deep links there get its page instead of PocketBase's root fallback. The
// page is <publicDir><basePath>/index.html when the app builds one (an app that
// serves something else at the root), else the root index.html. pb_public sits
// beside pb_hooks in the image and in a portable release, so it is found from
// __hooks rather than an absolute path. An invalid basePath is reported by
// core_config at boot.
;(() => {
  let prefix = ""
  try {
    prefix = require(`${__hooks}/core_roles.js`).basePath()
  } catch {
    return
  }
  if (!prefix) return
  routerAdd("GET", prefix + "/{path...}", (e) => {
    const roles = require(`${__hooks}/core_roles.js`)
    const dir = `${__hooks}/../pb_public`
    const own = roles.basePath().slice(1) + "/index.html"
    let page = "index.html"
    try {
      $os.stat(dir + "/" + own)
      page = own
    } catch {
      // no dedicated page: the root app handles the prefix itself
    }
    return e.fileFS($os.dirFS(dir), page)
  })
})()

routerUse((e) => {
  if (!e.request.url.path.startsWith("/_/")) {
    const appConfig = require(`${__hooks}/app_config.js`)
    const h = e.response.header()
    h.set("Content-Security-Policy", appConfig.contentSecurityPolicy ||
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
      "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
    h.set("X-Content-Type-Options", "nosniff")
    h.set("X-Frame-Options", "DENY")
    h.set("Referrer-Policy", "no-referrer")
  }
  return e.next()
})
