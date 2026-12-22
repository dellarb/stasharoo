routerAdd("GET", "/api/v1/tables/{ref}/aggregate", (e) => {
  const rt = require(__hooks + "/app_sr_routes.js")
  return rt.read(e, (app, p) => require(__hooks + "/app_sr_query.js").aggregate(e, app, p, rt.ref(e, app, p, "tables")))
})
