// Run with PB_BIN=/path/to/pocketbase RELEASE_DIR=/path/to/release node --test ...
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createServer} from 'node:net'
const PB=process.env.PB_BIN,release=resolve(process.env.RELEASE_DIR||'release')
const delay=ms=>new Promise(r=>setTimeout(r,ms))
test('stock PocketBase: resource isolation, key lifecycle, history, public access, archive and recycle', {skip:!PB,timeout:120000},async()=>{
 const data=mkdtempSync(join(tmpdir(),'stasharoo-')),server=createServer()
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r))
 const base='http://127.0.0.1:'+port,env={...process.env,APP_ENV:'development',PB_PUBLIC_URL:base,PB_ENCRYPTION_KEY:'stasharoo-runtime-test-key-12345',AUTH_METHODS:'password',SMTP_REQUIRED:'0',RATE_LIMITS:'off',BOOTSTRAP_ADMIN_EMAIL:'admin@example.com',BOOTSTRAP_ADMIN_PASSWORD:'admin-password-test'}
 const dirs=['--dir='+data,'--hooksDir='+join(release,'pb_hooks'),'--migrationsDir='+join(release,'pb_migrations'),'--publicDir='+join(release,'pb_public'),'--encryptionEnv=PB_ENCRYPTION_KEY']
 let child,log=''
 async function api(path,method='GET',body,token,expected=200){
  const h={...(token?{Authorization:token}:{}),...(body!==undefined&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})}
  const r=await fetch(base+path,{method,headers:h,body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body)})
  const contentType=r.headers.get('content-type')||'';const result=contentType.includes('json')?await r.json():new Uint8Array(await r.arrayBuffer())
  assert.equal(r.status,expected,method+' '+path+' '+(contentType.includes('json')?JSON.stringify(result):'binary')+'\n'+log.slice(-2000))
  return result
 }
 try{
  const su=spawnSync(PB,['superuser','upsert','su@example.com','superuser-password-test',...dirs],{env,encoding:'utf8',timeout:30000});assert.equal(su.status,0,su.stderr)
  child=spawn(PB,['serve','--http=127.0.0.1:'+port,...dirs],{env});child.stdout.on('data',d=>log+=d);child.stderr.on('data',d=>log+=d)
  let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok){ready=true;break}}catch{}await delay(200)}assert.ok(ready,log)
  const login=await api('/api/collections/users/auth-with-password','POST',{identity:'admin@example.com',password:'admin-password-test'});const admin=login.token
  const v='/api/v1',table=await api(v+'/tables','POST',{slug:'cost-centres',name:'Cost centres',columns:[{key:'code',type:'text',unique:true,required:true},{key:'name',type:'text'}]},admin)
  const row=await api(v+'/tables/cost-centres/rows','POST',{code:'0042',name:'Synthetic'},admin)
  const k=await api(v+'/keys','POST',{name:'reader'},admin)
  await api(v+'/tables/cost-centres/access/key/'+k.id,'PUT',{permissions:['read']},admin)
  const token='Bearer '+k.token
  const list=await api(v+'/tables/cost-centres/rows','GET',undefined,token);assert.equal(list.rows[0].code,'0042')
  await api(v+'/tables/cost-centres/rows','POST',{code:'other'},token,403)
  await api(v+'/tables/cost-centres/rows/'+row.id,'PATCH',{name:'Changed',_revision:row._revision},admin)
  await api(v+'/tables/cost-centres/rows/'+row.id,'PATCH',{name:'Stale',_revision:row._revision},admin,409)
  const history=await api(v+'/tables/cost-centres/history','GET',undefined,token);assert.ok(history.events.length>=3)
  await api('/public/v1/tables/cost-centres/rows','GET',undefined,undefined,404)
  await api(v+'/tables/cost-centres/publication','PUT',{public_read:true,confirm:'cost-centres'},admin)
  const pub=await api('/public/v1/tables/cost-centres/rows');assert.equal(pub.rows[0].code,'0042');assert.ok(!('created_by' in pub.rows[0]))
  await api(v+'/tables/cost-centres/exports?format=xlsx','GET',undefined,admin)
  const pack=await api(v+'/tables/cost-centres/package','GET',undefined,admin);assert.ok(pack.length>22)
  const cloned=await api(v+'/tables/cost-centres/clone','POST',{slug:'copy-centres'},admin);assert.notEqual(cloned.id,table.id)
  await api(v+'/tables/copy-centres','GET',undefined,token,404)
  const b=await api(v+'/buckets','POST',{slug:'files-test',name:'Files'},admin)
  const f=new FormData();f.set('path','sample.txt');f.set('file',new Blob(['hello']),'sample.txt')
  const uploaded=await api(v+'/buckets/files-test/files','POST',f,admin);assert.equal(uploaded.byte_size,5)
  const link=await api(v+'/buckets/files-test/share-links','POST',{file_id:uploaded.id},admin)
  assert.equal(Buffer.from(await api(link.url)).toString(),'hello')
  await api(v+'/buckets/files-test/share-links','DELETE',{file_id:uploaded.id},admin)
  await api(link.url,'GET',undefined,undefined,404)
  await api(v+'/buckets/files-test','DELETE',{confirm:'files-test'},admin)
  await api(v+'/buckets/files-test','GET',undefined,admin,404)
  await api(v+'/recycle-bin/'+b.id+'/restore','POST',{confirm:'files-test'},admin)
  await api(v+'/buckets/files-test','GET',undefined,admin)
  await api(v+'/keys/'+k.id,'DELETE',undefined,admin)
  await api(v+'/tables/cost-centres/rows','GET',undefined,token,401)
 }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),delay(2000)])}rmSync(data,{recursive:true,force:true})}
})
