routerAdd("POST", "/api/v1/tables/{ref}/rollback/preview", (e) =>
  require(__hooks + "/app_sr_recovery.js").route(e, false),
)
routerAdd("POST", "/api/v1/tables/{ref}/rollback", (e) => require(__hooks + "/app_sr_recovery.js").route(e, true))
routerAdd(
  "POST",
  "/api/v1/tables/{ref}/imports/preview",
  (e) => require(__hooks + "/app_sr_import.js").route(e, false),
  $apis.bodyLimit(9437184),
)
routerAdd(
  "POST",
  "/api/v1/tables/{ref}/imports",
  (e) => require(__hooks + "/app_sr_import.js").route(e, true),
  $apis.bodyLimit(9437184),
)
routerAdd("GET", "/api/v1/tables/{ref}/exports", (e) => require(__hooks + "/app_sr_import.js").exportsRoute(e))

routerAdd(
  "POST",
  "/api/v1/imports/inspect",
  (e) => require(__hooks + "/app_sr_import.js").inspect(e),
  $apis.bodyLimit(9437184),
)
routerAdd(
  "POST",
  "/api/v1/tables/import",
  (e) => require(__hooks + "/app_sr_import.js").newTable(e),
  $apis.bodyLimit(9437184),
)

routerAdd(
  "POST",
  "/api/v1/tables/{ref}/imports/inspect",
  (e) => require(__hooks + "/app_sr_import.js").inspect(e),
  $apis.bodyLimit(9437184),
)
