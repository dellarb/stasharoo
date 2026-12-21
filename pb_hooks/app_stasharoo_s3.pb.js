// S3-compatible API (disabled until an administrator sets s3_enabled). Path-style: /s3/{bucket}/{key...}.
// 142606336 = 136 MiB: the 128 MiB object cap plus aws-chunked framing; the real limit is enforced in app_sr_s3.js.
// PocketBase's own token loader rejects any Authorization header it cannot verify, and every SigV4 client sends
// one. Before it runs, move SigV4 credentials on /s3 paths to X-Stasharoo-S3-Auth; app_sr_s3.js reads that.
routerUse(new Middleware(e=>{
  const path=e.request.url.path
  if(path==="/s3"||path.startsWith("/s3/")){
    const auth=e.request.header.get("Authorization")||""
    e.request.header.del("X-Stasharoo-S3-Auth")
    if(auth.startsWith("AWS4-HMAC-SHA256 ")){e.request.header.set("X-Stasharoo-S3-Auth",auth);e.request.header.del("Authorization")}
  }
  return e.next()
},-2000000000,"stasharoo_s3_auth"))
routerAdd("GET","/s3/{bucket}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("GET","/s3/{bucket}/{key...}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("HEAD","/s3/{bucket}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("HEAD","/s3/{bucket}/{key...}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("PUT","/s3/{bucket}",e=>require(__hooks+"/app_sr_s3.js").handle(e),$apis.bodyLimit(142606336))
routerAdd("PUT","/s3/{bucket}/{key...}",e=>require(__hooks+"/app_sr_s3.js").handle(e),$apis.bodyLimit(142606336))
routerAdd("DELETE","/s3/{bucket}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("DELETE","/s3/{bucket}/{key...}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("POST","/s3/{bucket}",e=>require(__hooks+"/app_sr_s3.js").handle(e),$apis.bodyLimit(142606336))
routerAdd("POST","/s3/{bucket}/{key...}",e=>require(__hooks+"/app_sr_s3.js").handle(e),$apis.bodyLimit(142606336))
routerAdd("GET","/s3",e=>require(__hooks+"/app_sr_s3.js").handle(e))
routerAdd("GET","/s3/{$}",e=>require(__hooks+"/app_sr_s3.js").handle(e))
cronAdd("stasharoo_s3_cleanup","43 * * * *",()=>require(__hooks+"/app_sr_s3.js").cleanup($app))
