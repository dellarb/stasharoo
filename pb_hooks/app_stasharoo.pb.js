// Callback programs require their modules inside the callback.
routerAdd("GET", "/api/v1/me", (e) => {
  const x = require(__hooks + "/app_sr_routes.js")
  return x.read(e, (_app, p) => p)
})
routerAdd("GET", "/api/v1/{kind}", (e) => require(__hooks + "/app_sr_routes.js").collection(e, "list"))
routerAdd("POST", "/api/v1/{kind}", (e) => require(__hooks + "/app_sr_routes.js").collection(e, "create"))
routerAdd("GET", "/api/v1/{kind}/{ref}", (e) => require(__hooks + "/app_sr_routes.js").resource(e, "get"))
routerAdd("PATCH", "/api/v1/{kind}/{ref}", (e) => require(__hooks + "/app_sr_routes.js").resource(e, "update"))
routerAdd("DELETE", "/api/v1/{kind}/{ref}", (e) => require(__hooks + "/app_sr_routes.js").resource(e, "delete"))
routerAdd("GET", "/api/v1/tables/{ref}/schema", (e) => require(__hooks + "/app_sr_routes.js").schema(e, "get"))
routerAdd("POST", "/api/v1/tables/{ref}/columns", (e) => require(__hooks + "/app_sr_routes.js").schema(e, "add"))
routerAdd("GET", "/api/v1/tables/{ref}/rows", (e) => require(__hooks + "/app_sr_routes.js").row(e, "list"))
routerAdd("POST", "/api/v1/tables/{ref}/rows", (e) => require(__hooks + "/app_sr_routes.js").row(e, "create"))
routerAdd("GET", "/api/v1/tables/{ref}/rows/{id}", (e) => require(__hooks + "/app_sr_routes.js").row(e, "get"))
routerAdd("PATCH", "/api/v1/tables/{ref}/rows/{id}", (e) => require(__hooks + "/app_sr_routes.js").row(e, "update"))
routerAdd("DELETE", "/api/v1/tables/{ref}/rows/{id}", (e) => require(__hooks + "/app_sr_routes.js").row(e, "delete"))
routerAdd("POST", "/api/v1/tables/{ref}/rows/bulk", (e) => require(__hooks + "/app_sr_routes.js").row(e, "bulk"))
routerAdd("POST", "/api/v1/tables/{ref}/rows/upsert", (e) => require(__hooks + "/app_sr_routes.js").row(e, "upsert"))
routerAdd("GET", "/api/v1/{kind}/{ref}/access", (e) => require(__hooks + "/app_sr_routes.js").access(e, "get"))
routerAdd("PUT", "/api/v1/{kind}/{ref}/access/{principal_kind}/{principal}", (e) =>
  require(__hooks + "/app_sr_routes.js").access(e, "put"),
)
routerAdd("DELETE", "/api/v1/{kind}/{ref}/access/{principal_kind}/{principal}", (e) =>
  require(__hooks + "/app_sr_routes.js").access(e, "delete"),
)
routerAdd("GET", "/api/v1/keys", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "list"))
routerAdd("POST", "/api/v1/keys", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "create"))
routerAdd("PATCH", "/api/v1/keys/{id}", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "update"))
routerAdd("DELETE", "/api/v1/keys/{id}", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "delete"))
routerAdd("POST", "/api/v1/keys/{id}/rotate", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "rotate"))
routerAdd("POST", "/api/v1/keys/{id}/s3", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "s3"))
routerAdd("DELETE", "/api/v1/keys/{id}/s3", (e) => require(__hooks + "/app_sr_routes.js").keys(e, "s3_revoke"))
routerAdd("GET", "/api/v1/{kind}/{ref}/history", (e) => require(__hooks + "/app_sr_routes.js").history(e))
routerAdd("GET", "/api/v1/{kind}/{ref}/changes", (e) => require(__hooks + "/app_sr_routes.js").history(e))
routerAdd("GET", "/api/v1/tables/{ref}/rows/{id}/history", (e) =>
  require(__hooks + "/app_sr_routes.js").history(e, true),
)
routerAdd("GET", "/api/v1/recycle-bin", (e) => require(__hooks + "/app_sr_routes.js").recycle(e, "list"))
routerAdd("POST", "/api/v1/recycle-bin/{id}/restore", (e) =>
  require(__hooks + "/app_sr_routes.js").recycle(e, "restore"),
)
routerAdd("GET", "/api/v1/users", (e) => require(__hooks + "/app_sr_routes.js").users(e))
