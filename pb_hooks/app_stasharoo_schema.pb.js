routerAdd("POST", "/api/v1/tables/{ref}/schema/preview", (e) =>
  require(__hooks + "/app_sr_schema_edit.js").route(e, "preview"),
)
routerAdd("PATCH", "/api/v1/tables/{ref}/columns/{field}", (e) =>
  require(__hooks + "/app_sr_schema_edit.js").route(e, "update"),
)
routerAdd("DELETE", "/api/v1/tables/{ref}/columns/{field}", (e) =>
  require(__hooks + "/app_sr_schema_edit.js").route(e, "delete"),
)
