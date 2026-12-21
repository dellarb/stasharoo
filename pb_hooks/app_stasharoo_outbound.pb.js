// Outbound destinations. Management routes need a normal session or key; delivery runs from a cron job.
routerAdd("GET","/api/v1/outbound",e=>require(__hooks+"/app_sr_outbound.js").manage(e,"list"))
routerAdd("POST","/api/v1/outbound",e=>require(__hooks+"/app_sr_outbound.js").manage(e,"create"))
routerAdd("PATCH","/api/v1/outbound/{id}",e=>require(__hooks+"/app_sr_outbound.js").manage(e,"update"))
routerAdd("DELETE","/api/v1/outbound/{id}",e=>require(__hooks+"/app_sr_outbound.js").manage(e,"delete"))
cronAdd("stasharoo_outbound","* * * * *",()=>require(__hooks+"/app_sr_outbound.js").tick($app))
