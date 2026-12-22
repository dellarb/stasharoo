// Inbound webhooks. Management routes need a normal session or key; /inbound/v1 uses its own source credential.
routerAdd("GET", "/api/v1/inbound", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "list"))
routerAdd("POST", "/api/v1/inbound", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "create"))
routerAdd("GET", "/api/v1/inbound/tables", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "tables"))
routerAdd("POST", "/api/v1/inbound/preview", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "preview"))
routerAdd("PATCH", "/api/v1/inbound/{id}", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "update"))
routerAdd("DELETE", "/api/v1/inbound/{id}", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "delete"))
routerAdd("POST", "/api/v1/inbound/{id}/rotate", (e) => require(__hooks + "/app_sr_inbound.js").manage(e, "rotate"))
for (const m of ["POST", "GET", "PUT", "PATCH", "DELETE"]) {
  routerAdd(m, "/inbound/v1/{source}", (e) => require(__hooks + "/app_sr_inbound.js").receive(e))
  routerAdd(m, "/inbound/v1/{source}/{secret}", (e) => require(__hooks + "/app_sr_inbound.js").receive(e))
}
