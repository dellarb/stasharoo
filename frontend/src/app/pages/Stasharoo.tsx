import {useCallback,useEffect,useState} from 'react'
import {Link,useParams} from 'react-router'
import {pb,invalidateSessionOn401} from '../../core/lib/pb'
import {Notice,PageHeader} from '../../core/ui/Parts'
type Obj=Record<string,unknown>
type Resource={id:string;kind:string;slug:string;name:string;owner:string;description:string;permissions:string[];schema_revision:number}
type Column={id:string;key:string;type:string;label:string;required:boolean;unique:boolean;generated?:string;values?:string[]}
type Row=Obj&{id:string;_revision:number}
type Key={id:string;name:string;enabled:boolean;administrator:boolean;expires:string;manager:string;provision:string[];global:Record<string,string[]>}
type Actor={admin:boolean;provision:string[]}
const perms=['read','create','update','delete','manage_structure','control_access','delete_resource']
const kinds=['text','long_text','integer','decimal','boolean','date','datetime','email','url','single_select','multiple_select','json','file']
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
  const [actor,setActor]=useState<Actor|null>(null),[name,setName]=useState(''),[slug,setSlug]=useState(''),[search,setSearch]=useState('')
  useEffect(()=>{void api<Actor>('/me').then(setActor).catch(e=>setError(msg(e)))},[setError])
  const create=async()=>{try{await api('/'+kind,'POST',{name,slug,columns:[]});setName('');setSlug('');await reload()}catch(e){setError(msg(e))}}
  return <><PageHeader title={kind==='tables'?'Tables':'Buckets'} lead="Your owned and shared resources."/>
    {error&&<Notice tone="error">{error}</Notice>}
    {actor&&(actor.admin||actor.provision.includes(kind+'.create'))&&<section className="panel sr-stack"><h3>New {kind==='tables'?'table':'bucket'}</h3><form className="sr-line" onSubmit={e=>{e.preventDefault();void create()}}><input aria-label="Name" placeholder="Name" required value={name} onChange={e=>setName(e.target.value)}/><input aria-label="Slug" placeholder="immutable-slug" required value={slug} onChange={e=>setSlug(e.target.value)}/><button className="btn btn-primary">Create</button></form></section>}
    <section className="panel sr-stack"><input aria-label="Search" placeholder="Search resources" value={search} onChange={e=>setSearch(e.target.value)}/>{!data?<p>Loading…</p>:data.resources.filter(r=>(r.name+' '+r.slug).toLowerCase().includes(search.toLowerCase())).map(r=><Link className="sr-resource" key={r.id} to={'/resources/'+kind+'/'+r.slug}><strong>{r.name}</strong><span>{r.slug} · {r.permissions.join(', ')}</span></Link>)}{data?.resources.length===0&&<p>No resources yet.</p>}</section>
  </>
}
export const TablesPage=()=> <ListPage kind="tables"/>
export const BucketsPage=()=> <ListPage kind="buckets"/>
function decode(c:Column,v:string):unknown{
  if(c.type==='integer'||c.type==='decimal'){if(!v.trim()||!Number.isFinite(Number(v)))throw Error('Enter a valid number');return Number(v)}
  if(c.type==='boolean')return v==='true'
  if(c.type==='json'||c.type==='multiple_select')return JSON.parse(v)
  return v
}
function str(x:unknown){return typeof x==='string'?x:x===undefined||x===null?'':JSON.stringify(x)}
function Cell({column,value,editable,save}:{column:Column;value:unknown;editable:boolean;save:(v:unknown)=>void}){
  const [draft,setDraft]=useState(str(value))
  useEffect(()=>{setDraft(str(value))},[value])
  const commit=()=>{if(draft!==str(value))try{save(decode(column,draft))}catch{setDraft(str(value))}}
  if(!editable||column.generated||column.type==='file')return <span>{str(value)}</span>
  if(column.type==='boolean')return <input aria-label={column.label} type="checkbox" checked={value===true} onChange={e=>save(e.target.checked)}/>
  if(column.type==='single_select')return <select aria-label={column.label} value={str(value)} onChange={e=>save(e.target.value)}><option value="">—</option>{column.values?.map(v=><option key={v}>{v}</option>)}</select>
  return <input aria-label={column.label} value={draft} onChange={e=>setDraft(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();if(e.key==='Escape'){setDraft(str(value));e.preventDefault()}}}/>
}
function TableData({base,resource,columns}:{base:string;resource:Resource;columns:Column[]}){
  const [page,setPage]=useState(1),[filter,setFilter]=useState(''),[sort,setSort]=useState('id'),[draft,setDraft]=useState<Obj>({}),[selected,setSelected]=useState<string[]>([])
  const q=useCallback(()=>api<{rows:Row[];has_more:boolean}>(base+'/rows?'+new URLSearchParams({page:String(page),filter,sort})),[base,page,filter,sort])
  const {data,error,reload,setError}=useLoad(q)
  const change=async(row:Row,key:string,value:unknown)=>{try{await api(base+'/rows/'+row.id,'PATCH',{[key]:value,_revision:row._revision});await reload()}catch(e){setError(msg(e))}}
  const add=async()=>{try{await api(base+'/rows','POST',draft);setDraft({});await reload()}catch(e){setError(msg(e))}}
  const remove=async()=>{if(!window.confirm('Delete selected rows?'))return;try{await api(base+'/rows/bulk','POST',{operations:(data?.rows||[]).filter(r=>selected.includes(r.id)).map(r=>({operation:'delete',id:r.id,data:{_revision:r._revision}}))});setSelected([]);await reload()}catch(e){setError(msg(e))}}
  const paste=async(e:React.ClipboardEvent<HTMLTableCellElement>,rowIndex:number,colIndex:number)=>{
    const text=e.clipboardData.getData('text/plain');if(!text.includes('\t')&&!text.includes('\n'))return
    e.preventDefault()
    try{
      if(!resource.permissions.includes('update'))throw Error('Update permission required')
      const cells=text.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n').map(x=>x.split('\t'))
      const ops=cells.map((values,i)=>{const row=data?.rows[rowIndex+i];if(!row)throw Error('Paste exceeds loaded rows');const patch:Obj={_revision:row._revision};values.forEach((v,j)=>{const col=columns[colIndex+j];if(!col||col.generated||col.type==='file')throw Error('Paste includes unsupported column');patch[col.key]=decode(col,v)});return {operation:'update',id:row.id,data:patch}})
      await api(base+'/rows/bulk','POST',{operations:ops});await reload()
    }catch(err){setError(msg(err))}
  }
  return <section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}<div className="sr-line"><input placeholder="Filter e.g. code.eq.4100" aria-label="Filter" value={filter} onChange={e=>{setFilter(e.target.value);setPage(1)}}/><Button onClick={()=>void reload()}>Refresh</Button>{resource.permissions.includes('delete')&&<Button disabled={!selected.length} onClick={()=>void remove()}>Delete selected</Button>}</div>
    <div className="sr-grid"><table><thead><tr><th>✓</th>{columns.map(c=><th key={c.id}><button type="button" onClick={()=>setSort(sort===c.key?'-'+c.key:c.key)}>{c.label}</button></th>)}</tr></thead><tbody>{data?.rows.map((r,i)=><tr key={r.id}><td><input type="checkbox" aria-label={'Select '+r.id} checked={selected.includes(r.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,r.id]:old.filter(x=>x!==r.id))}/></td>{columns.map((c,j)=><td key={c.id} onPaste={e=>void paste(e,i,j)}><Cell column={c} value={r[c.key]} editable={resource.permissions.includes('update')} save={v=>void change(r,c.key,v)}/></td>)}</tr>)}{resource.permissions.includes('create')&&<tr><td><Button onClick={()=>void add()}>Add</Button></td>{columns.map(c=><td key={c.id}><Cell column={c} value={draft[c.key]} editable={true} save={v=>setDraft(old=>({...old,[c.key]:v}))}/></td>)}</tr>}</tbody></table></div>
    <div className="sr-line"><Button disabled={page===1} onClick={()=>setPage(x=>x-1)}>Previous</Button><span>Page {page}</span><Button disabled={!data?.has_more} onClick={()=>setPage(x=>x+1)}>Next</Button></div>
  </section>
}
function SchemaEditor({base,resource,columns,reload}:{base:string;resource:Resource;columns:Column[];reload:()=>Promise<void>}){
  const [key,setKey]=useState(''),[type,setType]=useState('text'),[label,setLabel]=useState(''),[required,setRequired]=useState(false),[unique,setUnique]=useState(false),[options,setOptions]=useState('{}'),[error,setError]=useState('')
  const add=async()=>{try{await api(base+'/columns','POST',{...JSON.parse(options),key,type,label,required,unique});setKey('');setLabel('');await reload()}catch(e){setError(msg(e))}}
  return <section className="panel sr-stack"><h3>Columns</h3>{error&&<Notice tone="error">{error}</Notice>}{columns.map(c=><div className="sr-resource" key={c.id}><strong>{c.label}</strong><span>{c.key} · {c.type}{c.unique?' · unique':''}{c.required?' · required':''}</span></div>)}
    {resource.permissions.includes('manage_structure')&&<form className="sr-stack" onSubmit={e=>{e.preventDefault();void add()}}><div className="sr-line"><input required aria-label="Column identifier" placeholder="column_key" value={key} onChange={e=>setKey(e.target.value)}/><input aria-label="Label" placeholder="Label" value={label} onChange={e=>setLabel(e.target.value)}/><select aria-label="Type" value={type} onChange={e=>setType(e.target.value)}>{kinds.map(k=><option key={k}>{k}</option>)}</select></div><label><input type="checkbox" checked={required} onChange={e=>setRequired(e.target.checked)}/> Required</label><label><input type="checkbox" checked={unique} onChange={e=>setUnique(e.target.checked)}/> Unique</label><label>Additional options (JSON)<textarea value={options} onChange={e=>setOptions(e.target.value)}/></label><button className="btn btn-primary">Add column</button></form>}
  </section>
}
function Access({base,resource}:{base:string;resource:Resource}){
  const q=useCallback(()=>api<{grants:{kind:string;id:string;permissions:string[]}[]}>(base+'/access'),[base]);const {data,error,reload,setError}=useLoad(q)
  const [kind,setKind]=useState('user'),[id,setId]=useState(''),[grants,setGrants]=useState<string[]>(['read']),[lookup,setLookup]=useState(''),[people,setPeople]=useState<{id:string;email:string;name:string}[]>([])
  const submit=async()=>{try{await api(base+'/access/'+kind+'/'+encodeURIComponent(id),'PUT',{permissions:grants});await reload()}catch(e){setError(msg(e))}}
  const search=async()=>{try{setPeople((await api<{users:typeof people}>('/users?q='+encodeURIComponent(lookup))).users)}catch(e){setError(msg(e))}}
  return <section className="panel sr-stack"><h3>Access</h3>{error&&<Notice tone="error">{error}</Notice>}<p>Owner: {resource.owner}</p>{data?.grants.map(g=><div key={g.kind+g.id} className="sr-resource"><strong>{g.kind}: {g.id}</strong><span>{g.permissions.join(', ')}</span><Button onClick={()=>{setKind(g.kind);setId(g.id);setGrants(g.permissions)}}>Edit</Button><Button onClick={()=>{void api(base+'/access/'+g.kind+'/'+g.id,'DELETE').then(reload).catch(e=>setError(msg(e)))}}>Revoke</Button></div>)}<div className="sr-line"><input value={lookup} aria-label="Find user" placeholder="Find user by name or email" onChange={e=>setLookup(e.target.value)}/><Button onClick={()=>void search()}>Find</Button></div>{people.map(p=><Button key={p.id} onClick={()=>{setKind('user');setId(p.id)}}>{p.name||p.email}</Button>)}<select value={kind} onChange={e=>setKind(e.target.value)}><option value="user">User</option><option value="key">API key</option></select><input placeholder="Principal ID" value={id} onChange={e=>setId(e.target.value)}/>{perms.filter(p=>resource.permissions.includes(p)).map(p=><label key={p}><input type="checkbox" checked={grants.includes(p)} onChange={e=>setGrants(old=>e.target.checked?[...old,p]:old.filter(x=>x!==p))}/> {p}</label>)}<Button disabled={!id} onClick={()=>void submit()}>Save grant</Button></section>
}
function History({base}:{base:string}){const q=useCallback(()=>api<{events:Obj[]}>(base+'/history'),[base]);const {data,error}=useLoad(q);return <section className="panel sr-stack"><h3>Activity</h3>{error&&<Notice tone="error">{error}</Notice>}{data?.events.map(e=><details key={str(e.id)}><summary>{str(e.operation)} · {str(e.actor)} · {str(e.created)}</summary><pre>{JSON.stringify(e.delta,null,2)}</pre></details>)}</section>}
function ResourceSettings({base,resource,reload}:{base:string;resource:Resource;reload:()=>Promise<void>}){
  const [name,setName]=useState(resource.name),[error,setError]=useState('')
  return <section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}<label>Name<input value={name} onChange={e=>setName(e.target.value)}/></label>{resource.permissions.includes('manage_structure')&&<Button onClick={()=>void api(base,'PATCH',{name}).then(reload).catch(e=>setError(msg(e)))}>Save</Button>}{resource.permissions.includes('delete_resource')&&<Button onClick={()=>{if(window.confirm('Move resource to recycle bin?'))void api(base,'DELETE',{confirm:resource.slug}).then(()=>location.assign('/'+resource.kind)).catch(e=>setError(msg(e)))}}>Delete resource</Button>}</section>
}
export function ResourcePage(){
  const {kind,ref}=useParams(),base='/'+kind+'/'+ref
  const q=useCallback(()=>api<Resource>(base),[base]);const {data,error,reload}=useLoad(q)
  const [columns,setColumns]=useState<Column[]>([]),[tab,setTab]=useState(''),[schemaError,setSchemaError]=useState('')
  const loadSchema=useCallback(async()=>{if(kind==='tables'&&data?.permissions.includes('read'))try{setColumns((await api<{columns:Column[]}>(base+'/schema')).columns)}catch(e){setSchemaError(msg(e))}},[base,kind,data])
  useEffect(()=>{void loadSchema()},[loadSchema])
  if(!data)return <section className="panel">{error?<Notice tone="error">{error}</Notice>:<p>Loading…</p>}</section>
  const tabs=[...(data.permissions.includes('read')?[kind==='tables'?'Data':'Files',...(kind==='tables'?['Schema']:[]),'History']:[]),...(data.permissions.includes('control_access')?['Access']:[]),'Settings'];const current=tabs.includes(tab)?tab:tabs[0]
  return <><PageHeader title={data.name} lead={data.slug}/>{schemaError&&<Notice tone="error">{schemaError}</Notice>}<div className="sr-line">{tabs.map(t=><button className={'btn '+(current===t?'btn-primary':'')} key={t} onClick={()=>setTab(t)}>{t}</button>)}</div>
    {current==='Data'&&<TableData base={base} resource={data} columns={columns}/>}
    {current==='Schema'&&<SchemaEditor base={base} resource={data} columns={columns} reload={loadSchema}/>}
    {current==='Files'&&<BucketFiles base={base} resource={data}/>}
    {current==='Access'&&<Access base={base} resource={data}/>}
    {current==='History'&&<History base={base}/>}
    {current==='Settings'&&<ResourceSettings base={base} resource={data} reload={reload}/>}</>
}
function BucketFiles({base,resource}:{base:string;resource:Resource}){
  const q=useCallback(()=>api<{files:Obj[]}>(base+'/files'),[base]);const {data,error,reload,setError}=useLoad(q)
  const [path,setPath]=useState(''),[file,setFile]=useState<File|null>(null)
  const upload=async()=>{if(!file)return;try{const form=new FormData();form.set('path',path||file.name);form.set('file',file);await api(base+'/files','POST',form);setFile(null);setPath('');await reload()}catch(e){setError(msg(e))}}
  const download=async(f:Obj)=>{try{const r=await fetch('/api/v1'+base+'/files/'+f.id+'/content',{headers:{Authorization:pb.authStore.token}});if(!r.ok)throw Error('Download failed');const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;a.download=str(f.path).split('/').pop()||'file';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(e){setError(msg(e))}}
  return <section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}{resource.permissions.includes('create')&&<div className="sr-line"><input type="file" aria-label="Upload file" onChange={e=>setFile(e.target.files?.[0]||null)}/><input placeholder="Optional folder/file path" value={path} onChange={e=>setPath(e.target.value)}/><Button disabled={!file} onClick={()=>void upload()}>Upload</Button><Button disabled={!path} onClick={()=>void api(base+'/folders','POST',{path}).then(reload).catch(e=>setError(msg(e)))}>New folder</Button></div>}{data?.files.map(f=><div className="sr-resource" key={str(f.id)}><strong>{str(f.path)}</strong><span>{f.folder?'Folder':str(f.byte_size)+' bytes'}</span>{!f.folder&&<Button onClick={()=>void download(f)}>Download</Button>}{resource.permissions.includes('delete')&&<Button onClick={()=>{if(window.confirm('Delete '+f.path+'?'))void api(base+'/files/'+f.id,'DELETE',{_revision:f._revision}).then(reload).catch(e=>setError(msg(e)))}}>Delete</Button>}</div>)}</section>
}
export function KeysPage(){
  const q=useCallback(()=>api<{keys:Key[]}>('/keys'),[]);const {data,error,reload,setError}=useLoad(q)
  const [name,setName]=useState(''),[token,setToken]=useState(''),[options,setOptions]=useState('{}')
  const create=async()=>{try{const k=await api<Key&{token:string}>('/keys','POST',{...JSON.parse(options),name});setToken(k.token);setName('');await reload()}catch(e){setError(msg(e))}}
  return <><PageHeader title="API keys" lead="Independent application credentials."/><section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}{token&&<div className="sr-stack"><Notice tone="info">Copy this secret now. It will not be shown again.</Notice><input readOnly value={token}/><Button onClick={()=>void navigator.clipboard.writeText(token)}>Copy</Button><Button onClick={()=>setToken('')}>Dismiss</Button></div>}<form className="sr-stack" onSubmit={e=>{e.preventDefault();void create()}}><input required placeholder="New key name" value={name} onChange={e=>setName(e.target.value)}/><label>Optional expiry, global permissions, provisioning and administrator options (JSON)<textarea value={options} onChange={e=>setOptions(e.target.value)}/></label><button className="btn btn-primary">Create key</button></form>{data?.keys.map(k=><div className="sr-resource" key={k.id}><strong>{k.name}</strong><span>{k.id} · {k.enabled?'Enabled':'Disabled'}{k.administrator?' · Administrator':''}</span><Button onClick={()=>void api(baseKey(k),'PATCH',{enabled:!k.enabled}).then(reload).catch(e=>setError(msg(e)))}>{k.enabled?'Disable':'Enable'}</Button><Button onClick={()=>{if(window.confirm('Invalidate the existing key?'))void api<Key&{token:string}>(baseKey(k)+'/rotate','POST',{}).then(r=>{setToken(r.token);void reload()}).catch(e=>setError(msg(e)))}}>Rotate</Button><Button onClick={()=>{if(window.confirm('Revoke this credential?'))void api(baseKey(k),'DELETE').then(reload).catch(e=>setError(msg(e)))}}>Revoke</Button></div>)}</section></>
}
function baseKey(k:Key){return '/keys/'+k.id}
export function TrashPage(){const q=useCallback(()=>api<{resources:Resource[]}>('/recycle-bin'),[]);const {data,error,reload,setError}=useLoad(q);return <><PageHeader title="Recycle bin"/><section className="panel sr-stack">{error&&<Notice tone="error">{error}</Notice>}{data?.resources.map(r=><div key={r.id} className="sr-resource"><strong>{r.name}</strong><Button onClick={()=>{if(window.confirm('Restore resource and its previous grants?'))void api('/recycle-bin/'+r.id+'/restore','POST',{confirm:r.slug}).then(reload).catch(e=>setError(msg(e)))}}>Restore</Button></div>)}</section></>}
export function DocsPage(){return <><PageHeader title="API documentation"/><section className="panel sr-stack"><p><a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI specification</a></p><p><a href="/SKILL.md" download>Download agent SKILL.md</a></p><p>Use a scoped API key as a Bearer token. Discover resources, read schemas and use atomic upsert for external identifiers.</p></section></>}
