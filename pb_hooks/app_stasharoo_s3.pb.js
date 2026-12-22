// S3-compatible API (disabled until an administrator sets s3_enabled). Path-style at /s3/{bucket}/{key...}
// and, when s3_root_endpoint is enabled, at the root (/{bucket}/{key...}) for clients such as restic.
// PocketBase's own token loader rejects any Authorization header it cannot verify, and every SigV4 client sends
// one. Before it runs, move SigV4 credentials on S3 paths to X-Stasharoo-S3-Auth; app_sr_s3.js reads that.
// Root S3 is handled by this early middleware so it runs before the default 32 MiB body limit and never
// registers wildcard routes that would shadow the SPA or REST routes.
routerUse(
  new Middleware(
    (e) => {
      const path = e.request.url.path,
        auth = e.request.header.get("Authorization") || ""
      if (path === "/s3" || path.startsWith("/s3/")) {
        e.request.header.del("X-Stasharoo-S3-Auth")
        if (auth.startsWith("AWS4-HMAC-SHA256 ")) {
          e.request.header.set("X-Stasharoo-S3-Auth", auth)
          e.request.header.del("Authorization")
        }
        return e.next()
      }
      const looksS3 =
        auth.startsWith("AWS4-HMAC-SHA256 ") || (e.request.url.rawQuery || "").indexOf("X-Amz-Algorithm=") >= 0
      if (looksS3) {
        try {
          if (
            require(__hooks + "/app_sr_s3.js").rootPathAllowed(path) &&
            require(__hooks + "/app_sr_admin.js").settings(e.app).s3_root_endpoint
          ) {
            e.request.header.del("X-Stasharoo-S3-Auth")
            if (auth.startsWith("AWS4-HMAC-SHA256 ")) {
              e.request.header.set("X-Stasharoo-S3-Auth", auth)
              e.request.header.del("Authorization")
            }
            return require(__hooks + "/app_sr_s3.js").handleRoot(e)
          }
        } catch (error) {
          return e.json(error.status || 500, { error: error.message || "S3 request failed" })
        }
      }
      return e.next()
    },
    -2000000000,
    "stasharoo_s3_auth",
  ),
)
routerAdd("GET", "/s3/{bucket}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("GET", "/s3/{bucket}/{key...}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("HEAD", "/s3/{bucket}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("HEAD", "/s3/{bucket}/{key...}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("PUT", "/s3/{bucket}", (e) => require(__hooks + "/app_sr_s3.js").handle(e), $apis.bodyLimit(0))
routerAdd("PUT", "/s3/{bucket}/{key...}", (e) => require(__hooks + "/app_sr_s3.js").handle(e), $apis.bodyLimit(0))
routerAdd("DELETE", "/s3/{bucket}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("DELETE", "/s3/{bucket}/{key...}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("POST", "/s3/{bucket}", (e) => require(__hooks + "/app_sr_s3.js").handle(e), $apis.bodyLimit(0))
routerAdd("POST", "/s3/{bucket}/{key...}", (e) => require(__hooks + "/app_sr_s3.js").handle(e), $apis.bodyLimit(0))
routerAdd("GET", "/s3", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
routerAdd("GET", "/s3/{$}", (e) => require(__hooks + "/app_sr_s3.js").handle(e))
cronAdd("stasharoo_s3_cleanup", "43 * * * *", () => require(__hooks + "/app_sr_s3.js").cleanup($app))
