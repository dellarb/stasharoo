// S3-compatible API (path-style, /s3/{bucket}/{key}) over existing Stasharoo buckets.
// Objects are ordinary bucket rows, so the UI, REST API and S3 always agree; permissions, quota,
// file_config rules and audit events are the same ones the REST file routes use.
const a=require(__hooks+"/app_sr_auth.js"),sig=require(__hooks+"/app_sr_sigv4.js"),files=require(__hooks+"/app_sr_files.js"),meta=require(__hooks+"/app_sr_file_meta.js"),admin=require(__hooks+"/app_sr_admin.js")
const err=sig.err,enc=sig.enc,NS=' xmlns="http://s3.amazonaws.com/doc/2006-03-01/"'
const esc=s=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;")
const unesc=s=>String(s).replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16))).replace(/&amp;/g,"&")
const tag=(n,v)=>"<"+n+">"+esc(v)+"</"+n+">"
const iso=s=>String(s).replace(" ","T").replace(/Z?$/,"Z").replace(/(\.\d{3})\d*Z$/,"$1Z")
const succ=s=>s.slice(0,-1)+String.fromCharCode(s.charCodeAt(s.length-1)+1)
const text=b=>{try{return decodeURIComponent(Array.from(b,x=>"%"+x.toString(16).padStart(2,"0")).join(""))}catch{err(400,"MalformedXML","Body is not valid UTF-8")}}
const q64=s=>s.replace(/^"|"$/g,"").replace(/&quot;/g,"")
function xml(e,status,body){e.response.header().set("Content-Type","application/xml");return e.string(status,'<?xml version="1.0" encoding="UTF-8"?>'+body)}
function failure(e,error,rid){
  let status=error&&error.status||500,code=error&&error.code,message=error&&error.message
  if(!(error&&error.s3)){
    if(status===403)code="AccessDenied";else if(status===404)code="NoSuchKey";else if(status===409)code="OperationAborted"
    else if(status===413){status=400;code="EntityTooLarge"}else if(status===422){status=400;code="InvalidArgument"}else if(status>=400&&status<500)code="InvalidRequest"
    else{console.warn("S3 internal error: "+message);status=500;code="InternalError";message="We encountered an internal error. Please try again."}
  }
  e.response.header().set("x-amz-request-id",rid)
  return xml(e,status,"<Error>"+tag("Code",code)+tag("Message",message)+tag("RequestId",rid)+"</Error>")
}
function authenticate(e,app){
  let key=null
  const req={method:e.request.method,path:e.request.url.path,rawQuery:e.request.url.rawQuery,host:e.request.host,header:n=>e.request.header.get(n==="Authorization"?"X-Stasharoo-S3-Auth":n)||""}
  const au=sig.verify(req,id=>{
    const k=/^[a-z0-9]{15}$/.test(id)?a.byId(app,"sr_keys",id):null
    if(!k||!k.getBool("enabled")||!k.getString("s3_secret")||(k.getString("expires")&&Date.parse(k.getString("expires"))<=Date.now()))return null
    key=k;return k.getString("s3_secret")
  },Date.now(),$security.equal)
  if(!key.getString("last_used")||Date.now()-Date.parse(key.getString("last_used"))>60000)a.save(app,"sr_keys",{last_used:new Date().toISOString()},key)
  au.principal={kind:"key",id:key.id,admin:key.getBool("administrator"),manager:key.getString("manager"),global:a.json(key,"global_grants",{}),provision:a.json(key,"provision",[])}
  return au
}
function bucketOf(app,p,name){
  const r=a.first(app,"sr_resources","kind = 'buckets' && slug = {:s} && trashed_at = ''",{s:name})
  if(!r||!a.effective(app,p,r).length)err(404,"NoSuchBucket","The specified bucket does not exist")
  return r
}
function keyPath(key){try{return files.canonical(key)}catch(x){err(400,"InvalidArgument","Unsupported object key: "+x.message)}}
function etagOf(row){return '"'+(row.getString("etag")||row.getString("sha256")||$security.md5(row.id+":"+row.getInt("revision")))+'"'}
function limit(app,r){const cfg=meta.config(r);return Math.min(admin.settings(app).s3_max_object_bytes,cfg.max_size||Infinity)}
function tooLarge(){err(400,"EntityTooLarge","Your proposed upload exceeds the maximum allowed object size")}
// Request body: raw, or aws-chunked (signed or unsigned, optional trailer). Chunk signatures and trailing
// checksums are not verified; the request signature binds the headers and a small body hash is checked.
function readBody(e,au,max){
  const h=n=>e.request.header.get(n)||"",body=e.request.body,streaming=au.payload.startsWith("STREAMING-")
  let data
  if(streaming){
    const total=Number(h("x-amz-decoded-content-length"));if(!Number.isInteger(total)||total<0)err(411,"MissingContentLength","x-amz-decoded-content-length is required")
    if(total>max)tooLarge()
    data=new Uint8Array(total);let off=0
    const line=()=>{let s="";for(;;){const b=toBytes(body,1);if(!b.length)err(400,"IncompleteBody","Truncated chunked body");if(b[0]===10)return s;if(b[0]!==13)s+=String.fromCharCode(b[0]);if(s.length>2048)err(400,"InvalidRequest","Malformed chunk header")}}
    for(;;){
      const size=parseInt(line().split(";")[0],16);if(!Number.isInteger(size)||size<0||off+size>total)err(400,"InvalidRequest","Malformed chunk")
      if(size===0){for(let t=line();t!=="";t=line());break}
      const chunk=toBytes(body,size);if(chunk.length!==size)err(400,"IncompleteBody","Truncated chunk");data.set(chunk,off);off+=size;toBytes(body,2)
    }
    if(off!==total)err(400,"IncompleteBody","Body shorter than x-amz-decoded-content-length")
  }else{
    const n=Number(e.request.contentLength);if(n>max)tooLarge()
    data=n===0?new Uint8Array(0):toBytes(body,n>0?n:max+1)
    if(data.length>max)tooLarge();if(n>0&&data.length!==n)err(400,"IncompleteBody","Fewer bytes than Content-Length")
  }
  if(/^[a-f0-9]{64}$/.test(au.payload)&&data.length<=32768&&require(__hooks+"/app_sr_archive.js").sha256(data)!==au.payload)err(400,"XAmzContentSHA256Mismatch","The provided x-amz-content-sha256 header does not match the computed value")
  return data
}
function headers(e,au){
  const h=n=>e.request.header.get(n)||"",m={user:{}}
  for(const [k,n] of [["ct","Content-Type"],["cc","Cache-Control"],["cd","Content-Disposition"],["ce","Content-Encoding"],["cl","Content-Language"],["ex","Expires"]])if(h(n)){if(h(n).length>512)err(400,"InvalidArgument","Header too long: "+n);m[k]=h(n)}
  let size=0
  for(const l of au.signed){if(l.startsWith("x-amz-meta-")){const v=e.request.header.get(l);size+=l.length+v.length;if(size>4096)err(400,"MetadataTooLarge","Metadata exceeds 4 KiB");m.user[l.slice(11)]=v}}
  return m
}
function ensureParents(app,p,r,c,path){
  const parts=path.split("/");parts.pop();let prefix=""
  for(const part of parts){
    prefix=prefix?prefix+"/"+part:part
    const row=a.first(app,c.id,"path = {:p}",{p:prefix})
    if(row&&!row.getBool("folder"))err(409,"InvalidRequest","A parent of this key is an object")
    if(!row){a.requirePerm(app,p,r,"create");const f=a.save(app,c.id,{path:prefix,folder:true,revision:1,created_by:p.kind+":"+p.id,updated_by:p.kind+":"+p.id});a.event(app,p,r,"folder_created",f.id,{after:files.info(f),via:"s3"})}
  }
}
// Create or replace one object (or, for a trailing-slash key, a folder). Runs inside a transaction.
function store(app,p,r,path,data,hdr,etag,folder=false){
  const c=a.backing(app,r),actor=p.kind+":"+p.id,old=a.first(app,c.id,"path = {:p}",{p:path})
  if(old&&old.getBool("folder")!==folder)err(409,"InvalidRequest","A "+(old.getBool("folder")?"folder":"file")+" already exists at this key")
  if(folder&&old)return old
  a.requirePerm(app,p,r,old?"update":"create")
  ensureParents(app,p,r,c,path)
  if(folder){const f=a.save(app,c.id,{path,folder:true,revision:1,created_by:actor,updated_by:actor});a.event(app,p,r,"folder_created",f.id,{after:files.info(f),via:"s3"});return f}
  const head=[];for(let i=0;i<Math.min(16,data.length);i++)head.push(data[i])
  const type=meta.mime(head),name=path.split("/").pop(),cfg=meta.config(r)
  if(data.length>limit(app,r))tooLarge()
  if(cfg.mime_types&&cfg.mime_types.length&&!cfg.mime_types.includes(type))err(400,"InvalidArgument","File MIME not allowed")
  if(cfg.extensions&&cfg.extensions.length&&!cfg.extensions.some(x=>name.toLowerCase().endsWith("."+x)))err(400,"InvalidArgument","File extension not allowed")
  admin.enforceGrowth(app,data.length)
  const values={path,folder:false,description:old?old.getString("description"):"",blob:$filesystem.fileFromBytes(data,"object"),original_name:name.slice(0,255),byte_size:data.length,mime_type:type,sha256:"",etag,s3_meta:hdr,revision:old?old.getInt("revision")+1:1,updated_by:actor}
  if(!old)values.created_by=actor
  const before=old?files.info(old):null
  if(old)files.clearShare(app,r,old.id)
  const row=a.save(app,c.id,values,old||undefined)
  a.event(app,p,r,old?"file_replaced":"file_created",row.id,Object.assign(before?{before}:{},{after:files.info(row),via:"s3"}))
  return row
}
function remove(app,p,r,path,folder=false){
  const c=a.backing(app,r),row=a.first(app,c.id,"path = {:p}",{p:path});if(!row||row.getBool("folder")!==folder)return false
  a.requirePerm(app,p,r,"delete")
  if(row.getBool("folder")&&a.list(app,c.id,"path ~ {:q}",{q:path+"/"},"",50).some(x=>x.getString("path").startsWith(path+"/")))return false
  files.clearShare(app,r,row.id);a.event(app,p,r,"file_deleted",row.id,{before:files.info(row),via:"s3"});app.delete(row);return true
}
function tx(e,fn){let out;e.app.runInTransaction(app=>{out=fn(app)});return out}
function stream(e,app,row,presigned){
  const m=a.json(row,"s3_meta",{}),h=e.response.header(),type=m.ct||row.getString("mime_type")||"application/octet-stream",safe=/^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(row.getString("mime_type"))
  h.set("Cache-Control",m.cc||"private, no-store");h.set("X-Content-Type-Options","nosniff");h.set("Content-Security-Policy","default-src 'none'; sandbox")
  h.set("ETag",etagOf(row));h.set("Content-Type",type);if(m.ce)h.set("Content-Encoding",m.ce);if(m.cl)h.set("Content-Language",m.cl);if(m.ex)h.set("Expires",m.ex)
  h.set("Content-Disposition",m.cd||((safe&&!presigned?"inline":"attachment")+"; filename*=UTF-8''"+encodeURIComponent(row.getString("original_name"))))
  for(const k of Object.keys(m.user||{}))h.set("x-amz-meta-"+k,m.user[k])
  if(!m.cd&&!(safe&&!presigned))e.request.url.rawQuery=(e.request.url.rawQuery?e.request.url.rawQuery+"&":"")+"download=1"
  const fs=app.newFilesystem()
  try{return fs.serve(e.response,e.request,row.baseFilesPath()+"/"+row.getString("blob"),row.getString("original_name"))}finally{fs.close()}
}
function getObject(e,app,p,r,path,au,folder){
  a.requirePerm(app,p,r,"read")
  const row=a.first(app,a.backing(app,r).id,"path = {:p}",{p:path})
  if(!row||row.getBool("folder")!==folder)err(404,"NoSuchKey","The specified key does not exist.")
  if(folder){const h=e.response.header();h.set("ETag",'"d41d8cd98f00b204e9800998ecf8427e"');h.set("Content-Type","application/x-directory");return e.string(200,"")}
  return stream(e,app,row,au.presigned)
}
function listBuckets(e,app,p){
  const out=a.list(app,"sr_resources","kind = 'buckets' && trashed_at = ''",{},"slug",1000).filter(r=>a.effective(app,p,r).length)
  return xml(e,200,"<ListAllMyBucketsResult"+NS+"><Owner>"+tag("ID",p.manager||p.id)+tag("DisplayName",p.manager||p.id)+"</Owner><Buckets>"+out.map(r=>"<Bucket>"+tag("Name",r.getString("slug"))+tag("CreationDate",iso(r.getString("created")))+"</Bucket>").join("")+"</Buckets></ListAllMyBucketsResult>")
}
function listObjects(e,app,p,r,q){
  a.requirePerm(app,p,r,"read")
  const v2=q["list-type"]==="2",prefix=q.prefix||"",delim=q.delimiter||"",max=q["max-keys"]===undefined?1000:Number(q["max-keys"]),url=q["encoding-type"]==="url",k=s=>url?enc(s).replace(/%2F/g,"/"):s
  if(!Number.isInteger(max)||max<0||delim.length>16||prefix.length>1024)err(400,"InvalidArgument","Invalid list parameter")
  const c=a.backing(app,r),hi=prefix?succ(prefix):""
  let lo=prefix,inc=true
  const token=v2?q["continuation-token"]:"",start=v2?q["start-after"]:q.marker
  if(token){if(!/^[ie]/.test(token))err(400,"InvalidArgument","Invalid continuation token");lo=token.slice(1);inc=token[0]==="i"}
  else if(start&&start>=prefix){if(!v2&&delim&&start.endsWith(delim)){lo=succ(start);inc=true}else{lo=start;inc=false}}
  const out=[];let truncated=false,next="",restart
  scan:for(;;){
    const rows=max?a.list(app,c.id,"folder = false && path "+(inc?">=":">")+" {:lo}"+(hi?" && path < {:hi}":""),{lo,hi},"path",1000):[]
    restart=false
    for(const row of rows){
      const path=row.getString("path"),rest=path.slice(prefix.length),i=delim?rest.indexOf(delim):-1
      if(out.length===max){truncated=true;break scan}
      if(i>=0){const cp=prefix+rest.slice(0,i+delim.length);out.push({cp});lo=succ(cp);inc=true;next="i"+lo;restart=true;break}
      out.push({row});lo=path;inc=false;next="e"+path
    }
    if(!restart&&rows.length<1000)break
  }
  const objects=out.filter(x=>x.row),prefixes=out.filter(x=>x.cp)
  let body="<ListBucketResult"+NS+">"+tag("Name",r.getString("slug"))+tag("Prefix",k(prefix))+(delim?tag("Delimiter",delim):"")+tag("MaxKeys",max)+(url?tag("EncodingType","url"):"")+tag("IsTruncated",truncated)
  if(v2){body+=tag("KeyCount",out.length)+(token?tag("ContinuationToken",token):"")+(start?tag("StartAfter",start):"")+(truncated?tag("NextContinuationToken",next):"")}
  else{body+=tag("Marker",q.marker||"")+(truncated&&delim?tag("NextMarker",next[0]==="i"?out[out.length-1].cp:out[out.length-1].row.getString("path")):"")}
  body+=objects.map(x=>"<Contents>"+tag("Key",k(x.row.getString("path")))+tag("LastModified",iso(x.row.getString("updated")))+tag("ETag",etagOf(x.row))+tag("Size",x.row.getInt("byte_size"))+tag("StorageClass","STANDARD")+"</Contents>").join("")
  body+=prefixes.map(x=>"<CommonPrefixes>"+tag("Prefix",k(x.cp))+"</CommonPrefixes>").join("")
  return xml(e,200,body+"</ListBucketResult>")
}
function deleteObjects(e,app,p,r,au){
  const xmlText=text(readBody(e,au,1048576)),keys=[...xmlText.matchAll(/<Object>([\s\S]*?)<\/Object>/g)].map(m=>/<Key>([\s\S]*?)<\/Key>/.exec(m[1])).filter(Boolean).map(m=>unesc(m[1]))
  if(!keys.length||keys.length>1000)err(400,"MalformedXML","Between 1 and 1000 keys are required")
  const quiet=/<Quiet>\s*true\s*<\/Quiet>/i.test(xmlText),done=[],errors=[]
  tx(e,t=>{for(const key of keys){try{let path=null;try{path=files.canonical(key.replace(/\/$/,""))}catch{}if(path)remove(t,p,r,path,key.endsWith("/"));done.push(key)}catch(x){if(x.status===403)errors.push([key,"AccessDenied","Access Denied"]);else throw x}}})
  return xml(e,200,"<DeleteResult"+NS+">"+(quiet?"":done.map(x=>"<Deleted>"+tag("Key",x)+"</Deleted>").join(""))+errors.map(x=>"<Error>"+tag("Key",x[0])+tag("Code",x[1])+tag("Message",x[2])+"</Error>").join("")+"</DeleteResult>")
}
function copyObject(e,app,p,r,path,hdr){
  let src=e.request.header.get("x-amz-copy-source").split("?")[0];try{src=decodeURIComponent(src)}catch{err(400,"InvalidArgument","Invalid x-amz-copy-source")}
  src=src.replace(/^\//,"");const i=src.indexOf("/");if(i<1)err(400,"InvalidArgument","Invalid x-amz-copy-source")
  const sr=bucketOf(app,p,src.slice(0,i));a.requirePerm(app,p,sr,"read")
  const from=keyPath(src.slice(i+1)),row=a.first(app,a.backing(app,sr).id,"path = {:p}",{p:from})
  if(!row||row.getBool("folder"))err(404,"NoSuchKey","The specified key does not exist.")
  const replace=(e.request.header.get("x-amz-metadata-directive")||"COPY").toUpperCase()==="REPLACE"
  if(sr.id===r.id&&from===path&&!replace)err(400,"InvalidRequest","This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata")
  if(row.getInt("byte_size")>limit(app,r))tooLarge()
  const fs=app.newFilesystem();let data
  try{const rd=fs.getReader(row.baseFilesPath()+"/"+row.getString("blob"));try{data=toBytes(rd,row.getInt("byte_size")+1)}finally{rd.close()}}finally{fs.close()}
  const out=tx(e,t=>store(t,p,r,path,data,replace?hdr:a.json(row,"s3_meta",{user:{}}),a.secret()))
  return xml(e,200,"<CopyObjectResult"+NS+">"+tag("LastModified",iso(out.getString("updated")))+tag("ETag",etagOf(out))+"</CopyObjectResult>")
}
function upload(app,id,r,path){
  const u=id?a.byId(app,"sr_s3_uploads",id):null
  if(!u||u.getString("resource")!==r.id||u.getString("path")!==path)err(404,"NoSuchUpload","The specified multipart upload does not exist")
  return u
}
function dropUpload(app,u){for(const part of a.list(app,"sr_s3_parts","upload = {:u}",{u:u.id},"",10001))app.delete(part);app.delete(u)}
function multipart(e,app,p,r,path,q,au,method){
  const id=q.uploadId
  if(method==="POST"&&"uploads" in q){
    a.requirePerm(app,p,r,"create");const hdr=headers(e,au),u=a.save(app,"sr_s3_uploads",{resource:r.id,path,actor:p.kind+":"+p.id,meta:hdr})
    return xml(e,200,"<InitiateMultipartUploadResult"+NS+">"+tag("Bucket",r.getString("slug"))+tag("Key",path)+tag("UploadId",u.id)+"</InitiateMultipartUploadResult>")
  }
  const u=upload(app,id,r,path)
  if(method==="DELETE"){tx(e,t=>dropUpload(t,upload(t,id,r,path)));return e.noContent(204)}
  if(method==="PUT"){
    const n=Number(q.partNumber);if(!Number.isInteger(n)||n<1||n>10000)err(400,"InvalidArgument","Part number must be between 1 and 10000")
    a.requirePerm(app,p,r,"create")
    const max=limit(app,r),have=a.list(app,"sr_s3_parts","upload = {:u}",{u:u.id},"",10001),used=have.filter(x=>x.getInt("number")!==n).reduce((s,x)=>s+x.getInt("size"),0)
    const data=readBody(e,au,max-used);admin.enforceGrowth(app,data.length)
    const etag=a.secret();tx(e,t=>a.save(t,"sr_s3_parts",{upload:u.id,number:n,size:data.length,etag,blob:$filesystem.fileFromBytes(data,"part")},a.first(t,"sr_s3_parts","upload = {:u} && number = {:n}",{u:u.id,n})||undefined))
    e.response.header().set("ETag",'"'+etag+'"');return e.noContent(200)
  }
  // Complete: assemble the parts in memory (bounded by the object cap) and store them as one row.
  const xmlText=text(readBody(e,au,1048576)),wanted=[...xmlText.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(m=>({n:Number((/<PartNumber>\s*(\d+)/.exec(m[1])||[])[1]),etag:q64(unesc((/<ETag>([\s\S]*?)<\/ETag>/.exec(m[1])||[])[1]||""))}))
  if(!wanted.length||wanted.some((x,i)=>!x.n||(i&&x.n<=wanted[i-1].n)))err(400,"InvalidPartOrder","The list of parts was not in ascending order")
  const parts=wanted.map(x=>{const row=a.first(app,"sr_s3_parts","upload = {:u} && number = {:n}",{u:u.id,n:x.n});if(!row||row.getString("etag")!==x.etag)err(400,"InvalidPart","One or more of the specified parts could not be found or the ETag does not match");return row})
  const total=parts.reduce((s,x)=>s+x.getInt("size"),0);if(total>limit(app,r))tooLarge()
  const data=new Uint8Array(total),fs=app.newFilesystem();let off=0
  try{for(const part of parts){const rd=fs.getReader(part.baseFilesPath()+"/"+part.getString("blob"));try{data.set(toBytes(rd,part.getInt("size")+1),off)}finally{rd.close()}off+=part.getInt("size")}}finally{fs.close()}
  const row=tx(e,t=>{const live=upload(t,id,r,path),out=store(t,p,r,path,data,a.json(live,"meta",{user:{}}),a.secret()+"-"+parts.length);dropUpload(t,live);return out})
  return xml(e,200,"<CompleteMultipartUploadResult"+NS+">"+tag("Location",e.request.url.path)+tag("Bucket",r.getString("slug"))+tag("Key",path)+tag("ETag",etagOf(row))+"</CompleteMultipartUploadResult>")
}
function handle(e){
  const rid=$security.randomStringWithAlphabet(16,"0123456789ABCDEF"),method=e.request.method
  try{
    const app=e.app
    if(!admin.settings(app).s3_enabled)return e.string(404,"S3 API is not enabled")
    e.response.header().set("x-amz-request-id",rid)
    const au=authenticate(e,app),p=au.principal,name=e.request.pathValue("bucket"),raw=e.request.pathValue("key"),q=sig.parseQuery(e.request.url.rawQuery)
    // A body-less request must declare the empty-body hash; a hex hash for bytes the method cannot carry is refused.
    if(method!=="PUT"&&method!=="POST"&&/^[a-f0-9]{64}$/.test(au.payload)&&au.payload!=="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")err(400,"XAmzContentSHA256Mismatch","The provided x-amz-content-sha256 header does not match the computed value")
    if(!name)return listBuckets(e,app,p)
    if(!raw&&method==="PUT"&&!a.first(app,"sr_resources","kind = 'buckets' && slug = {:s} && trashed_at = ''",{s:name}))err(403,"AccessDenied","Buckets are created in Stasharoo, not through the S3 API")
    const r=bucketOf(app,p,name)
    if(!raw){
      if(method==="PUT")err(409,"BucketAlreadyOwnedByYou","Your previous request to create the named bucket succeeded and you already own it.")
      if(method==="HEAD"){a.requirePerm(app,p,r,"read");e.response.header().set("x-amz-bucket-region",au.region);return e.noContent(200)}
      if(method==="GET"){
        if("location" in q)return xml(e,200,"<LocationConstraint"+NS+"></LocationConstraint>")
        if("versioning" in q)return xml(e,200,"<VersioningConfiguration"+NS+"/>")
        if("uploads" in q){a.requirePerm(app,p,r,"read");return xml(e,200,"<ListMultipartUploadsResult"+NS+">"+tag("Bucket",name)+"<IsTruncated>false</IsTruncated>"+a.list(app,"sr_s3_uploads","resource = {:r}",{r:r.id},"created",1000).map(u=>"<Upload>"+tag("Key",u.getString("path"))+tag("UploadId",u.id)+tag("Initiated",iso(u.getString("created")))+"</Upload>").join("")+"</ListMultipartUploadsResult>")}
        if(Object.keys(q).some(x=>["acl","policy","tagging","cors","lifecycle","versions","website","encryption","object-lock","accelerate","logging","notification","replication"].includes(x)))err(501,"NotImplemented","This S3 subresource is not supported")
        return listObjects(e,app,p,r,q)
      }
      if(method==="POST"&&"delete" in q)return deleteObjects(e,app,p,r,au)
      err(403,"AccessDenied","Buckets are created, changed and deleted in Stasharoo, not through the S3 API")
    }
    if(Object.keys(q).some(x=>["acl","tagging","versionId","retention","legal-hold","restore","select","torrent","attributes"].includes(x)))err(501,"NotImplemented","This S3 subresource is not supported")
    const folder=raw.endsWith("/"),path=keyPath(folder?raw.slice(0,-1):raw)
    if(method==="GET"||method==="HEAD")return getObject(e,app,p,r,path,au,folder)
    if(method==="DELETE"){if(q.uploadId)return multipart(e,app,p,r,path,q,au,method);tx(e,t=>remove(t,p,r,path,folder));return e.noContent(204)}
    if(method==="POST"&&("uploads" in q||q.uploadId))return multipart(e,app,p,r,path,q,au,method)
    if(method==="PUT"&&q.uploadId)return multipart(e,app,p,r,path,q,au,method)
    if(method!=="PUT")err(405,"MethodNotAllowed","The specified method is not allowed against this resource")
    const exists=a.first(app,a.backing(app,r).id,"path = {:p}",{p:path});a.requirePerm(app,p,r,exists?"update":"create")
    const hdr=headers(e,au)
    if(e.request.header.get("x-amz-copy-source"))return copyObject(e,app,p,r,path,hdr)
    const data=readBody(e,au,limit(app,r));if(folder&&data.length)err(400,"InvalidArgument","A key ending in / must have an empty body")
    const row=tx(e,t=>store(t,p,r,path,data,hdr,a.secret(),folder))
    e.response.header().set("ETag",folder?'"d41d8cd98f00b204e9800998ecf8427e"':etagOf(row));return e.noContent(200)
  }catch(error){if(e.written())return;return failure(e,error,rid)}
}
function cleanup(app){
  const cutoff=new Date(Date.now()-86400000).toISOString().replace("T"," ")
  for(const u of a.list(app,"sr_s3_uploads","created < {:c}",{c:cutoff},"created",100))app.runInTransaction(t=>{const live=a.byId(t,"sr_s3_uploads",u.id);if(live)dropUpload(t,live)})
}
module.exports={handle,cleanup}
