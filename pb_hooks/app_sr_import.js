const a=require(__hooks+"/app_sr_auth.js"),s=require(__hooks+"/app_sr_schema.js"),rows=require(__hooks+"/app_sr_rows.js"),routes=require(__hooks+"/app_sr_routes.js")
function parseCSV(text){
  if(typeof text!=="string"||text.length>2000000)a.fail(413,"CSV exceeds import limit")
  text=text.replace(/^\uFEFF/,"");const out=[];let line=[],field="",quoted=false,closed=false
  function cell(){line.push(field);field="";closed=false}
  function finish(){cell();out.push(line);line=[];if(out.length>501)a.fail(413,"Maximum 500 data rows per import")}
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(quoted){if(ch==='"'){if(text[i+1]==='"'){field+='"';i++}else{quoted=false;closed=true}}else field+=ch;continue}
    if(ch==='"'){if(field||closed)a.fail(422,"Malformed CSV quote");quoted=true;continue}
    if(ch===","){cell();continue}
    if(ch==="\n"||ch==="\r"){if(ch==="\r"&&text[i+1]==="\n")i++;finish();continue}
    if(closed)a.fail(422,"Unexpected character after quoted field")
    field+=ch
  }
  if(quoted)a.fail(422,"Unclosed CSV quote")
  if(field||line.length||closed)finish()
  if(!out.length)a.fail(422,"Empty CSV")
  const headers=out.shift();if(new Set(headers).size!==headers.length||headers.some(x=>!x)||headers.length>100)a.fail(422,"Invalid CSV headers")
  return {headers,rows:out.map((v,i)=>{if(v.length!==headers.length)a.fail(422,"Column count mismatch at row "+(i+2));return Object.fromEntries(headers.map((k,j)=>[k,v[j]]))})}
}
function cast(c,v){
  if(typeof v!=="string")return v
  if(["integer","decimal"].includes(c.type)){if(!v.trim())return null;const n=Number(v);if(!Number.isFinite(n))a.fail(422,"Invalid number: "+c.key);return n}
  if(c.type==="boolean"){if(!["true","false","1","0"].includes(v.toLowerCase()))a.fail(422,"Invalid boolean: "+c.key);return ["true","1"].includes(v.toLowerCase())}
  if(["json","multiple_select"].includes(c.type)){try{return JSON.parse(v)}catch{a.fail(422,"Invalid JSON: "+c.key)}}
  return v
}
function normalize(r,b){
  const defs=s.columns(r),data=b.format==="csv"?parseCSV(b.csv).rows:b.rows
  if(!Array.isArray(data)||data.length>500)a.fail(422,"Supply up to 500 rows")
  if(!["append","replace","upsert"].includes(b.mode))a.fail(422,"Invalid import mode")
  const map=b.mapping||{},out=data.map((item,i)=>{
    if(!item||typeof item!=="object"||Array.isArray(item))a.fail(422,"Invalid row "+(i+1))
    const row={}
    for(const raw of Object.keys(item)){
      const key=Object.prototype.hasOwnProperty.call(map,raw)?map[raw]:raw
      if(key===null||key==="")continue
      const c=defs.find(x=>x.key===key)
      if(!c||c.generated||c.type==="file"||Object.prototype.hasOwnProperty.call(row,key))a.fail(422,"Invalid column mapping at row "+(i+1))
      row[key]=["csv","xlsx"].includes(b.format)?cast(c,["text","long_text","email","url","single_select"].includes(c.type)&&item[raw]!==null?String(item[raw]):item[raw]):item[raw]
    }
    return row
  })
  return out
}
function run(app,p,r,b,data){
  if(b.mode==="upsert")return rows.upsert(app,p,r,{match_by:b.match_by,rows:data})
  const batch=a.secret(),out=[]
  if(b.mode==="replace"){
    a.requirePerm(app,p,r,"delete","create")
    const existing=a.list(app,a.backing(app,r).id,"id != ''",{},"id",501)
    if(existing.length>500)a.fail(413,"Replace exceeds 500 existing rows")
    for(const row of existing)rows.mutate(app,p,r,"delete",row.id,{_revision:row.getInt("revision")},batch)
  }
  for(const item of data)out.push(rows.mutate(app,p,r,"create","",item,batch))
  return {batch,rows:out}
}
function input(e,b){
  const format=b.format||"json";if(!["json","csv","xlsx"].includes(format))a.fail(422,"Unsupported import format")
  const out={...b,format}
  if(typeof out.columns==="string"){try{out.columns=JSON.parse(out.columns)}catch{a.fail(422,"Invalid columns")}}
  if(typeof out.mapping==="string"){try{out.mapping=JSON.parse(out.mapping)}catch{a.fail(422,"Invalid column mapping")}}
  if(format==="xlsx")out.rows=require(__hooks+"/app_sr_xlsx.js").workbook(require(__hooks+"/app_sr_archive.js").upload(e),b.sheet).rows
  if(format==="csv"&&out.csv===undefined)out.csv=require(__hooks+"/app_sr_archive.js").text(require(__hooks+"/app_sr_archive.js").upload(e,"file",2000000))
  return out
}
function inspect(e){
 return routes.response(e,()=>{
  const p=a.principal(e),b=routes.body(e)
  const ref=routes.path(e,"ref");if(ref){const r=routes.ref(e,e.app,p,"tables"),perms=a.requirePerm(e.app,p,r,"read");if(!perms.includes("create")&&!perms.includes("update"))a.fail(403,"Import permission required")}else a.provision(p,"tables")
  const format=b.format||"json";let data
  if(format==="xlsx")data=require(__hooks+"/app_sr_xlsx.js").workbook(require(__hooks+"/app_sr_archive.js").upload(e),b.sheet)
  else if(format==="csv")data=parseCSV(input(e,b).csv)
  else if(format==="json"){let values=b.rows;if(typeof values==="string")values=JSON.parse(values);if(!Array.isArray(values)||!values.length||values.length>500||values.some(v=>!v||typeof v!=="object"||Array.isArray(v)))a.fail(422,"Supply an array of row objects");data={headers:[...new Set(values.flatMap(v=>Object.keys(v)))],rows:values}}
  else a.fail(422,"Unsupported format")
  if(data.headers.length>100)a.fail(413,"Too many columns")
  const infer=(k)=>{
   const values=data.rows.map(r=>r[k]).filter(v=>v!==undefined&&v!==null&&v!=="")
   if(!values.length)return "text"
   if(values.every(v=>typeof v==="boolean"||v==="true"||v==="false"))return "boolean"
   if(values.every(v=>typeof v==="number"&&Number.isSafeInteger(v)||typeof v==="string"&&/^-?(0|[1-9]\\d*)$/.test(v)&&Number.isSafeInteger(Number(v))))return "integer"
   if(values.every(v=>typeof v==="number"&&Number.isFinite(v)||typeof v==="string"&&/^-?(0|[1-9]\\d*)\\.\\d+$/.test(v)&&Number.isFinite(Number(v))))return "decimal"
   if(values.every(v=>typeof v==="string"&&/^\\d{4}-\\d{2}-\\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))))return "date"
   if(values.every(v=>typeof v==="string"&&/^\\d{4}-\\d{2}-\\d{2}T/.test(v)&&Number.isFinite(Date.parse(v))))return "datetime"
   if(values.every(v=>v&&typeof v==="object"))return "json"
   return "text"
  }
  const used=new Set(),reserved=["id","created","updated","created_by","updated_by","revision","constructor","prototype"]
  const columns=data.headers.map((header,i)=>{let key=String(header).toLowerCase().replace(/[^a-z0-9_]+/g,"_").replace(/^_+|_+$/g,"").slice(0,42);if(!/^[a-z]/.test(key)||reserved.includes(key))key="field_"+(i+1);if(used.has(key))key=key+"_"+(i+1);used.add(key);return {source:header,key,label:header,type:infer(header)}})
  return {headers:data.headers,columns,sample:data.rows.slice(0,20),row_count:data.rows.length,sheets:data.sheets||[],sheet:data.sheet||"",warnings:data.warnings||[]}
 })
}
function newTable(e){
 return routes.write(e,(app,p,body)=>{
  const b=input(e,body),r=s.create(app,p,"tables",{slug:b.slug,name:b.name,description:b.description,columns:b.columns})
  const data=normalize(r,{...b,mode:"append"});run(app,p,r,{...b,mode:"append"},data)
  return a.describe(app,p,r)
 })
}
function route(e,apply){
  // Preview validates by performing the identical structured mutation inside a
  // transaction that is deliberately rolled back. File-bearing replace is
  // rejected: native file deletion must never be simulated.
  return routes.response(e,()=>{
    let result,preview=false
    try{
      e.app.runInTransaction(app=>{
        const p=a.principal(e,app),r=routes.ref(e,app,p,"tables"),b=input(e,routes.body(e)),data=normalize(r,b)
        if(b.mode==="replace"&&s.columns(r).some(c=>c.type==="file"))a.fail(409,"Replace with attachment columns is disabled")
        const last=a.list(app,"sr_events","resource = {:r}",{r:r.id},"-cursor",1)[0]
        const hash=$security.sha256(JSON.stringify({resource:r.id,schema:r.getInt("schema_revision"),cursor:last?last.getInt("cursor"):0,mode:b.mode,match_by:b.match_by||"",data}))
        if(apply&&b.mode==="replace"&&b.confirmation!==hash)a.fail(409,"Replace requires a current import preview")
        result=run(app,p,r,b,data)
        if(!apply){result={rows:data.length,mode:b.mode,confirmation:hash};preview=true;throw new Error("SR_PREVIEW_ROLLBACK")}
      })
    }catch(err){if(!preview)throw err}
    return result
  })
}
function escapeCSV(v){
  let text=v==null?"":typeof v==="string"?v:JSON.stringify(v)
  // Spreadsheet formula injection protection, not executable formulas.
  if(/^[\t\r\n ]*[=+@-]/.test(text)&&typeof v==="string")text="'"+text
  return '"'+text.replace(/"/g,'""')+'"'
}
function exportsRoute(e){
  if(e.request.url.query().get("format")==="xlsx"){try{const app=e.app,p=a.principal(e),r=routes.ref(e,app,p,"tables");a.requirePerm(app,p,r,"read");const defs=s.columns(r).filter(c=>c.type!=="file"),query=require(__hooks+"/app_sr_query.js"),data=query.scan(app,r,query.querySpec(e,r,false));const output=require(__hooks+"/app_sr_xlsx.js").exportWorkbook(defs,data);return require(__hooks+"/app_sr_archive.js").send(e,output,r.getString("slug")+".xlsx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}catch(err){return e.json(err.status||422,{error:err.status?err.message:"Workbook export failed"})}}
  return routes.response(e,()=>{
    const app=e.app,p=a.principal(e,app),r=routes.ref(e,app,p,"tables");a.requirePerm(app,p,r,"read")
    const query=require(__hooks+"/app_sr_query.js"),q=query.querySpec(e,r,false),defs=s.columns(r).filter(c=>c.type!=="file"&&(!q.fields||q.fields.includes(c.key))),data=query.scan(app,r,q).map(row=>Object.fromEntries(defs.map(c=>[c.key,row[c.key]]))),format=e.request.url.query().get("format")||"json"
    if(format==="json")return {columns:defs,rows:data}
    if(format!=="csv")a.fail(422,"Supported export formats: csv, json")
    // Response body is JSON here; the client downloads the CSV string as a
    // file. This avoids mixing a JSON error wrapper with a streaming response.
    return {filename:r.getString("slug")+".csv",content:[defs.map(c=>escapeCSV(c.key)).join(","),...data.map(row=>defs.map(c=>escapeCSV(row[c.key])).join(","))].join("\r\n")}
  })
}
module.exports={parseCSV,escapeCSV,normalize,route,exportsRoute,input,inspect,newTable}
