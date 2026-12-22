// Outbound destinations. Management routes need a normal session or key; delivery runs from a cron job.
routerAdd("GET", "/api/v1/outbound", (e) => require(__hooks + "/app_sr_outbound.js").manage(e, "list"))
routerAdd("POST", "/api/v1/outbound", (e) => require(__hooks + "/app_sr_outbound.js").manage(e, "create"))
routerAdd("PATCH", "/api/v1/outbound/{id}", (e) => require(__hooks + "/app_sr_outbound.js").manage(e, "update"))
routerAdd("DELETE", "/api/v1/outbound/{id}", (e) => require(__hooks + "/app_sr_outbound.js").manage(e, "delete"))
routerAdd("POST", "/api/v1/outbound/{id}/replay", (e) => require(__hooks + "/app_sr_outbound.js").manage(e, "replay"))
routerAdd("POST", "/api/v1/outbound/{id}/receivers", (e) =>
  require(__hooks + "/app_sr_outbound.js").manage(e, "receiver_create"),
)
routerAdd("DELETE", "/api/v1/outbound/{id}/receivers/{key}", (e) =>
  require(__hooks + "/app_sr_outbound.js").manage(e, "receiver_revoke"),
)
// Poll feed: the receiver's own request, authenticated only by its feed key (X-Stasharoo-Feed-Key).
routerAdd("GET", "/outbound/v1/feed", (e) => require(__hooks + "/app_sr_outbound_feed.js").feed(e))
routerAdd("POST", "/outbound/v1/feed", (e) => require(__hooks + "/app_sr_outbound_feed.js").feed(e))
// Wake waiting pollers once an event has committed.
onRecordAfterCreateSuccess((e) => {
  e.app.store().set("outbound:seq", Date.now() + Math.random())
  e.next()
}, "sr_outbound_items")
cronAdd("stasharoo_outbound_prune", "*/10 * * * *", () => require(__hooks + "/app_sr_outbound.js").sweep($app))
cronAdd("stasharoo_outbound", "* * * * *", () => require(__hooks + "/app_sr_outbound.js").tick($app))
