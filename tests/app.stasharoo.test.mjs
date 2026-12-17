import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {createRequire} from 'node:module'
const root=fileURLToPath(new URL('..',import.meta.url)),hooks=join(root,'pb_hooks')
const fail=(status,message)=>{throw Object.assign(Error(message),{status})}
function load(name,requireFn=()=>({fail})){
 const module={exports:{}}
 new Function('require','__hooks','module',readFileSync(join(hooks,name),'utf8'))(requireFn,hooks,module)
 return module.exports
}
test('all application hooks and migrations parse',()=>{
 for(const directory of ['pb_hooks','pb_migrations'])for(const name of readdirSync(join(root,directory)).filter(n=>/^(app_|171).*\.js$/.test(n))){
  assert.doesNotThrow(()=>new Function(readFileSync(join(root,directory,name),'utf8')),name)
 }
})
test('checksum standard vectors and binary equivalence',()=>{
 const z=load('app_sr_archive.js')
 for(const bytes of [Buffer.alloc(0),Buffer.from('abc'),Buffer.from([0,255,128,10,0]),Buffer.alloc(1000,129)])assert.equal(z.sha256(bytes),createHash('sha256').update(bytes).digest('hex'))
 assert.equal(z.crc(Buffer.from('123456789')),0xcbf43926)
})
test('archive paths fail closed',()=>{
 const z=load('app_sr_archive.js')
 for(const path of ['../x','/x','x/../../y','x\\y','x/%2e%2e/y','C:x','x//y','x/./y'])assert.throws(()=>z.path(path))
 assert.equal(z.path('folder/document.txt'),'folder/document.txt')
 assert.throws(()=>z.decode(new Uint8Array(22)))
})
test('CSV handles quoted commas, newlines and formula-safe export',()=>{
 const m=load('app_sr_import.js')
 const rows=m.parseCSV('code,label\r\n001,"Hello, world"\r\n002,"a\nb"')
 assert.deepEqual(rows.rows,[{code:'001',label:'Hello, world'},{code:'002',label:'a\nb'}])
 assert.throws(()=>m.parseCSV('x,x\n1,2'))
 assert.throws(()=>m.parseCSV('a\n"broken'))
 assert.equal(m.escapeCSV('=1+1'),'"\'=1+1"')
})
test('schema conversions reject loss of significant text',()=>{
 const m=load('app_sr_schema_edit.js')
 assert.equal(m.convert({type:'text'},{type:'integer'},'42'),42)
 assert.throws(()=>m.convert({type:'text'},{type:'integer'},'0042'))
 assert.throws(()=>m.convert({type:'decimal'},{type:'integer'},2.5))
})
test('XML parser rejects DTD and malformed input',()=>{
 const m=load('app_sr_xlsx.js',p=>p.includes('archive')?{text:b=>Buffer.from(b).toString('utf8')}:{fail})
 assert.equal(m.xml(Buffer.from('<a><b>x&amp;y</b></a>')).children[0].text,'x&y')
 assert.throws(()=>m.xml(Buffer.from('<!DOCTYPE a><a/>')))
 assert.throws(()=>m.xml(Buffer.from('<a><b></a>')))
 assert.equal(m.excelDate(61,false),'1900-03-01T00:00:00.000Z')
 assert.throws(()=>m.excelDate(60,false))
})
test('API contract has unique operation IDs and no credential examples',()=>{
 const c=load('app_sr_contract.js'),spec=c.contract()
 const ids=Object.values(spec.paths).flatMap(p=>Object.values(p).map(o=>o.operationId))
 assert.equal(new Set(ids).size,ids.length)
 assert.match(c.skill(),/Authorization: Bearer <key>/)
 assert.ok(spec.paths['/api/v1/tables/{ref}/rows/upsert'].post)
})
test('ZIP and XLSX roundtrip using compiled pinned vendor',()=>{
 const require=createRequire(import.meta.url),vendor=require(join(root,'frontend/.archive-build/index.js'))
 const z=load('app_sr_archive.js',p=>p.includes('vendor')?vendor:{fail})
 const encoded=z.encode({'folder/a.txt':Buffer.from('hello')})
 assert.equal(Buffer.from(z.decode(encoded)['folder/a.txt']).toString(),'hello')
 const x=load('app_sr_xlsx.js',p=>p.includes('archive')?z:{fail})
 const workbook=x.exportWorkbook([{key:'code'},{key:'value'},{key:'flag'}],[{code:'0042',value:3.5,flag:true}])
 const parsed=x.workbook(workbook)
 assert.deepEqual(parsed.rows,[{code:'0042',value:3.5,flag:true}])
})
