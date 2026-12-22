routerAdd("GET", "/api/v1/{kind}/{ref}/package", (e) => require(__hooks + "/app_sr_packages.js").route(e, "export"))
routerAdd("POST", "/api/v1/{kind}/{ref}/clone", (e) => require(__hooks + "/app_sr_packages.js").route(e, "clone"))
routerAdd(
  "POST",
  "/api/v1/packages/import",
  (e) => require(__hooks + "/app_sr_packages.js").route(e, "import"),
  $apis.bodyLimit(9437184),
)
routerAdd("GET", "/api/v1/buckets/{ref}/exports", (e) => require(__hooks + "/app_sr_packages.js").route(e, "bucketZip"))
