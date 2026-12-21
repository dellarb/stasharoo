const a=require(__hooks+"/app_sr_auth.js"),z=require(__hooks+"/app_sr_archive.js")
function mime(b){
 const starts=(values,off=0)=>values.every((x,i)=>b[i+off]===x),ascii=(s,off=0)=>starts(Array.from(s,x=>x.charCodeAt(0)),off)
 if(starts([137,80,78,71,13,10,26,10]))return "image/png"
 if(starts([255,216,255]))return "image/jpeg"
 if(ascii("GIF87a")||ascii("GIF89a"))return "image/gif"
 if(ascii("RIFF")&&ascii("WEBP",8))return "image/webp"
 if(ascii("%PDF-"))return "application/pdf"
 if(starts([80,75,3,4]))return "application/zip"
 // Unknown or ambiguous content is deliberately treated as binary.
 return "application/octet-stream"
}
function config(r){return a.json(r,"file_config",{})}
function checked(app,r,f){
 const admin=require(__hooks+"/app_sr_admin.js"),cfg=config(r),limit=Math.min(admin.uploadLimit(app),cfg.max_size||20971520)
 if(f.size>limit)a.fail(413,"File exceeds configured maximum")
 const b=z.uploadedBytes(f,limit),type=mime(b),name=String(f.originalName)
 if(cfg.mime_types?.length&&!cfg.mime_types.includes(type))a.fail(422,"File MIME not allowed")
 if(cfg.extensions?.length&&!cfg.extensions.some(x=>name.toLowerCase().endsWith("."+x)))a.fail(422,"File extension not allowed")
 return {mime_type:type,sha256:z.sha256(b),byte_size:b.length,original_name:name.slice(0,255),etag:"",s3_meta:{}}
}
function parse(b){
 if(!b||typeof b!=="object"||Array.isArray(b))a.fail(422,"Invalid file configuration")
 const cfg={}
 if("max_size" in b){if(!Number.isSafeInteger(b.max_size)||b.max_size<1||b.max_size>1073741824)a.fail(422,"Invalid max size");cfg.max_size=b.max_size}
 if("mime_types" in b){if(!Array.isArray(b.mime_types)||b.mime_types.length>50||b.mime_types.some(x=>typeof x!=="string"||!(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/).test(x)))a.fail(422,"Invalid MIME list");cfg.mime_types=[...new Set(b.mime_types)]}
 if("extensions" in b){if(!Array.isArray(b.extensions)||b.extensions.length>50||b.extensions.some(x=>typeof x!=="string"||!(/^[a-z0-9]{1,12}$/).test(x)))a.fail(422,"Invalid extension list");cfg.extensions=[...new Set(b.extensions)]}
 return cfg
}
module.exports={mime,config,checked,parse}
