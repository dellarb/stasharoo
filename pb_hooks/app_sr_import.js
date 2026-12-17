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
      row[key]=b.format==="csv"?cast(c,item[raw]):item[raw]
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
function route(e,apply){
  // Preview validates by performing the identical structured mutation inside a
  // transaction that is deliberately rolled back. File-bearing replace is
  // rejected: native file deletion must never be simulated.
  return routes.response(e,()=>{
    let result,preview=false
    try{
      e.app.runInTransaction(app=>{
        const p=a.principal(e,app),r=routes.ref(e,app,p,"tables"),b=routes.body(e),data=normalize(r,b)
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
  return routes.response(e,()=>{
    const app=e.app,p=a.principal(e,app),r=routes.ref(e,app,p,"tables");a.requirePerm(app,p,r,"read")
    const defs=s.columns(r).filter(c=>c.type!=="file"),records=a.list(app,a.backing(app,r).id,"id != ''",{},"id",10001)
    if(records.length>10000)a.fail(413,"Export exceeds 10,000 rows")
    const data=records.map(row=>rows.dataOnly(r,row)),format=e.request.url.query().get("format")||"json"
    if(format==="json")return {columns:defs,rows:data}
    if(format!=="csv")a.fail(422,"Supported export formats: csv, json")
    // Response body is JSON here; the client downloads the CSV string as a
    // file. This avoids mixing a JSON error wrapper with a streaming response.
    return {filename:r.getString("slug")+".csv",content:[defs.map(c=>escapeCSV(c.key)).join(","),...data.map(row=>defs.map(c=>escapeCSV(row[c.key])).join(","))].join("\r\n")}
  })
}
module.exports={parseCSV,escapeCSV,normalize,route,exportsRoute}
