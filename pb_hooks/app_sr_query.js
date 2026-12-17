const a=require(__hooks+"/app_sr_auth.js"),s=require(__hooks+"/app_sr_schema.js"),rows=require(__hooks+"/app_sr_rows.js")
function querySpec(e,r,pub){
 const q=e.request.url.query();let i={};const raw=q.get("query")
 if(raw){if(raw.length>16384)a.fail(413,"Query too large");try{i=JSON.parse(raw)}catch{a.fail(422,"Invalid query")}}
 if(!i||typeof i!=="object"||Array.isArray(i))a.fail(422,"Invalid query")
 const cols=s.columns(r),map=Object.create(null)
 for(const c of cols)map[c.key]=c
 map.id={type:"text"};if(!pub){map.created={type:"datetime"};map.updated={type:"datetime"}}
 function col(k){if(typeof k!=="string"||!map[k]||["file","json","multiple_select"].includes(map[k].type))a.fail(422,"Unsupported query field");return map[k]}
 let predicates=0
 function pred(n,depth=0){
  if(!n||typeof n!=="object"||Array.isArray(n)||depth>5||++predicates>40)a.fail(422,"Invalid filter")
  if(n.and!==undefined||n.or!==undefined){const and=n.and!==undefined,x=and?n.and:n.or;if(Object.keys(n).length!==1||!Array.isArray(x)||!x.length||x.length>20)a.fail(422,"Invalid filter group");const f=x.map(y=>pred(y,depth+1));return r=>and?f.every(y=>y(r)):f.some(y=>y(r))}
  const c=col(n.field),op=n.op,num=["integer","decimal"].includes(c.type),date=["date","datetime"].includes(c.type);let v=n.value
  if(!["eq","ne","gt","ge","lt","le","contains","starts_with"].includes(op))a.fail(422,"Invalid operator")
  if(num?(typeof v!=="number"||!Number.isFinite(v)):c.type==="boolean"?typeof v!=="boolean":(typeof v!=="string"||v.length>2048))a.fail(422,"Invalid filter value")
  if(["contains","starts_with"].includes(op)&&(num||date||c.type==="boolean"))a.fail(422,"Text operator required")
  if(["gt","ge","lt","le"].includes(op)&&!num&&!date)a.fail(422,"Number/date comparison required")
  if(date){v=Date.parse(v);if(!Number.isFinite(v))a.fail(422,"Invalid date")}
  return r=>{let x=r[n.field];if(date)x=Date.parse(x);switch(op){case"eq":return x===v;case"ne":return x!==v;case"gt":return x>v;case"ge":return x>=v;case"lt":return x<v;case"le":return x<=v;case"contains":return typeof x==="string"&&x.toLowerCase().includes(v.toLowerCase());case"starts_with":return typeof x==="string"&&x.toLowerCase().startsWith(v.toLowerCase())}}
 }
 let f=i.filter;const legacy=q.get("filter")
 if(legacy){if(f)a.fail(422,"Use one filter syntax");const parts=legacy.split("."),field=parts.shift(),op=parts.shift(),c=col(field);let value=parts.join(".");if(["integer","decimal"].includes(c.type)){if(!value.trim())a.fail(422,"Invalid number");value=Number(value)}if(c.type==="boolean"){if(!["true","false"].includes(value))a.fail(422,"Invalid boolean");value=value==="true"}f={field,op,value}}
 const test=f?pred(f):()=>true,sort=i.sort||q.get("sort")||"id"
 if(typeof sort!=="string")a.fail(422,"Invalid sort")
 const order=sort.split(",");if(order.length>5)a.fail(422,"Too many sort fields")
 const sortFields=order.map(x=>{const key=x.replace(/^[+-]/,"");col(key);return {key,desc:x.startsWith("-")}});if(!sortFields.some(x=>x.key==="id"))sortFields.push({key:"id",desc:false})
 const page=Number(i.page||q.get("page")||1),limit=Number(i.limit||q.get("limit")||100)
 if(!Number.isInteger(page)||page<1||page>100000||!Number.isInteger(limit)||limit<1||limit>(pub?100:500))a.fail(422,"Invalid pagination")
 const fields=i.fields||(q.get("fields")?q.get("fields").split(","):null)
 if(fields&&(!Array.isArray(fields)||fields.some(k=>!cols.some(c=>c.key===k)&&!(pub?["id"]:["id","created","updated","created_by","updated_by","_revision"]).includes(k))))a.fail(422,"Unknown selected field")
 return {i,cols,col,test,sortFields,page,limit,fields}
}
function scan(app,r,q){
 const c=a.backing(app,r),out=[];let bytes=0,n=0
 for(let off=0;off<=10000;off+=200){
  const block=a.list(app,c.id,"id != ''",{},"id",200,off)
  for(const row of block){if(++n>10000)a.fail(413,"Scan limit exceeded");const d=rows.snapshot(r,row);if(q.test(d)){bytes+=JSON.stringify(d).length;if(bytes>16000000)a.fail(413,"Result too large");out.push(d)}}
  if(block.length<200)break
 }
 out.sort((a,b)=>{for(const s of q.sortFields){const x=a[s.key],y=b[s.key];if(x===y)continue;const c=x==null?-1:y==null?1:x<y?-1:1;return s.desc?-c:c}return 0});return out
}
function query(e,app,p,r,pub=false){
 if(!pub)a.requirePerm(app,p,r,"read")
 const q=querySpec(e,r,pub),all=scan(app,r,q),from=(q.page-1)*q.limit,fields=q.fields||(pub?["id",...q.cols.map(c=>c.key)]:null)
 const output=all.slice(from,from+q.limit).map(row=>{if(!fields)return row;const o={id:row.id};if(!pub)o._revision=row._revision;for(const k of fields)o[k]=row[k];return o})
 if(JSON.stringify(output).length>4000000)a.fail(413,"Page too large")
 return {page:q.page,limit:q.limit,total:all.length,has_more:from+q.limit<all.length,rows:output}
}
function aggregate(e,app,p,r){
 a.requirePerm(app,p,r,"read")
 const q=querySpec(e,r,false),metrics=q.i.metrics||[{op:"count",as:"count"}],groups=q.i.group_by||[]
 if(!Array.isArray(metrics)||!metrics.length||metrics.length>12||!Array.isArray(groups)||groups.length>3||new Set(groups).size!==groups.length)a.fail(422,"Invalid aggregate")
 groups.forEach(q.col);const aliases=new Set()
 for(const m of metrics){if(!m||!["count","distinct","sum","avg","min","max"].includes(m.op)||typeof m.as!=="string"||!/^[a-z][a-z0-9_]{0,47}$/.test(m.as)||aliases.has(m.as)||["constructor","prototype","__proto__","group"].includes(m.as))a.fail(422,"Invalid metric");aliases.add(m.as);if(m.op!=="count"||m.field!==undefined){const c=q.col(m.field);if(["sum","avg"].includes(m.op)&&!["integer","decimal"].includes(c.type))a.fail(422,"Numeric metric required")}}
 const all=scan(app,r,q),map=new Map();if(!groups.length)map.set("[]",{keys:[],values:[]})
 for(const row of all){const keys=groups.map(k=>row[k]),key=JSON.stringify(keys);if(!map.has(key)){if(map.size>=500)a.fail(413,"Too many groups");map.set(key,{keys,values:[]})}map.get(key).values.push(row)}
 const result=[]
 for(const g of map.values()){const item={group:Object.fromEntries(groups.map((k,j)=>[k,g.keys[j]]))}
  for(const m of metrics){const v=g.values.map(r=>r[m.field]).filter(x=>x!==null&&x!==undefined&&x!=="")
   if(m.op==="count")item[m.as]=m.field===undefined?g.values.length:v.length
   else if(m.op==="distinct"){const unique=[...new Set(v)];if(unique.length>1000)a.fail(413,"Too many distinct values");item[m.as]=unique}
   else if(m.op==="sum"||m.op==="avg"){const sum=v.reduce((a,b)=>a+b,0);if(!Number.isFinite(sum))a.fail(422,"Aggregate overflow");item[m.as]=m.op==="sum"?sum:v.length?sum/v.length:null}
   else item[m.as]=v.length?v.reduce((a,b)=>m.op==="min"?(a<b?a:b):(a>b?a:b)):null
  }result.push(item)
 }
 return {groups:result,matched:all.length}
}
module.exports={querySpec,scan,query,aggregate}
