import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useNavigate, useSearchParams } from 'react-router'
import { useSession } from '../../core/lib/session'
import { json as api, download, message as msg } from './api'
import { EventList } from './History'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { PublicationPanel, Portability, ImportWizard, ApiConsole } from './StasharooExtras'
import { DataGrid, type Column, type GridRow } from './StasharooGrid'
import { BucketBrowser } from './StasharooBucket'
import { SchemaForm, PermissionPicker } from './StasharooForms'
import { KeyManager } from './StasharooKeys'
import { AutoId } from './AutoId'
import { slugify, useAutoId } from './slug'
import { ask, Tabs, TabPanel, TableIcon, BucketIcon } from './ui'
type Obj = Record<string, unknown>
type Resource = {
  id: string
  kind: string
  slug: string
  name: string
  owner: string
  description: string
  permissions: string[]
  schema_revision: number
  trashed_at?: string
  public_read?: boolean
  public_list?: boolean
  public_cache_seconds?: number
  file_config?: Obj
}
type Row = GridRow
type Actor = { admin: boolean; provision: string[] }
function useLoad<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState('')
  const reload = useCallback(async () => {
    try {
      setError('')
      setData(await fn())
    } catch (e) {
      setError(msg(e))
    }
  }, [fn])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, error, reload, setError }
}
function Button({
  children,
  onClick,
  disabled = false,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button type="button" className="btn" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}
function ListPage({ kind }: { kind: 'tables' | 'buckets' }) {
  const query = useCallback(() => api<{ resources: Resource[] }>('/' + kind), [kind])
  const { data, error, reload, setError } = useLoad(query)
  const navigate = useNavigate()
  const [actor, setActor] = useState<Actor | null>(null),
    [name, setName] = useState(''),
    [search, setSearch] = useState(''),
    [sort, setSort] = useState('name')
  const [creating, setCreating] = useState(false),
    [busy, setBusy] = useState(false),
    [importOpen, setImportOpen] = useState(false)
  useEffect(() => {
    void api<Actor>('/me')
      .then(setActor)
      .catch((e) => setError(msg(e)))
  }, [setError])
  const id = useAutoId(name, (n) =>
    slugify(n, kind === 'tables' ? 'table' : 'bucket', (x) => !!data?.resources.some((r) => r.slug === x)),
  )
  const taken = !!data?.resources.some((r) => r.slug === id.value),
    valid = /^[a-z][a-z0-9-]{1,63}$/.test(id.value)
  const canCreate = !!actor && (actor.admin || actor.provision.includes(kind + '.create'))
  const noun = kind === 'tables' ? 'table' : 'bucket'
  const create = async () => {
    if (busy) return
    setBusy(true)
    try {
      const r = await api<Resource>('/' + kind, 'POST', { name: name.trim(), slug: id.value, columns: [] })
      setName('')
      id.reset()
      setCreating(false)
      navigate('/resources/' + kind + '/' + r.slug + '?tab=Settings')
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <PageHeader title={kind === 'tables' ? 'Tables' : 'Files'} lead="Your owned and shared resources." />
      {error && <Notice tone="error">{error}</Notice>}
      {creating && canCreate && (
        <section className="panel sr-stack">
          <h3>New {noun}</h3>
          <form
            className="sr-stack"
            onSubmit={(e) => {
              e.preventDefault()
              void create()
            }}
          >
            <div className="sr-line">
              <input
                className="sr-grow sr-primary"
                style={{ fontSize: '1.0625rem', fontWeight: 600, minHeight: '3rem' }}
                aria-label="Name"
                placeholder={kind === 'tables' ? 'Table name, e.g. Cost centres' : 'File name, e.g. Contracts'}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="btn btn-primary" disabled={busy || !name.trim() || !valid || taken}>
                Create {noun}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCreating(false)
                  setName('')
                  id.reset()
                }}
              >
                Cancel
              </button>
            </div>
            <AutoId
              label="URL name"
              hint="Used in links and the API. Permanent once created."
              value={id.value}
              custom={id.custom}
              onChange={id.set}
              onReset={id.reset}
              pattern="[a-z][a-z0-9\-]{1,63}"
              invalid={
                id.value && taken
                  ? 'Already in use. Edit it to continue.'
                  : id.value && !valid
                    ? 'Use lowercase letters, numbers and hyphens, starting with a letter.'
                    : ''
              }
            />
          </form>
        </section>
      )}
      {importOpen && canCreate && (
        <section className="panel sr-stack">
          <div className="sr-toolbar">
            <h3 style={{ margin: 0 }}>Import a new {noun} from a file</h3>
            <button type="button" className="btn" onClick={() => setImportOpen(false)}>
              Close
            </button>
          </div>
          <ImportWizard
            kind={kind}
            reload={reload}
            onDone={(r) => navigate('/resources/' + kind + '/' + r.slug + '?tab=Settings')}
          />
        </section>
      )}
      <div className="sr-toolbar" style={{ marginBottom: 12 }}>
        <div className="sr-toolbar-group" style={{ flex: '1 1 20rem' }}>
          <input
            type="search"
            className="sr-grow"
            aria-label="Search"
            placeholder={'Search ' + (kind === 'tables' ? 'tables' : 'files')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select aria-label="Sort resources" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Sort: Name</option>
            <option value="slug">Sort: URL name</option>
          </select>
        </div>
        {canCreate && (
          <div className="sr-toolbar-group is-end">
            <button
              type="button"
              className="btn"
              aria-expanded={importOpen}
              onClick={() => {
                setImportOpen((v) => !v)
                setCreating(false)
              }}
            >
              Import
            </button>
            <button
              type="button"
              className="btn btn-primary"
              aria-expanded={creating}
              onClick={() => {
                setCreating((v) => !v)
                setImportOpen(false)
              }}
            >
              New {noun}
            </button>
          </div>
        )}
      </div>
      {!data ? (
        <p className="muted">Loading…</p>
      ) : (
        (() => {
          const list = data.resources
            .filter((r) => (r.name + ' ' + r.slug).toLowerCase().includes(search.toLowerCase()))
            .sort((a, b) => (sort === 'slug' ? a.slug : a.name).localeCompare(sort === 'slug' ? b.slug : b.name))
          return list.length ? (
            <div className="sr-list">
              {list.map((r) => (
                <Link className="sr-resource" key={r.id} to={'/resources/' + kind + '/' + r.slug}>
                  <span className="sr-resource-icon">{kind === 'tables' ? <TableIcon /> : <BucketIcon />}</span>
                  <span className="sr-resource-name">
                    <strong>{r.name}</strong>
                    <span>{r.slug}</span>
                  </span>
                  <span className="sr-resource-meta">
                    {r.permissions.map((p) => (
                      <span className="sr-pill" key={p}>
                        {p.replaceAll('_', ' ')}
                      </span>
                    ))}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="sr-empty">
              {data.resources.length
                ? 'Nothing matches this search.'
                : 'No ' + (kind === 'tables' ? 'tables' : 'files') + ' yet.'}
            </p>
          )
        })()
      )}
    </>
  )
}
export const TablesPage = () => <ListPage kind="tables" />
export const BucketsPage = () => <ListPage kind="buckets" />
function TableData({
  base,
  resource,
  columns,
  reloadSchema,
}: {
  base: string
  resource: Resource
  columns: Column[]
  reloadSchema: () => Promise<void>
}) {
  const [row, setRow] = useState<Row | null>(null),
    [version, setVersion] = useState(0)
  return (
    <>
      <DataGrid
        key={version}
        base={base}
        columns={columns}
        reloadSchema={reloadSchema}
        permissions={resource.permissions}
        history={setRow}
        attachment={(r, c, reload, onError) => (
          <AttachmentCell base={base} row={r} column={c} resource={resource} reload={reload} onError={onError} />
        )}
      />
      {columns.some((c) => c.type === 'integer' || c.type === 'decimal') && (
        <p className="sr-hint">Number columns have no empty state: a blank number is saved as 0.</p>
      )}
      {row && (
        <section className="panel sr-stack">
          <div className="sr-toolbar">
            <h3 style={{ margin: 0 }}>
              Row history · <span className="sr-slug">{row.id}</span>
            </h3>
            <Button onClick={() => setRow(null)}>Close</Button>
          </div>
          <EventList
            key={row.id}
            path={base + '/rows/' + row.id + '/history'}
            base={base}
            undo
            onUndone={() => setVersion((v) => v + 1)}
          />
        </section>
      )}
    </>
  )
}
function Access({ base, resource }: { base: string; resource: Resource }) {
  const q = useCallback(
    () =>
      api<{
        owner: { id: string; name: string }
        grants: { kind: string; id: string; name: string; permissions: string[] }[]
      }>(base + '/access'),
    [base],
  )
  const { data, error, reload, setError } = useLoad(q)
  const [kind, setKind] = useState('user'),
    [id, setId] = useState(''),
    [grants, setGrants] = useState<string[]>(['read']),
    [lookup, setLookup] = useState(''),
    [people, setPeople] = useState<{ id: string; email: string; name: string }[]>([]),
    [keys, setKeys] = useState<{ id: string; name: string; enabled: boolean }[]>([])
  useEffect(() => {
    void api<{ keys: typeof keys }>('/keys')
      .then((r) => setKeys(r.keys))
      .catch(() => {})
  }, [])
  const submit = async () => {
    try {
      await api(base + '/access/' + kind + '/' + encodeURIComponent(id), 'PUT', { permissions: grants })
      await reload()
    } catch (e) {
      setError(msg(e))
    }
  }
  const search = async () => {
    try {
      setPeople((await api<{ users: typeof people }>('/users?q=' + encodeURIComponent(lookup))).users)
    } catch (e) {
      setError(msg(e))
    }
  }
  return (
    <section className="panel sr-stack">
      <h3>Access</h3>
      {error && <Notice tone="error">{error}</Notice>}
      <p>Owner: {data?.owner.name || resource.owner}</p>
      {!!data?.grants.length && (
        <div className="sr-list">
          {data.grants.map((g) => (
            <div key={g.kind + g.id} className="sr-resource is-plain">
              <span className="sr-resource-name">
                <strong>
                  {g.kind === 'key' ? 'API key' : 'User'} {g.name || g.id}
                </strong>
                <span className="sr-resource-meta" style={{ justifyContent: 'flex-start', marginTop: 4 }}>
                  {g.permissions.map((p) => (
                    <span className="sr-pill" key={p}>
                      {p.replaceAll('_', ' ')}
                    </span>
                  ))}
                </span>
              </span>
              <span className="sr-row-actions">
                <button
                  className="sr-act"
                  onClick={() => {
                    setKind(g.kind)
                    setId(g.id)
                    setGrants(g.permissions)
                  }}
                >
                  Edit
                </button>
                <button
                  className="sr-act is-danger"
                  onClick={() =>
                    void (async () => {
                      if (
                        await ask({
                          title: 'Revoke access?',
                          body:
                            (g.name || g.kind + ' ' + g.id) +
                            ' will immediately lose all access to ' +
                            resource.name +
                            '.',
                          confirm: 'Revoke',
                          danger: true,
                        })
                      )
                        void api(base + '/access/' + g.kind + '/' + g.id, 'DELETE')
                          .then(reload)
                          .catch((e) => setError(msg(e)))
                    })()
                  }
                >
                  Revoke
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="sr-form">
        <h3>Grant access</h3>
        <label>
          Principal type
          <select
            aria-label="Principal type"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value)
              setId('')
            }}
          >
            <option value="user">User</option>
            <option value="key">API key</option>
          </select>
        </label>
        {kind === 'key' ? (
          <label>
            Managed API key
            <select
              aria-label="Managed API key"
              value={keys.some((k) => k.id === id) ? id : ''}
              onChange={(e) => setId(e.target.value)}
            >
              <option value="">Choose managed key or enter ID</option>
              {keys.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                  {k.enabled ? '' : ' (disabled)'}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="sr-stack">
            <div className="sr-line">
              <label
                className="sr-grow"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: '.8125rem',
                  fontWeight: 650,
                  color: 'var(--ink-2)',
                }}
              >
                Find user
                <input value={lookup} placeholder="Name or email" onChange={(e) => setLookup(e.target.value)} />
              </label>
              <button type="button" className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => void search()}>
                Find
              </button>
            </div>
            {!!people.length && (
              <div className="sr-line">
                {people.map((p) => (
                  <button
                    type="button"
                    className={'btn' + (id === p.id ? ' btn-primary' : '')}
                    key={p.id}
                    onClick={() => {
                      setKind('user')
                      setId(p.id)
                    }}
                  >
                    {p.name || p.email}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <label className="sr-wide">
          Principal ID
          <input
            aria-label="Principal ID"
            placeholder="Filled in when you pick a user or key"
            value={id}
            onChange={(e) => setId(e.target.value)}
          />
        </label>
        <div className="sr-wide">
          <PermissionPicker value={grants} onChange={setGrants} allowed={resource.permissions} />
        </div>
        <div className="sr-actions">
          <button type="button" className="btn btn-primary" disabled={!id} onClick={() => void submit()}>
            Save grant
          </button>
        </div>
      </div>
    </section>
  )
}
function ResourceSettings({
  base,
  resource,
  reload,
}: {
  base: string
  resource: Resource
  reload: () => Promise<void>
}) {
  const { profile } = useSession(),
    navigate = useNavigate(),
    cfg = resource.file_config || {}
  const [name, setName] = useState(resource.name),
    [description, setDescription] = useState(resource.description || ''),
    [maxSize, setMaxSize] = useState(String(cfg.max_size ?? '')),
    [mime, setMime] = useState(Array.isArray(cfg.mime_types) ? cfg.mime_types.join('\n') : ''),
    [extensions, setExtensions] = useState(Array.isArray(cfg.extensions) ? cfg.extensions.join('\n') : ''),
    [owner, setOwner] = useState(''),
    [lookup, setLookup] = useState(''),
    [users, setUsers] = useState<{ id: string; name: string; email: string }[]>([]),
    [error, setError] = useState(''),
    [success, setSuccess] = useState(''),
    [busy, setBusy] = useState(false)
  const canManage = resource.permissions.includes('manage_structure'),
    canTransfer = profile.role === 'admin' || profile.id === resource.owner
  const [ownerName, setOwnerName] = useState('')
  useEffect(() => {
    if (canTransfer)
      void api<{ owner: { name: string } }>(base + '/access')
        .then((r) => setOwnerName(r.owner.name))
        .catch(() => {})
  }, [base, canTransfer, resource.owner])
  const lines = (s: string) =>
    s
      .split(/\r?\n/)
      .map((v) => v.trim())
      .filter(Boolean)
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      await fn()
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel sr-stack">
      <h3>Resource settings</h3>
      {error && <Notice tone="error">{error}</Notice>}
      {success && <Notice tone="ok">{success}</Notice>}
      <form
        className="sr-form sr-settings"
        onSubmit={(e) => {
          e.preventDefault()
          void run(async () => {
            await api(base, 'PATCH', {
              name,
              description,
              ...(resource.kind === 'buckets'
                ? {
                    file_config: {
                      ...(maxSize ? { max_size: Number(maxSize) } : {}),
                      mime_types: lines(mime),
                      extensions: lines(extensions),
                    },
                  }
                : {}),
            })
            await reload()
            setSuccess('Settings saved.')
          })
        }}
      >
        <label className="sr-primary sr-wide">
          Display name
          <input required readOnly={!canManage} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <AutoId
          label="URL name"
          hint="Permanent. Used in links and the API."
          value={resource.slug}
          custom={false}
          readOnly
          onChange={() => {}}
          onReset={() => {}}
        />
        <label>
          Description
          <textarea readOnly={!canManage} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {resource.kind === 'buckets' && (
          <>
            <label>
              Maximum file size (bytes, blank uses server limit)
              <input
                type="number"
                min={1}
                max={1073741824}
                readOnly={!canManage}
                value={maxSize}
                onChange={(e) => setMaxSize(e.target.value)}
              />
            </label>
            <label>
              Allowed MIME types (blank allows all)
              <textarea readOnly={!canManage} value={mime} onChange={(e) => setMime(e.target.value)} />
            </label>
            <label>
              Allowed extensions (one per line)
              <textarea readOnly={!canManage} value={extensions} onChange={(e) => setExtensions(e.target.value)} />
            </label>
          </>
        )}
        {canManage && (
          <div className="sr-actions">
            <button className="btn btn-primary" disabled={busy}>
              Save settings
            </button>
          </div>
        )}
      </form>
      {canTransfer && (
        <details className="sr-danger-zone">
          <summary>Transfer ownership</summary>
          <p>Current owner: {ownerName || resource.owner}</p>
          <div className="sr-line">
            <input
              value={lookup}
              aria-label="Find new owner"
              placeholder="Find by email or name"
              onChange={(e) => setLookup(e.target.value)}
            />
            <button
              className="btn"
              disabled={lookup.length < 3 || busy}
              onClick={() =>
                void run(async () => {
                  setUsers((await api<{ users: typeof users }>('/users?q=' + encodeURIComponent(lookup))).users)
                })
              }
            >
              Find
            </button>
          </div>
          <select aria-label="New owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Select active user</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name || u.email}
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={!owner || busy}
            onClick={() =>
              void (async () => {
                if (
                  await ask({
                    title: 'Transfer ownership of ' + resource.name + '?',
                    body: 'You may lose access to it.',
                    confirm: 'Transfer',
                    danger: true,
                  })
                )
                  void run(async () => {
                    await api(base + '/owner', 'PUT', { owner, confirm: resource.slug })
                    navigate('/' + resource.kind)
                  })
              })()
            }
          >
            Transfer owner
          </button>
        </details>
      )}
      {resource.permissions.includes('delete_resource') && (
        <div className="sr-danger-zone">
          <h4>Delete resource</h4>
          <p>
            Moves the entire resource to the recycle bin and disables existing links and integrations until restoration.
          </p>
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={() =>
              void (async () => {
                if (
                  await ask({
                    title: 'Move ' + resource.name + ' to the recycle bin?',
                    body: 'Links and integrations stop working until it is restored.',
                    confirm: 'Move to recycle bin',
                    danger: true,
                  })
                )
                  void run(async () => {
                    await api(base, 'DELETE', { confirm: resource.slug })
                    navigate('/' + resource.kind)
                  })
              })()
            }
          >
            Move to recycle bin
          </button>
        </div>
      )}
    </section>
  )
}
export function ResourcePage() {
  const { kind, ref } = useParams()
  return <ResourceDetail key={kind + '/' + ref} />
}
function ResourceDetail() {
  const { kind, ref } = useParams(),
    base = '/' + kind + '/' + ref
  const q = useCallback(() => api<Resource>(base), [base])
  const { data, error, reload } = useLoad(q)
  const [params] = useSearchParams()
  const [columns, setColumns] = useState<Column[]>([]),
    [tab, setTab] = useState(() => params.get('tab') || ''),
    [schemaError, setSchemaError] = useState('')
  const loadSchema = useCallback(async () => {
    if (kind === 'tables' && data?.permissions.includes('read'))
      try {
        setColumns((await api<{ columns: Column[] }>(base + '/schema')).columns)
      } catch (e) {
        setSchemaError(msg(e))
      }
  }, [base, kind, data])
  useEffect(() => {
    void loadSchema()
  }, [loadSchema])
  if (error)
    return (
      <section className="panel">
        <Notice tone="error">{error}</Notice>
      </section>
    )
  if (!data)
    return <section className="panel">{error ? <Notice tone="error">{error}</Notice> : <p>Loading…</p>}</section>
  const tabs = [
    ...(data.permissions.includes('read')
      ? [kind === 'tables' ? 'Data' : 'Files', ...(kind === 'tables' ? ['Schema'] : []), 'History']
      : []),
    ...(data.permissions.includes('control_access') ? ['Access'] : []),
    'Settings',
  ]
  const current = tabs.includes(tab) ? tab : tabs[0]
  return (
    <>
      <PageHeader
        title={data.name}
        lead={data.slug}
        back={{ to: '/' + data.kind, label: data.kind === 'tables' ? 'Tables' : 'Files' }}
      />
      {schemaError && <Notice tone="error">{schemaError}</Notice>}
      <Tabs tabs={tabs} current={current} onChange={setTab} label={data.name + ' sections'} />
      <TabPanel id={'sr-tab-' + current}>
        {current === 'Data' && <TableData base={base} resource={data} columns={columns} reloadSchema={loadSchema} />}
        {current === 'Schema' && (
          <SchemaForm base={base} permissions={data.permissions} columns={columns} reload={loadSchema} />
        )}
        {current === 'Files' && <BucketBrowser base={base} permissions={data.permissions} />}
        {current === 'Access' && (
          <>
            <Access base={base} resource={data} />
            {data.permissions.includes('read') && <PublicationPanel base={base} resource={data} />}
          </>
        )}
        {current === 'History' && (
          <section className="panel sr-stack">
            <h3>Activity</h3>
            <EventList path={base + '/history'} base={base} undo={kind === 'tables'} />
          </section>
        )}
        {current === 'Settings' && (
          <>
            <ResourceSettings base={base} resource={data} reload={reload} />
            <Portability base={base} resource={data} reload={reload} />
          </>
        )}
      </TabPanel>
    </>
  )
}
export function KeysPage() {
  return <KeyManager />
}
export function TrashPage() {
  const q = useCallback(() => api<{ resources: Resource[] }>('/recycle-bin'), [])
  const { data, error, reload, setError } = useLoad(q)
  return (
    <>
      <PageHeader title="Recycle bin" />
      <section className="panel sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        {data && !data.resources.length && <p className="sr-empty">The recycle bin is empty.</p>}
        {!!data?.resources.length && (
          <div className="sr-list">
            {data.resources.map((r) => (
              <div key={r.id} className="sr-resource" style={{ gridTemplateColumns: '2.25rem minmax(0,1fr) auto' }}>
                <span className="sr-resource-icon">{r.kind === 'tables' ? <TableIcon /> : <BucketIcon />}</span>
                <span className="sr-resource-name">
                  <strong>{r.name}</strong>
                  <span>{r.slug}</span>
                </span>
                <span className="sr-row-actions">
                  <button
                    className="sr-act"
                    onClick={() =>
                      void (async () => {
                        if (
                          await ask({
                            title: 'Restore ' + r.name + '?',
                            body: 'Its previous grants come back with it.',
                            confirm: 'Restore',
                          })
                        )
                          void api('/recycle-bin/' + r.id + '/restore', 'POST', { confirm: r.slug })
                            .then(reload)
                            .catch((e) => setError(msg(e)))
                      })()
                    }
                  >
                    Restore
                  </button>
                  <button
                    className="sr-act is-danger"
                    onClick={() =>
                      void (async () => {
                        if (
                          await ask({
                            title: 'Permanently purge ' + r.name + '?',
                            body: 'The resource and all its files are deleted and cannot be recovered.',
                            confirm: 'Purge permanently',
                            danger: true,
                          })
                        )
                          void api('/recycle-bin/' + r.id, 'DELETE', { confirm: r.slug })
                            .then(reload)
                            .catch((e) => setError(msg(e)))
                      })()
                    }
                  >
                    Purge
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  )
}
export function DocsPage() {
  return (
    <>
      <PageHeader title="API documentation" />
      <section className="panel sr-stack">
        <p>
          <a href="/openapi.json" target="_blank" rel="noreferrer">
            OpenAPI specification
          </a>{' '}
          ·{' '}
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            versioned copy
          </a>
        </p>
        <p>
          <a href="/SKILL.md" download>
            Download agent SKILL.md
          </a>{' '}
          ·{' '}
          <a href="/llms.txt" target="_blank" rel="noreferrer">
            llms.txt
          </a>{' '}
          ·{' '}
          <a href="/api/index.json" target="_blank" rel="noreferrer">
            machine index
          </a>
        </p>
        <p>
          <a href="/docs" target="_blank" rel="noreferrer">
            Public documentation hub
          </a>{' '}
          — no sign-in required, plain HTML, links to every doc below.
        </p>
        <p>
          Send scoped API keys in the X-Stasharoo-Key header. Discover resources, read schemas and use atomic upsert for
          external identifiers.
        </p>
      </section>
      <ApiConsole />
    </>
  )
}

function AttachmentCell({
  base,
  row,
  column,
  resource,
  reload,
  onError,
}: {
  base: string
  row: Row
  column: Column
  resource: Resource
  reload: () => Promise<void>
  onError: (s: string) => void
}) {
  const v = row[column.key],
    names = (Array.isArray(v) ? v : v ? [v] : []).map(String),
    path = base + '/rows/' + row.id + '/attachments/' + column.key
  return (
    <div className="sr-stack">
      {names.map((n) => (
        <div className="sr-line" key={n}>
          <button
            className="btn"
            onClick={() => void download(path + '/' + encodeURIComponent(n), n).catch((e) => onError(msg(e)))}
          >
            {n}
          </button>
          {resource.permissions.includes('update') && (
            <Button
              onClick={() =>
                void (async () => {
                  if (
                    await ask({
                      title: 'Remove ' + n + '?',
                      body: 'The attachment file is deleted and cannot be recovered from history.',
                      confirm: 'Remove',
                      danger: true,
                    })
                  )
                    void api(path + '/' + encodeURIComponent(n), 'DELETE', { _revision: row._revision })
                      .then(reload)
                      .catch((e) => onError(msg(e)))
                })()
              }
            >
              Remove
            </Button>
          )}
          {resource.permissions.includes('control_access') && (
            <>
              <Button
                onClick={() =>
                  void api<{ url: string }>(base + '/share-links', 'POST', {
                    record_id: row.id,
                    field: column.key,
                    file_id: n,
                  })
                    .then((r) => window.prompt('Copy share link', location.origin + r.url))
                    .catch((e) => onError(msg(e)))
                }
              >
                Share
              </Button>
              <Button
                onClick={() =>
                  void api(base + '/share-links', 'DELETE', { record_id: row.id, field: column.key, file_id: n })
                    .then(reload)
                    .catch((e) => onError(msg(e)))
                }
              >
                Revoke
              </Button>
            </>
          )}
        </div>
      ))}
      {resource.permissions.includes('update') && (
        <input
          type="file"
          multiple
          onChange={(e) => {
            const f = e.target.files
            if (!f?.length) return
            const form = new FormData()
            for (const item of Array.from(f)) form.append('file', item)
            form.set('operation', 'append')
            form.set('_revision', String(row._revision))
            void api(path, 'POST', form)
              .then(reload)
              .catch((e) => onError(msg(e)))
          }}
        />
      )}
    </div>
  )
}
