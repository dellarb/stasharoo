const a=require(__hooks+"/app_sr_auth.js")
const s=require(__hooks+"/app_sr_schema.js")
const meta=["id","created","updated","created_by","updated_by","_revision"]
function val(row,c){if(c.type==="json")return a.json(row,c.key,null);return row.get(c.key)}
function snapshot(r,row){const out={id:row.id,_revision:row.getInt("revision"),created:row.getString("created"),updated:row.getString("updated"),created_by:row.getString("created_by"),updated_by:row.getString("updated_by")};for(const c of s.columns(r))out[c.key]=val(row,c);return out}
function dataOnly(r,row){const out={};for(const c of s.columns(r))if(c.type!=="file")out[c.key]=val(row,c);return out}
function rowBy(app,r,id){const row=a.byId(app,a.backing(app,r).id,id);if(!row)a.fail(404,"Row not found");return row}
function equal(x,y){return JSON.stringify(x)===JSON.stringify(y)}
function uuid(){const h=a.secret();return h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-"+(8+parseInt(h[16],16)%4).toString(16)+h.slice(17,20)+"-"+h.slice(20,32)}
function validate(c,v){
  if(v===null){if(c.required)a.fail(422,"Required column: "+c.key);return v}
  if(["integer","decimal"].includes(c.type)&&(!Number.isFinite(v)||(c.type==="integer"&&!Number.isSafeInteger(v))))a.fail(422,"Invalid number: "+c.key)
  if(c.type==="boolean"&&typeof v!=="boolean")a.fail(422,"Invalid boolean: "+c.key)
  if(["text","long_text","email","url","date","datetime","single_select"].includes(c.type)&&typeof v!=="string")a.fail(422,"Invalid text: "+c.key)
  if(c.type==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))))a.fail(422,"Invalid date: "+c.key)
  if(c.type==="datetime"&&!Number.isFinite(Date.parse(v)))a.fail(422,"Invalid datetime: "+c.key)
  if(c.type==="file")a.fail(422,"Use the attachment endpoint")
  if(c.type==="multiple_select"&&(!Array.isArray(v)||v.some(x=>!c.values.includes(x))))a.fail(422,"Invalid choices: "+c.key)
  if(c.type==="single_select"&&!c.values.includes(v)&&v!=="")a.fail(422,"Invalid choice: "+c.key)
  if((c.type==="json"&&typeof v==="string"?v.length:JSON.stringify(v).length)>262144)a.fail(413,"Cell too large")
  return v
}
function mutate(app,p,r,op,id,b,batch="",restore=false){
  a.requirePerm(app,p,r,op)
  const c=a.backing(app,r),defs=s.columns(r),actor=p.kind+":"+p.id
  let row=op==="create"?new Record(c):rowBy(app,r,id)
  const before=op==="create"?null:dataOnly(r,row),rev=op==="create"?0:row.getInt("revision")
  if(b._revision!==undefined&&b._revision!==rev)a.fail(409,"Revision conflict")
  if(op==="delete"){
    a.event(app,p,r,"row_deleted",row.id,{before,after:null,revision:rev+1},batch);app.delete(row);return {id:row.id,_revision:rev+1,deleted:true}
  }
  require(__hooks+"/app_sr_admin.js").enforceGrowth(app,JSON.stringify(b).length)
  if(op==="create"){row.set("created_by",actor);if(restore&&id)row.id=id}
  for(const k of Object.keys(b)){
    if(k==="_revision")continue
    const d=defs.find(x=>x.key===k)
    if(!d||(!restore&&d.generated))a.fail(422,"Unknown or immutable column: "+k)
    row.set(k,validate(d,b[k]))
  }
  if(op==="create")for(const d of defs){
    if(d.generated&&!restore)row.set(d.key,d.generated==="uuid"?uuid():a.counter(app,"sequence:"+r.id+":"+d.id))
    else if(!Object.prototype.hasOwnProperty.call(b,d.key)&&"default" in d)row.set(d.key,validate(d,d.default))
  }
  if(op==="update"&&equal(before,dataOnly(r,row)))return a.effective(app,p,r).includes("read")?snapshot(r,row):{id:row.id,_revision:rev}
  row.set("updated_by",actor);row.set("revision",restore&&op==="create"?idRevision(app,r,id)+1:rev+1)
  app.save(row)
  const after=dataOnly(r,row),delta={}
  for(const d of defs){if(d.type==="file")continue;const old=before&&before[d.key],next=after[d.key];if(!before||!equal(old,next))delta[d.id]={key:d.key,before:old,after:next}}
  const ev=a.event(app,p,r,op==="create"?"row_created":"row_updated",row.id,{fields:delta,before:op==="create"?null:undefined,after:op==="create"?after:undefined,revision:row.getInt("revision")},batch)
  require(__hooks+"/app_sr_outbound.js").emit(app,r,ev,op,row,after,delta)
  return a.effective(app,p,r).includes("read")?snapshot(r,row):{id:row.id,_revision:row.getInt("revision")}
}
function idRevision(app,r,id){const ev=a.list(app,"sr_events","resource = {:r} && record_id = {:i}",{r:r.id,i:id},"-cursor",1)[0];return ev?(a.json(ev,"delta",{}).revision||0):0}
function bulk(app,p,r,ops){if(!Array.isArray(ops)||!ops.length||ops.length>500)a.fail(422,"Batch must contain 1–500 operations");const batch=a.secret();const rows=ops.map(x=>{if(!["create","update","delete"].includes(x.operation))a.fail(422,"Invalid operation");return mutate(app,p,r,x.operation,x.id,x.data||{},batch)});return {batch,rows}}
function upsert(app,p,r,b){
  const col=s.columns(r).find(x=>x.key===b.match_by&&x.unique&&!x.generated)
  if(b.match_by!=="id"&&!col)a.fail(422,"match_by must be a unique non-generated column or id")
  if(!Array.isArray(b.rows)||!b.rows.length||b.rows.length>500)a.fail(422,"Supply 1–500 rows")
  const seen=new Set(),batch=a.secret(),c=a.backing(app,r)
  const result=b.rows.map(data=>{
    const value=data[b.match_by]
    if(value===undefined||value===null||value==="")a.fail(422,"Missing match value")
    const encoded=JSON.stringify(value);if(seen.has(encoded))a.fail(422,"Duplicate match value");seen.add(encoded)
    const row=a.first(app,c.id,b.match_by+" = {:v}",{v:value})
    const values=Object.assign({},data);if(b.match_by==="id")delete values.id
    if(b.match_by==="id"&&!row){a.fail(422,"Use a unique external identifier to create missing rows")}
    return mutate(app,p,r,row?"update":"create",row?row.id:"",values,batch)
  });return {batch,rows:result}
}
function query(e,app,p,r){
  a.requirePerm(app,p,r,"read")
  const q=e.request.url.query(),defs=s.columns(r),fields=defs.map(x=>x.key),filter=q.get("filter"),sort=q.get("sort")||"id",params={}
  let expr="id != ''"
  if(filter){
    const parts=filter.split(".");const key=parts.shift(),op=parts.shift(),raw=parts.join(".")
    const d=defs.find(x=>x.key===key)
    const ops={eq:"=",ne:"!=",gt:">",ge:">=",lt:"<",le:"<=",contains:"~"}
    if(!d||["file","json","multiple_select"].includes(d.type)||!Object.prototype.hasOwnProperty.call(ops,op)||raw.length>1000)a.fail(422,"Invalid filter")
    let value=raw;if(["integer","decimal"].includes(d.type)){value=Number(raw);if(!Number.isFinite(value))a.fail(422,"Invalid number")}if(d.type==="boolean"){if(!["true","false"].includes(raw))a.fail(422,"Invalid boolean");value=raw==="true"}
    expr=key+" "+ops[op]+" {:value}";params.value=value
  }
  const order=sort.split(",");if(order.length>5||order.some(x=>!fields.concat(["id","created","updated"]).includes(x.replace(/^[+-]/,""))))a.fail(422,"Invalid sort")
  if(!order.some(x=>x.replace(/^[+-]/,"")==="id"))order.push("id")
  const page=Number(q.get("page")||1),limit=Number(q.get("limit")||100)
  if(!Number.isInteger(page)||page<1||page>100000||!Number.isInteger(limit)||limit<1||limit>500)a.fail(422,"Invalid pagination")
  const rows=a.list(app,a.backing(app,r).id,expr,params,order.join(","),limit+1,(page-1)*limit)
  const selected=q.get("fields")?q.get("fields").split(","):null
  if(selected&&selected.some(x=>!fields.concat(meta).includes(x)))a.fail(422,"Unknown field")
  return {page,limit,has_more:rows.length>limit,rows:rows.slice(0,limit).map(row=>{const full=snapshot(r,row);if(!selected)return full;const out={id:full.id,_revision:full._revision};for(const k of selected)out[k]=full[k];return out})}
}
module.exports={validate,uuid,snapshot,dataOnly,rowBy,mutate,bulk,upsert,query,idRevision}
