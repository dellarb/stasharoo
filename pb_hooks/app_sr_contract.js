const authSchemes=[{apiKey:[]},{userToken:[]}]
const routes=[
 ["GET","/me","Principal discovery"],["GET","/tables","List tables"],["POST","/tables","Create table"],["GET","/buckets","List buckets"],["POST","/buckets","Create bucket"],
 ["GET","/{kind}/{ref}","Resource metadata"],["PATCH","/{kind}/{ref}","Update resource"],["DELETE","/{kind}/{ref}","Recycle resource"],
 ["GET","/tables/{ref}/schema","Read column definitions"],["POST","/tables/{ref}/columns","Add column"],["POST","/tables/{ref}/schema/preview","Preview schema change"],["PATCH","/tables/{ref}/columns/{field}","Update column"],["DELETE","/tables/{ref}/columns/{field}","Delete column"],
 ["GET","/tables/{ref}/rows","Query rows"],["POST","/tables/{ref}/rows","Create row"],["GET","/tables/{ref}/rows/{id}","Read row"],["PATCH","/tables/{ref}/rows/{id}","Update row"],["DELETE","/tables/{ref}/rows/{id}","Delete row"],["POST","/tables/{ref}/rows/bulk","Atomic batch"],["POST","/tables/{ref}/rows/upsert","Atomic upsert"],["GET","/tables/{ref}/aggregate","Aggregate query"],
 ["GET","/buckets/{ref}/files","List files"],["POST","/buckets/{ref}/files","Upload file","multipart"],["POST","/buckets/{ref}/folders","Create folder"],["GET","/buckets/{ref}/files/{id}","File metadata"],["PATCH","/buckets/{ref}/files/{id}","Move or rename file/folder"],["DELETE","/buckets/{ref}/files/{id}","Delete file or empty folder"],["PUT","/buckets/{ref}/files/{id}/content","Replace file","multipart"],["GET","/buckets/{ref}/files/{id}/content","Download file","binary"],["HEAD","/buckets/{ref}/files/{id}/content","File headers"],["GET","/buckets/{ref}/content/{path}","Download by logical path","binary"],
 ["POST","/tables/{ref}/rows/{id}/attachments/{field}","Upload attachments","multipart"],["GET","/tables/{ref}/rows/{id}/attachments/{field}/{file}","Download attachment","binary"],["DELETE","/tables/{ref}/rows/{id}/attachments/{field}/{file}","Delete attachment"],
 ["GET","/{kind}/{ref}/access","List explicit grants"],["PUT","/{kind}/{ref}/access/{principal_kind}/{principal}","Set grant"],["DELETE","/{kind}/{ref}/access/{principal_kind}/{principal}","Revoke grant"],["PUT","/{kind}/{ref}/owner","Transfer ownership"],["PUT","/{kind}/{ref}/publication","Set public access"],["POST","/{kind}/{ref}/share-links","Issue or regenerate share link"],["DELETE","/{kind}/{ref}/share-links","Revoke share link"],
 ["GET","/keys","List managed keys"],["POST","/keys","Create key"],["PATCH","/keys/{id}","Update key"],["DELETE","/keys/{id}","Revoke key"],["POST","/keys/{id}/rotate","Rotate secret"],["POST","/keys/{id}/s3","Issue or rotate S3 credentials (access_key_id, secret_access_key)"],["DELETE","/keys/{id}/s3","Revoke S3 credentials"],["GET","/users","Find users"],
 ["GET","/{kind}/{ref}/history","Resource history"],["GET","/{kind}/{ref}/changes","Change feed"],["GET","/tables/{ref}/rows/{id}/history","Row history"],["POST","/tables/{ref}/rollback/preview","Preview rollback"],["POST","/tables/{ref}/rollback","Apply confirmed rollback"],["GET","/activity","Scoped activity"],
 ["POST","/imports/inspect","Inspect CSV/JSON/XLSX"],["POST","/tables/{ref}/imports/inspect","Inspect import for existing table"],["POST","/tables/import","Create table from import"],["POST","/tables/{ref}/imports/preview","Validate import"],["POST","/tables/{ref}/imports","Apply import"],["GET","/tables/{ref}/exports","Export data"],["GET","/buckets/{ref}/exports","Bucket ZIP","binary"],["GET","/{kind}/{ref}/package","Resource ZIP","binary"],["POST","/packages/import","Import private resource ZIP","multipart"],["POST","/{kind}/{ref}/clone","Clone private resource"],
 ["GET","/recycle-bin","List recoverable resources"],["POST","/recycle-bin/{id}/restore","Restore resource"],["DELETE","/recycle-bin/{id}","Permanently purge"],["GET","/admin/settings","Global settings"],["PATCH","/admin/settings","Update settings"],["GET","/admin/usage","Storage usage"]
]
const P=["read","create","update","delete","manage_structure","control_access","delete_resource"],obj={type:"object",additionalProperties:true},str={type:"string"},boolean={type:"boolean"},integer={type:"integer"}
const schema=(properties,required=[])=>({type:"object",properties,required,additionalProperties:false})
const arr=items=>({type:"array",items})
const col=schema({key:str,label:str,type:{type:"string",enum:["text","long_text","integer","decimal","boolean","date","datetime","email","url","single_select","multiple_select","json","file"]},required:boolean,unique:boolean,indexed:boolean,generated:{type:"string",enum:["increment","uuid"]},values:arr(str),default:{},min:{type:"number"},max:{type:"number"},max_size:integer,max_files:integer,mime_types:arr(str)},["type"])
const bodies={
 "POST /tables":schema({slug:str,name:str,description:str,owner:str,columns:arr(col)},["name"]),
 "POST /buckets":schema({slug:str,name:str,description:str,owner:str,file_config:obj},["name"]),
 "POST /tables/{ref}/columns":col,
 "POST /tables/{ref}/schema/preview":schema({operation:{type:"string",enum:["update","delete"]},field:str,changes:obj},["operation","field"]),
 "PATCH /tables/{ref}/columns/{field}":schema({changes:obj,confirmation:str},["changes"]),
 "DELETE /tables/{ref}/columns/{field}":schema({confirmation:str},["confirmation"]),
 "DELETE /{kind}/{ref}":schema({confirm:str},["confirm"]),
 "POST /tables/{ref}/rows/bulk":schema({operations:arr(schema({operation:{type:"string",enum:["create","update","delete"]},id:str,data:obj},["operation"]))},["operations"]),
 "POST /tables/{ref}/rows/upsert":schema({match_by:str,rows:arr(obj)},["match_by","rows"]),
 "PUT /{kind}/{ref}/access/{principal_kind}/{principal}":schema({permissions:arr({type:"string",enum:P})},["permissions"]),
 "PUT /{kind}/{ref}/publication":schema({public_read:boolean,public_list:boolean,public_cache_seconds:integer,confirm:str},["public_read","confirm"]),
 "POST /{kind}/{ref}/share-links":schema({file_id:str,record_id:str,field:str,expires:str}),
 "POST /keys":schema({name:str,manager:str,enabled:boolean,administrator:boolean,expires:str,global:obj,provision:arr(str)},["name"]),
 "POST /{kind}/{ref}/clone":schema({slug:str,name:str},[]),
 "POST /recycle-bin/{id}/restore":schema({confirm:str},["confirm"]),
 "DELETE /recycle-bin/{id}":schema({confirm:str},["confirm"]),
 "POST /buckets/{ref}/folders":schema({path:str,description:str},["path"]),
 "POST /tables/{ref}/rollback":schema({mode:{type:"string",enum:["field","version","deleted","batch"]},event_id:str,record_id:str,field_id:str,batch:str,confirmation:str},["mode","confirmation"])
}
function contract(){
 const paths={}
 for(const [method,path,summary,format] of routes){
  const params=[...path.matchAll(/\{([^}]+)\}/g)].map(m=>({name:m[1],in:"path",required:true,schema:m[1]==="kind"?{type:"string",enum:["tables","buckets"]}:str}))
  if(method==="GET"&&path==="/tables/{ref}/rows")params.push(...["query","filter","sort","fields","page","limit"].map(name=>({name,in:"query",schema:str})))
  if(path.endsWith("/aggregate"))params.push({name:"query",in:"query",schema:str})
  if(path.endsWith("/exports")&&path.startsWith("/tables"))params.push({name:"format",in:"query",schema:{type:"string",enum:["json","csv","xlsx"]}})
  if(path.endsWith("/history")||path.endsWith("/changes")||path==="/activity")params.push({name:"after",in:"query",schema:integer})
  const op={summary,operationId:(method+"_"+path).replace(/[^A-Za-z0-9_]+/g,"_"),security:authSchemes,parameters:params,responses:{"200":{description:"Successful response",content:format==="binary"?{"application/octet-stream":{schema:{type:"string",format:"binary"}}}:{"application/json":{schema:obj}}}}}
  for(const status of [401,403,404,409,413,422,429,500])op.responses[status]={description:"Request rejected",content:{"application/json":{schema:{$ref:"#/components/schemas/Error"}}}}
  if(["POST","PATCH","PUT","DELETE"].includes(method)){
   const json=bodies[method+" "+path]||obj
   op.requestBody={required:!["DELETE"].includes(method),content:{"application/json":{schema:json}}}
   if(format==="multipart"||/imports|\/import$/.test(path))op.requestBody.content["multipart/form-data"]={schema:{type:"object",properties:{file:{type:"string",format:"binary"},path:str,slug:str,name:str,format:str,mode:str,sheet:str,mapping:str,columns:str,confirmation:str},additionalProperties:true}}
   if(format==="multipart")delete op.requestBody.content["application/json"]
  }
  const key="/api/v1"+path;if(!paths[key])paths[key]={};paths[key][method.toLowerCase()]=op
 }
 return {openapi:"3.1.0",info:{title:"Stasharoo",version:"0.0.1-dev",description:"Development contract. Dynamic row schemas are discovered through the schema endpoint. Not yet runtime validated."},servers:[{url:"/"}],paths,components:{securitySchemes:{apiKey:{type:"apiKey",in:"header",name:"X-Stasharoo-Key"},userToken:{type:"apiKey",in:"header",name:"Authorization"}},schemas:{Error:{type:"object",properties:{error:str,code:str,message:str,request_id:str}}}}}
}
function skill(){return ["---","name: stasharoo","description: Provision and operate Stasharoo tables and buckets with a scoped API key.","---","","# Stasharoo","", "Send API keys in the X-Stasharoo-Key header. Never log or store credentials in row data. GET /api/v1/me and GET /openapi.json first. All API paths below have /api/v1 prefix.","","## Table workflow","POST /tables with name and columns [{label,type,unique,required}]. slug and column key are optional: when omitted they are derived from name and label (lowercase, hyphens for slugs, underscores for keys, de-duplicated). Slugs and keys are immutable once created, so send them explicitly if you need a specific one. GET /tables/{ref}/schema before writing. POST /tables/{ref}/rows/upsert with {match_by,rows}; use a unique client-supplied identifier for repeatable ingestion. PATCH a row with supplied fields and optional _revision. 409 means re-read and reconcile; do not blindly retry. Use bulk operations for atomic batches.","","## Filters","GET /tables/{ref}/rows?filter=code.eq.4100 or URL-encode query JSON {filter:{and:[{field,op,value}]},sort,fields,page,limit}. Operators eq,ne,gt,ge,lt,le,contains,starts_with; aggregate query adds metrics [{op,field,as}] and group_by. Bounds: 500/page, 10,000-row scan, 500 groups.","","## Permissions and destructive operations","A resource grants read/create/update/delete/manage_structure/control_access/delete_resource independently. Standard keys cannot issue keys or grants. Admin keys cannot mint other admin keys. Recycle and purge require slug confirmation; schema changes and rollback require current preview confirmation. Public/share reads never grant history or mutation rights. History read can expose deleted values. Share tokens are transferable credentials; never log them.","","## Files, imports and backups","Use multipart file uploads; buckets have canonical paths and immutable file IDs. XLSX/CSV/JSON imports validate before commit; replace needs confirmation. ZIP packages and clone create new private resources; no keys, grants, or history are exported. Archive limits: 8 MiB compressed, 16 MiB expanded, 1,000 entries; individual uploads bounded by global/bucket/column limits. Esky backup is full instance recovery. Structured rollback leaves current attachments untouched.","","## Route catalogue",...routes.map(r=>"- "+r[0]+" /api/v1"+r[1]+" — "+r[2]),"","This is a development build. Validate in a synthetic environment before use."].join("\n")}
module.exports={routes,contract,skill}
