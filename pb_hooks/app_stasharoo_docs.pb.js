// Public documentation surface. No auth, no JavaScript.
//
//   GET /                     the React app (sign-in screen when signed out)
//   GET /docs                 public documentation hub (plain HTML, no JS)
//   GET /SKILL.md             agent instructions (text/markdown)
//   GET /openapi.json         OpenAPI 3.1 contract
//   GET /api/v1/openapi.json  same, behind the versioned prefix
//   GET /api/index.json       machine-readable pointer index
//   GET /llms.txt             pointers in llms.txt form
//   GET /robots.txt           crawler policy for the documentation paths
//
// Everything here is plain HTML/text/Markdown/JSON served without JavaScript
// and without authentication, so `curl` and agent tools can read it. `/` is
// owned by the app shell: someone without a session lands on the sign-in
// screen, which links to these documents for agents that reach it.
//
// Two delivery mechanisms, for two different reasons:
//
//   * The documentation hub is a routerUse() middleware, not a route.
//     Registering GET "/docs" with routerAdd() would shadow PocketBase's own
//     static/SPA handling for that path; a middleware that answers only
//     "/docs" and calls e.next() for everything else leaves static files and
//     the SPA fallback untouched.
//   * The document routes (/SKILL.md and friends) are plain routerAdd()s: no
//     static file has those names, and a real route answers /api/v1/* before
//     core_routes.pb.js's catch-all JSON 404 does (more specific path wins).
//
// NOTE: every handler is self-contained — no helper functions, constants or
// modules declared at this file's top level. The hook loader evaluates a
// .pb.js file in a Goja VM that is gone by the time a request is served, so
// anything captured from the outer scope fails at request time (a 400). Calling
// require() inside the callback is the working pattern, the same one
// core_*.pb.js and the other app_stasharoo*.pb.js files use.
//
// This surface always lives at the site root. An app that mounts the React
// shell under a prefix (app_config.basePath) adds its own index.html there
// (core_routes.pb.js), which never collides with these paths.

routerUse((e) => {
  const method = e.request.method
  if (method !== "GET" && method !== "HEAD") return e.next()
  const path = e.request.url.path
  if (path !== "/docs") return e.next()
  const appConfig = require(`${__hooks}/app_config.js`)
  const h = e.response.header()
  h.set("Content-Type", "text/html; charset=utf-8")
  h.set("Cache-Control", "public, max-age=300")
  // Router middleware runs in hook-load order and this file sorts before
  // core_routes.pb.js, so the core's shared header middleware has not run yet
  // when we answer. Set the same security headers here: the page is public
  // and same-origin only.
  h.set(
    "Content-Security-Policy",
    appConfig.contentSecurityPolicy ||
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
        "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  )
  h.set("X-Content-Type-Options", "nosniff")
  h.set("X-Frame-Options", "DENY")
  h.set("Referrer-Policy", "no-referrer")
  return e.html(200, require(__hooks + "/app_sr_pages.js").docsHtml())
})

routerAdd("GET", "/SKILL.md", (e) => {
  e.response.header().set("Content-Type", "text/markdown; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, require(__hooks + "/app_sr_contract.js").skill())
})

routerAdd("GET", "/openapi.json", (e) => {
  e.response.header().set("Content-Type", "application/json; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, JSON.stringify(require(__hooks + "/app_sr_contract.js").contract()))
})

routerAdd("GET", "/api/v1/openapi.json", (e) => {
  e.response.header().set("Content-Type", "application/json; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, JSON.stringify(require(__hooks + "/app_sr_contract.js").contract()))
})

routerAdd("GET", "/api/index.json", (e) => {
  e.response.header().set("Content-Type", "application/json; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, JSON.stringify(require(__hooks + "/app_sr_pages.js").discovery(), null, 2))
})

routerAdd("GET", "/llms.txt", (e) => {
  e.response.header().set("Content-Type", "text/plain; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, require(__hooks + "/app_sr_pages.js").llmsTxt())
})

routerAdd("GET", "/robots.txt", (e) => {
  e.response.header().set("Content-Type", "text/plain; charset=utf-8")
  e.response.header().set("Cache-Control", "public, max-age=300")
  return e.string(200, require(__hooks + "/app_sr_pages.js").robotsTxt())
})
