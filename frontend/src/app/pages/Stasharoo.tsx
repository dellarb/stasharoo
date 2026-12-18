import {useCallback,useEffect,useState} from 'react'
import {Link,useParams,useNavigate} from 'react-router'
import {useSession} from '../../core/lib/session'
import {pb,invalidateSessionOn401} from '../../core/lib/pb'
import {Notice,PageHeader} from '../../core/ui/Parts'
import {PublicationPanel,Portability,ImportResource,Rollback,ApiConsole,download} from './StasharooExtras'
import {DataGrid,type Column,type GridRow} from './StasharooGrid'
import {BucketBrowser} from './StasharooBucket'
import {SchemaForm,KeyManager,PermissionPicker} from './StasharooForms'
import {AutoId} from './AutoId'
import {slugify,useAutoId} from './slug'
type Obj=Record<string,unknown>
type Resource={id:string;kind:string;slug:string;name:string;owner:string;description:string;permissions:string[];schema_revision:number;trashed_at?:string;public_read?:boolean;public_list?:boolean;public_cache_seconds?:number;file_config?:Obj}
type Row=GridRow
type Actor={admin:boolean;provision:string[]}
const api=async<T,>(path:string,method='GET',body?:unknown):Promise<T>=>{
  const token=pb.authStore.token
  const headers:Record<string,string>={Authorization:token}
  if(body!==undefined&&!(body instanceof FormData))headers['Content-Type']='application/json'
  const r=await fetch('/api/v1'+path,{method,headers,body:body instanceof FormData?body:body===undefined?undefined:JSON.stringify(body)})
  if(r.status===401)invalidateSessionOn401(r.status,token)
  const result=await r.json()
  if(!r.ok)throw Error(result.error||result.message||'Request failed')
  return result as T
}
function msg(e:unknown){return e instanceof Error?e.message:String(e)}
function useLoad<T>(fn:()=>Promise<T>){
  const [data,setData]=useState<T|null>(null),[error,setError]=useState('')
  const reload=useCallback(async()=>{try{setError('');setData(await fn())}catch(e){setError(msg(e))}},[fn])
  useEffect(()=>{void reload()},[reload])
  return {data,error,reload,setError}
}
function Button({children,onClick,disabled=false}:{children:React.ReactNode;onClick:()=>void;disabled?:boolean}){return <button type="button" className="btn" disabled={disabled} onClick={onClick}>{children}</button>}
function ListPage({kind}:{kind:'tables'|'buckets'}){
  const query=useCallback(()=>api<{resources:Resource[]}>('/'+kind),[kind])
  const {data,error,reload,setError}=useLoad(query)
  const [actor,setActor]=useState<Actor|null>(null),[name,setName]=useState(''),[search,setSearch]=useState(''),[sort,setSort]=useState('name')
  useEffect(()=>{void api<Actor>('/me').then(setActor).catch(e=>setError(msg(e)))},[setError])
  const id=useAutoId(name,n=>slugify(n,kind==='tables'?'table':'bucket',x=>!!data?.resources.some(r=>r.slug===x)))
  const taken=!!data?.resources.some(r=>r.slug===id.value),valid=/^[a-z][a-z0-9-]{1,63}$/.test(id.value)
  const create=async()=>{try{await api('/'+kind,'POST',{name:name.trim(),slug:id.value,columns:[]});setName('');id.reset();await reload()}catch(e){setError(msg(e))}}
  return <><PageHeader title={kind==='tables'?'Tables':'Buckets'} lead="Your owned and shared resources."/>
    {error&&<Notice tone="error">{error}</Notice>}
    {actor&&(actor.admin||actor.provision.includes(kind+'.create'))&&<section className="panel sr-stack"><h3>New {kind==='tables'?'table':'bucket'}</h3><form className="sr-stack" onSubmit={e=>{e.preventDefault();void create()}}><div className="sr-line"><input className="sr-autoid-name" aria-label="Name" placeholder="Name" required value={name} onChange={e=>setName(e.target.value)}/><button className="btn btn-primary" disabled={!name.trim()||!valid||taken}>Create</button></div><AutoId label="URL name" hint="Used in links and the API. Permanent once created." value={id.value} custom={id.custom} onChange={id.set} onReset={id.reset} pattern="[a-z][a-z0-9-]{1,63}" invalid={id.value&&taken?'Already in use. Edit it to continue.':id.value&&!valid?'Use lowercase letters, numbers and hyphens, starting with a letter.':''}/></form></section>}
    {actor&&(actor.admin||actor.provision.includes(kind+'.create'))&&<ImportResource kind={kind} reload={reload}/>}
    <section className="panel sr-stack"><div className="sr-line"><input aria-label="Search" placeholder="Search resources" value={search} onChange={e=>setSearch(e.target.value)}/><select aria-label="Sort resources" value={sort} onChange={e=>setSort(e.target.value)}><option value="name">Name</option><option value="slug">Slug</option></select></div>{!data?<p>Loading…</p>:data.resources.filter(r=>(r.name+' '+r.slug).toLowerCase().includes(search.toLowerCase())).sort((a,b)=>(sort==='slug'?a.slug:a.name).localeCompare(sort==='slug'?b.slug:b.name)).map(r=><Link className="sr-resource" key={r.id} to={'/resources/'+kind+'/'+r.slug}><strong>{r.name}</strong><span>{r.slug} · {r.permissions.join(', ')}</span></Link>)}{data?.resources.length===0&&<p>No resources yet.</p>}</section>
  </>
}
export const TablesPage=()=> <ListPage kind="tables"/>
export const BucketsPage=()=> <ListPage kind="buckets"/>
function str(x:unknown){return typeof x==='string'?x:x===undefined||x===null?'':JSON.stringify(x)}
function TableData({base,resource,columns}:{base:string;resource:Resource;columns:Column[]}){
 const [row,setRow]=useState<Row|null>(null),[events,setEvents]=useState<Obj[]>([]),[error,setError]=useState('')
 const history=async(r:Row)=>{setRow(r);setEvents([]);setError('');try{setEvents((await api<{events:Obj[]}>(base+'/rows/'+r.id+'/history')).events)}catch(e){setError(msg(e))}}
 return <><DataGrid base={base} columns={columns} permissions={resource.permissions} history={r=>void history(r)} attachment={(r,c,reload,onError)=><AttachmentCell base={base} row={r} column={c} resource={resource} reload={reload} onError={onError}/>}/>{row&&<section className="panel sr-stack"><div className="sr-line"><h3>Row history · {row.id}</h3><Button onClick={()=>setRow(null)}>Close</Button></div>{error&&<Notice tone="error">{error}</Notice>}{events.map(e=><details key={str(e.id)}><summary>{str(e.operation)} · {str(e.created)} · {str(e.id)}</summary><pre>{JSON.stringify(e.delta,null,2)}</pre></details>)}<Rollback base={base}/></section>}</>
}
function Access({base,resource}:{base:string;resource:Resource}){
  const q=useCallback(()=>api<{grants:{kind:string;id:string;permissions:string[]}[]}>(base+'/access'),[base]);const {data,error,reload,setError}=useLoad(q)
  const [kind,setKind]=useState('user'),[id,setId]=useState(''),[grants,setGrants]=useState<string[]>(['read']),[lookup,setLookup]=useState(''),[people,setPeople]=useState<{id:string;email:string;name:string}[]>([]),[keys,setKeys]=useState<{id:string;name:string;enabled:boolean}[]>([])
  useEffect(()=>{void api<{keys:typeof keys}>('/keys').then(r=>setKeys(r.keys)).catch(()=>{})},[])
  const submit=async()=>{try{await api(base+'/access/'+kind+'/'+encodeURIComponent(id),'PUT',{permissions:grants});await reload()}catch(e){setError(msg(e))}}
  const search=async()=>{try{setPeople((await api<{users:typeof people}>('/users?q='+encodeURIComponent(lookup))).users)}catch(e){setError(msg(e))}}
  return <section className="panel sr-stack"><h3>Access</h3>{error&&<Notice tone="error">{error}</Notice>}<p>Owner: {resource.owner}</p>{data?.grants.map(g=><div key={g.kind+g.id} className="sr-resource"><strong>{g.kind}: {g.id}</strong><span>{g.permissions.join(', ')}</span><Button onClick={()=>{setKind(g.kind);setId(g.id);setGrants(g.permissions)}}>Edit</Button><Button onClick={()=>{void api(base+'/access/'+g.kind+'/'+g.id,'DELETE').then(reload).catch(e=>setError(msg(e)))}}>Revoke</Button></div>)}<div className="sr-line"><input value={lookup} aria-label="Find user" placeholder="Find user by name or email" onChange={e=>setLookup(e.target.value)}/><Button onClick={()=>void search()}>Find</Button></div>{people.map(p=><Button key={p.id} onClick={()=>{setKind('user');setId(p.id)}}>{p.name||p.email}</Button>)}<select aria-label="Principal type" value={kind} onChange={e=>{setKind(e.target.value);setId('')}}><option value="user">User</option><option value="key">API key</option></select>{kind==='key'&&<select aria-label="Managed API key" value={keys.some(k=>k.id===id)?id:''} onChange={e=>setId(e.target.value)}><option value="">Choose managed key or enter ID</option>{keys.map(k=><option key={k.id} value={k.id}>{k.name}{k.enabled?'':' (disabled)'}</option>)}</select>}<input aria-label="Principal ID" placeholder="Principal ID" value={id} onChange={e=>setId(e.target.value)}/><PermissionPicker value={grants} onChange={setGrants} allowed={resource.permissions}/><Button disabled={!id} onClick={()=>void submit()}>Save grant</Button></section>
}
function History({base}:{base:string}){const [events,setEvents]=useState<Obj[]>([]),[cursor,setCursor]=useState(0),[more,setMore]=useState(false),[error,setError]=useState('');const load=useCallback(async(after=0)=>{try{const r=await api<{events:Obj[];next_cursor:number;has_more:boolean}>(base+'/history?after='+after);setEvents(old=>after?[...old,...r.events]:r.events);setCursor(r.next_cursor);setMore(r.has_more);setError('')}catch(e){setError(msg(e))}},[base]);useEffect(()=>{void load()},[load]);return <section className="panel sr-stack"><h3>Activity</h3>{error&&<Notice tone="error">{error}</Notice>}<Button onClick={()=>void load()}>Refresh history</Button>{events.map(e=><details key={str(e.id)}><summary>{str(e.operation)} · {str(e.actor)} · {str(e.created)}</summary><pre>{JSON.stringify(e,null,2)}</pre></details>)}{more&&<Button onClick={()=>void load(cursor)}>Load more</Button>}</section>}
function ResourceSettings({base,resource,reload}:{base:string;resource:Resource;reload:()=>Promise<void>}){
 const {profile}=useSession(),navigate=useNavigate(),cfg=resource.file_config||{}
 const [name,setName]=useState(resource.name),[description,setDescription]=useState(resource.description||''),[maxSize,setMaxSize]=useState(String(cfg.max_size||20971520)),[mime,setMime]=useState(Array.isArray(cfg.mime_types)?cfg.mime_types.join('\n'):''),[extensions,setExtensions]=useState(Array.isArray(cfg.extensions)?cfg.extensions.join('\n'):''),[owner,setOwner]=useState(''),[lookup,setLookup]=useState(''),[users,setUsers]=useState<{id:string;name:string;email:string}[]>([]),[error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState(false)
 const canManage=resource.permissions.includes('manage_structure'),canTransfer=profile.role==='admin'||profile.id===resource.owner
 const lines=(s:string)=>s.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)
 async function run(fn:()=>Promise<void>){if(busy)return;setBusy(true);setError('');setSuccess('');try{await fn()}catch(e){setError(msg(e))}finally{setBusy(false)}}
 return <section className="panel sr-stack"><h3>Resource settings</h3>{error&&<Notice tone="error">{error}</Notice>}{success&&<Notice tone="ok">{success}</Notice>}
 <form className="sr-editor" onSubmit={e=>{e.preventDefault();void run(async()=>{await api(base,'PATCH',{name,description,...(resource.kind==='buckets'?{file_config:{max_size:Number(maxSize),mime_types:lines(mime),extensions:lines(extensions)}}:{})});await reload();setSuccess('Settings saved.')})}}>
 <label>Display name<input required readOnly={!canManage} value={name} onChange={e=>setName(e.target.value)}/></label><AutoId label="URL name" hint="Permanent. Used in links and the API." value={resource.slug} custom={false} readOnly onChange={()=>{}} onReset={()=>{}}/><label>Description<textarea readOnly={!canManage} value={description} onChange={e=>setDescription(e.target.value)}/></label>
 {resource.kind==='buckets'&&<><label>Maximum file size (bytes)<input type="number" min={1} max={20971520} readOnly={!canManage} value={maxSize} onChange={e=>setMaxSize(e.target.value)}/></label><label>Allowed MIME types (blank allows all)<textarea readOnly={!canManage} value={mime} onChange={e=>setMime(e.target.value)}/></label><label>Allowed extensions (one per line)<textarea readOnly={!canManage} value={extensions} onChange={e=>setExtensions(e.target.value)}/></label></>}{canManage&&<div className="sr-line"><button className="btn btn-primary" disabled={busy}>Save settings</button></div>}</form>
 {canTransfer&&<details className="sr-stack"><summary>Transfer ownership</summary><p>Current owner: {resource.owner}</p><div className="sr-line"><input value={lookup} aria-label="Find new owner" placeholder="Find by email or name" onChange={e=>setLookup(e.target.value)}/><button className="btn" disabled={lookup.length<3||busy} onClick={()=>void run(async()=>{setUsers((await api<{users:typeof users}>('/users?q='+encodeURIComponent(lookup))).users)})}>Find</button></div><select aria-label="New owner" value={owner} onChange={e=>setOwner(e.target.value)}><option value="">Select active user</option>{users.map(u=><option key={u.id} value={u.id}>{u.name||u.email}</option>)}</select><button className="btn" disabled={!owner||busy} onClick={()=>{if(window.confirm('Transfer ownership? You may lose access.'))void run(async()=>{await api(base+'/owner','PUT',{owner,confirm:resource.slug});navigate('/'+resource.kind)})}}>Transfer owner</button></details>}
 {resource.permissions.includes('delete_resource')&&<div className="sr-review sr-stack"><h4>Delete resource</h4><p>Moves the entire resource to the recycle bin and disables existing links and integrations until restoration.</p><button className="btn" disabled={busy} onClick={()=>{if(window.confirm('Move '+resource.name+' to recycle bin?'))void run(async()=>{await api(base,'DELETE',{confirm:resource.slug});navigate('/'+resource.kind)})}}>Move to recycle bin</button></div>}</section>
}
export function ResourcePage(){const {kind,ref}=useParams();return <ResourceDetail key={kind+'/'+ref}/>}
function ResourceDetail(){
  const {kind,ref}=useParams(),base='/'+kind+'/'+ref
  const q=useCallback(()=>api<Resource>(base),[base]);const {data,error,reload}=useLoad(q)
  const [columns,setColumns]=useState<Column[]>([]),[tab,setTab]=useState(''),[schemaError,setSchemaError]=useState('')
  const loadSchema=useCallback(async()=>{if(kind==='tables'&&data?.permissions.includes('read'))try{setColumns((await api<{columns:Column[]}>(base+'/schema')).columns)}catch(e){setSchemaError(msg(e))}},[base,kind,data])
  useEffect(()=>{void loadSchema()},[loadSchema])
  if(error)return <section className="panel"><Notice tone="error">{error}</Notice></section>
  if(!data)return <section className="panel">{error?<Notice tone="error">{error}</Notice>:<p>Loading…</p>}</section>
  const tabs=[...(data.permissions.includes('read')?[kind==='tables'?'Data':'Files',...(kind==='tables'?['Schema']:[]),'History']:[]),...(data.permissions.includes('control_access')?['Access']:[]),'Settings'];const current=tabs.includes(tab)?tab:tabs[0]
  return <><PageHeader title={data.name} lead={data.slug} back={{to:'/'+data.kind,label:data.kind==='tables'?'Tables':'Buckets'}}/>{schemaError&&<Notice tone="error">{schemaError}</Notice>}<div className="sr-line">{tabs.map(t=><button className={'btn '+(current===t?'btn-primary':'')} key={t} onClick={()=>setTab(t)}>{t}</button>)}</div>
    {current==='Data'&&<TableData base={base} resource={data} columns={columns}/>}
    {current==='Schema'&&<SchemaForm base={base} permissions={data.permissions} columns={columns} reload={loadSchema}/>}
    {current==='Files'&&<BucketBrowser base={base} permissions={data.permissions}/>}
    {current==='Access'&&<><Access base={base} resource={data}/>{data.permissions.includes('read')&&<PublicationPanel base={base} resource={data}/>}</>}
    {current==='History'&&<><History base={base}/>{kind==='tables'&&<Rollback base={base}/>}</>}
    {current==='Settings'&&<><ResourceSettings base={base} resource={data} reload={reload}/><Portability base={base} resource={data} reload={reload}/></>}</>
}
export function KeysPage(){return <KeyManager/>}
export function TrashPage(){const q=useCallback(()=>api<{resources:Resource[]}>('/recycle-bin'),[]);const {data,error,reload,setError}=useLoad(q);return <><PageHeader title="Recycle bin"/><section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}{data?.resources.map(r=><div key={r.id} className="sr-resource"><strong>{r.name}</strong><Button onClick={()=>{if(window.confirm('Restore resource and its previous grants?'))void api('/recycle-bin/'+r.id+'/restore','POST',{confirm:r.slug}).then(reload).catch(e=>setError(msg(e)))}}>Restore</Button><Button onClick={()=>{if(window.confirm("Permanently purge this resource and its files?"))void api("/recycle-bin/"+r.id,"DELETE",{confirm:r.slug}).then(reload).catch(e=>setError(msg(e)))}}>Purge</Button></div>)}</section></>}
export function DocsPage(){return <><PageHeader title="API documentation"/><section className="panel sr-stack"><p><a href="/openapi.json" target="_blank" rel="noreferrer">OpenAPI specification</a></p><p><a href="/SKILL.md" download>Download agent SKILL.md</a></p><p>Send scoped API keys in the X-Stasharoo-Key header. Discover resources, read schemas and use atomic upsert for external identifiers.</p></section><ApiConsole/></>}

function AttachmentCell({base,row,column,resource,reload,onError}:{base:string;row:Row;column:Column;resource:Resource;reload:()=>Promise<void>;onError:(s:string)=>void}){
 const v=row[column.key],names=(Array.isArray(v)?v:v?[v]:[]).map(String),path=base+'/rows/'+row.id+'/attachments/'+column.key
 return <div className="sr-stack">{names.map(n=><div className="sr-line" key={n}><button className="btn" onClick={()=>void download(path+'/'+encodeURIComponent(n),n).catch(e=>onError(msg(e)))}>{n}</button>{resource.permissions.includes('update')&&<Button onClick={()=>{if(window.confirm('Remove attachment?'))void api(path+'/'+encodeURIComponent(n),'DELETE',{_revision:row._revision}).then(reload).catch(e=>onError(msg(e)))}}>Remove</Button>}{resource.permissions.includes('control_access')&&<><Button onClick={()=>void api<{url:string}>(base+'/share-links','POST',{record_id:row.id,field:column.key,file_id:n}).then(r=>window.prompt('Copy share link',location.origin+r.url)).catch(e=>onError(msg(e)))}>Share</Button><Button onClick={()=>void api(base+'/share-links','DELETE',{record_id:row.id,field:column.key,file_id:n}).then(reload).catch(e=>onError(msg(e)))}>Revoke</Button></>}</div>)}{resource.permissions.includes('update')&&<input type="file" multiple onChange={e=>{const f=e.target.files;if(!f?.length)return;const form=new FormData();for(const item of Array.from(f))form.append('file',item);form.set('operation','append');form.set('_revision',String(row._revision));void api(path,'POST',form).then(reload).catch(e=>onError(msg(e)))}}/>}</div>
}
