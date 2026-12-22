routerAdd("GET", "/api/v1/buckets/{ref}/files", (e) => require(__hooks + "/app_sr_files.js").fileRoute(e, "list"))
routerAdd(
  "POST",
  "/api/v1/buckets/{ref}/files",
  (e) => require(__hooks + "/app_sr_files.js").fileRoute(e, "create"),
  $apis.bodyLimit(1073741824 + 1048576),
)
routerAdd("POST", "/api/v1/buckets/{ref}/folders", (e) => require(__hooks + "/app_sr_files.js").fileRoute(e, "folder"))
routerAdd("GET", "/api/v1/buckets/{ref}/files/{id}", (e) => require(__hooks + "/app_sr_files.js").fileRoute(e, "get"))
routerAdd("PATCH", "/api/v1/buckets/{ref}/files/{id}", (e) =>
  require(__hooks + "/app_sr_files.js").fileRoute(e, "update"),
)
routerAdd("DELETE", "/api/v1/buckets/{ref}/files/{id}", (e) =>
  require(__hooks + "/app_sr_files.js").fileRoute(e, "delete"),
)
routerAdd(
  "PUT",
  "/api/v1/buckets/{ref}/files/{id}/content",
  (e) => require(__hooks + "/app_sr_files.js").fileRoute(e, "replace"),
  $apis.bodyLimit(1073741824 + 1048576),
)
routerAdd("GET", "/api/v1/buckets/{ref}/files/{id}/content", (e) =>
  require(__hooks + "/app_sr_files.js").downloadRoute(e),
)
routerAdd("HEAD", "/api/v1/buckets/{ref}/files/{id}/content", (e) =>
  require(__hooks + "/app_sr_files.js").downloadRoute(e),
)
routerAdd("GET", "/api/v1/buckets/{ref}/content/{path...}", (e) =>
  require(__hooks + "/app_sr_files.js").downloadRoute(e, true),
)
routerAdd("HEAD", "/api/v1/buckets/{ref}/content/{path...}", (e) =>
  require(__hooks + "/app_sr_files.js").downloadRoute(e, true),
)
routerAdd(
  "POST",
  "/api/v1/tables/{ref}/rows/{id}/attachments/{field}",
  (e) => require(__hooks + "/app_sr_files.js").attachment(e, "upload"),
  $apis.bodyLimit(22020096),
)
routerAdd("GET", "/api/v1/tables/{ref}/rows/{id}/attachments/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_files.js").attachment(e, "download"),
)
routerAdd("HEAD", "/api/v1/tables/{ref}/rows/{id}/attachments/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_files.js").attachment(e, "download"),
)
routerAdd("DELETE", "/api/v1/tables/{ref}/rows/{id}/attachments/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_files.js").attachment(e, "delete"),
)
onFileDownloadRequest((e) => {
  if (e.record.collection().name.startsWith("sr_data_") && !e.hasSuperuserAuth())
    throw new ForbiddenError("Use the Stasharoo file API")
  return e.next()
})
