routerAdd("PUT", "/api/v1/{kind}/{ref}/publication", (e) => require(__hooks + "/app_sr_public.js").publication(e))
routerAdd("POST", "/api/v1/{kind}/{ref}/share-links", (e) => require(__hooks + "/app_sr_public.js").links(e, "create"))
routerAdd("DELETE", "/api/v1/{kind}/{ref}/share-links", (e) =>
  require(__hooks + "/app_sr_public.js").links(e, "delete"),
)
routerAdd("GET", "/public/v1/tables/{ref}/schema", (e) =>
  require(__hooks + "/app_sr_public.js").publicTable(e, "schema"),
)
routerAdd("GET", "/public/v1/tables/{ref}/rows", (e) => require(__hooks + "/app_sr_public.js").publicTable(e, "list"))
routerAdd("GET", "/public/v1/tables/{ref}/rows/{id}", (e) =>
  require(__hooks + "/app_sr_public.js").publicTable(e, "row"),
)
routerAdd("GET", "/public/v1/buckets/{ref}/files", (e) => require(__hooks + "/app_sr_public.js").publicList(e))
routerAdd("GET", "/share/{token}", (e) => require(__hooks + "/app_sr_public.js").sharedList(e))
routerAdd("GET", "/public/v1/tables/{ref}/rows/{id}/attachments/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-attachment"),
)
routerAdd("HEAD", "/public/v1/tables/{ref}/rows/{id}/attachments/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-attachment"),
)
routerAdd("GET", "/public/v1/buckets/{ref}/files/{id}/content", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-id"),
)
routerAdd("HEAD", "/public/v1/buckets/{ref}/files/{id}/content", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-id"),
)
routerAdd("GET", "/public/v1/buckets/{ref}/content/{path...}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-path"),
)
routerAdd("HEAD", "/public/v1/buckets/{ref}/content/{path...}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "public-path"),
)
routerAdd("GET", "/share/{token}/file", (e) => require(__hooks + "/app_sr_public.js").content(e, "share-file"))
routerAdd("HEAD", "/share/{token}/file", (e) => require(__hooks + "/app_sr_public.js").content(e, "share-file"))
routerAdd("GET", "/share/{token}/files/{id}", (e) => require(__hooks + "/app_sr_public.js").content(e, "share-bucket"))
routerAdd("HEAD", "/share/{token}/files/{id}", (e) => require(__hooks + "/app_sr_public.js").content(e, "share-bucket"))
routerAdd("GET", "/share/{token}/attachments/{id}/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "share-attachment"),
)
routerAdd("HEAD", "/share/{token}/attachments/{id}/{field}/{file}", (e) =>
  require(__hooks + "/app_sr_public.js").content(e, "share-attachment"),
)
