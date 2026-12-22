import { useEffect, useState } from 'react'
import { json, download, request, saveBlob, message as err } from './api'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { AutoId } from './AutoId'
import { slugify, useAutoId } from './slug'
import { ask } from './ui'
type Obj = Record<string, unknown>
type Resource = {
  id: string
  kind: string
  slug: string
  name: string
  permissions: string[]
  public_read?: boolean
  public_list?: boolean
  public_cache_seconds?: number
  file_config?: Obj
  owner?: string
}
export function PublicationPanel({ base, resource }: { base: string; resource: Resource }) {
  const [pub, setPub] = useState(!!resource.public_read),
    [listing, setListing] = useState(!!resource.public_list),
    [cache, setCache] = useState(resource.public_cache_seconds || 0),
    [expiry, setExpiry] = useState(''),
    [link, setLink] = useState(''),
    [error, setError] = useState('')
  const call = async () => {
    try {
      setError('')
      if (
        !(await ask(
          pub
            ? {
                title: 'Make this ' + (resource.kind === 'tables' ? 'table' : 'bucket') + ' public?',
                body: 'Anyone, signed in or not, can read it. Downloaded copies cannot be recalled.',
                confirm: 'Make public',
                danger: true,
              }
            : { title: 'Disable public access?', confirm: 'Disable' },
        ))
      )
        return
      await json(base + '/publication', 'PUT', {
        public_read: pub,
        public_list: pub && listing,
        public_cache_seconds: cache,
        confirm: resource.slug,
      })
    } catch (e) {
      setError(err(e))
    }
  }
  const share = async (revoke = false) => {
    try {
      setError('')
      const r = await json<{ url?: string }>(base + '/share-links', revoke ? 'DELETE' : 'POST', {
        expires: expiry ? new Date(expiry).toISOString() : '',
      })
      setLink(r.url ? location.origin + r.url : '')
    } catch (e) {
      setError(err(e))
    }
  }
  return (
    <section className="panel sr-stack">
      <h3>Public access</h3>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="sr-form">
        <label className="sr-check sr-wide">
          <input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} /> Anyone can read and
          download, without signing in
        </label>
        {resource.kind === 'buckets' && (
          <label className="sr-check sr-wide">
            <input type="checkbox" disabled={!pub} checked={listing} onChange={(e) => setListing(e.target.checked)} />{' '}
            Also allow the public to list files
          </label>
        )}
        <label>
          Public cache (seconds)
          <input type="number" min={0} max={86400} value={cache} onChange={(e) => setCache(Number(e.target.value))} />
        </label>
        <div className="sr-actions">
          <button className="btn btn-primary" onClick={() => void call()}>
            Save public access
          </button>
        </div>
      </div>
      {resource.kind === 'buckets' && (
        <div className="sr-form">
          <h3>Whole-bucket link</h3>
          <label>
            Expires (optional)
            <input type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </label>
          <p className="muted">A link anyone can use to read this bucket. Generating a new one replaces the old.</p>
          {link && (
            <>
              <Notice tone="info">Copy this link now; anyone holding it may read the contents.</Notice>
              <label className="sr-wide">
                Link
                <input readOnly value={link} />
              </label>
            </>
          )}
          <div className="sr-actions">
            <button className="btn btn-danger" onClick={() => void share(true)}>
              Revoke link
            </button>
            {link && (
              <button className="btn" onClick={() => void navigator.clipboard.writeText(link)}>
                Copy link
              </button>
            )}
            <button className="btn btn-primary" onClick={() => void share()}>
              Generate or rotate
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
type ImportColumn = { source: string; key: string; label: string; type: string; included: boolean }
type ImportInspection = {
  headers: string[]
  columns: Omit<ImportColumn, 'included'>[]
  sample: Obj[]
  row_count: number
  sheets: string[]
  sheet: string
  warnings: string[]
}
const importTypes = [
  'text',
  'long_text',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'email',
  'url',
  'single_select',
  'multiple_select',
  'json',
]
const kindOf = (name?: string) => (/bucket/i.test(name || '') ? 'buckets' : 'tables')
export function ImportWizard({
  base,
  kind,
  reload,
  onDone,
}: {
  base?: string
  kind: string
  reload: () => Promise<void>
  onDone?: (resource: { id: string; slug: string; kind: string }) => void
}) {
  const [file, setFile] = useState<File | null>(null),
    [format, setFormat] = useState(kind === 'buckets' ? 'zip' : 'csv'),
    [name, setName] = useState(''),
    [mode, setMode] = useState('append'),
    [match, setMatch] = useState(''),
    [sheet, setSheet] = useState(''),
    [inspection, setInspection] = useState<ImportInspection | null>(null),
    [mapping, setMapping] = useState<ImportColumn[]>([]),
    [schema, setSchema] = useState<{ key: string; label: string; type: string; unique: boolean; generated?: string }[]>(
      [],
    ),
    [preview, setPreview] = useState<Obj | null>(null),
    [warnings, setWarnings] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('')
  const existing = !!base
  const title = name || (file ? file.name.replace(/\.[^.]+$/, '') : ''),
    id = useAutoId(title, (n) => slugify(n, kind === 'tables' ? 'table' : 'bucket')),
    slug = id.value
  useEffect(() => {
    if (base && kind === 'tables')
      void json<{ columns: typeof schema }>(base + '/schema')
        .then((r) => setSchema(r.columns))
        .catch((e) => setError(err(e)))
  }, [base, kind])
  function reset() {
    setInspection(null)
    setMapping([])
    setPreview(null)
    setSuccess('')
    setWarnings([])
  }
  async function payload() {
    if (!file) throw Error('Choose an import file')
    const columns = mapping.filter((c) => c.included).map((c) => ({ key: c.key, label: c.label, type: c.type }))
    const map = Object.fromEntries(mapping.map((c) => [c.source, c.included ? c.key : null]))
    const common = {
      format,
      mode,
      match_by: match,
      sheet,
      slug,
      name: title,
      mapping: map,
      columns,
      confirmation: preview?.confirmation,
    }
    if (format === 'xlsx' || format === 'zip') {
      const f = new FormData()
      f.set('file', file)
      for (const [k, v] of Object.entries(common)) {
        if (v !== undefined) f.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
      }
      return f
    }
    if (format === 'csv') return { ...common, csv: await file.text() }
    const raw = JSON.parse(await file.text()),
      rows = Array.isArray(raw) ? raw : raw.rows
    if (!Array.isArray(rows)) throw Error('JSON must contain a row array')
    return { ...common, rows }
  }
  async function run(action: 'inspect' | 'preview' | 'commit') {
    if (busy) return
    setBusy(true)
    setError('')
    setSuccess('')
    setWarnings([])
    try {
      if (format === 'zip') {
        if (action !== 'commit') return
        if (
          !(await ask({
            title: 'Import this package?',
            body: 'A new private resource is created from it.',
            confirm: 'Import',
          }))
        )
          return
        const created = await json<{ id: string; slug: string; kind?: string }>(
          '/packages/import',
          'POST',
          await payload(),
        )
        setSuccess('Private resource imported.')
        await reload()
        if (created?.slug && onDone) {
          onDone({ ...created, kind: created.kind || kindOf(file?.name) })
          return
        }
        return
      }
      if (action === 'inspect') {
        const r = await json<ImportInspection>(
          existing ? base + '/imports/inspect' : '/imports/inspect',
          'POST',
          await payload(),
        )
        setInspection(r)
        setPreview(null)
        const suggested = r.columns.map((c) => {
          const target = schema.find(
            (t) => !t.generated && t.type !== 'file' && (t.key === c.source || t.key === c.key || t.label === c.source),
          )
          return existing ? { ...c, key: target?.key || '', included: !!target } : { ...c, included: true }
        })
        setMapping(suggested)
        if (r.sheet) setSheet(r.sheet)
        return
      }
      if (!inspection || !mapping.some((c) => c.included))
        throw Error('Inspect the source and map at least one column first')
      const included = mapping.filter((c) => c.included)
      if (included.some((c) => !c.key) || new Set(included.map((c) => c.key)).size !== included.length)
        throw Error('Mapped column identifiers must be unique and non-empty')
      if (action === 'preview') {
        setPreview(await json(base + '/imports/preview', 'POST', await payload()))
        return
      }
      if (existing && !preview?.confirmation) throw Error('Validate the import first')
      if (
        existing &&
        mode === 'replace' &&
        !(await ask({
          title: 'Replace all current rows?',
          body: 'Deleted attachments cannot be recovered from row history.',
          confirm: 'Replace all rows',
          danger: true,
        }))
      )
        return
      if (
        !existing &&
        !(await ask({
          title: 'Create a new table?',
          body: 'It uses the column mappings you reviewed.',
          confirm: 'Create table',
        }))
      )
        return
      const result = await json(existing ? base + '/imports' : '/tables/import', 'POST', await payload())
      setPreview(null)
      setSuccess(existing ? 'Import committed.' : 'Private table created.')
      setWarnings((result as { warnings?: string[] }).warnings || [])
      setFile(null)
      setInspection(null)
      setMapping([])
      await reload()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const change = (i: number, patch: Partial<ImportColumn>) => {
    setMapping((old) => old.map((c, j) => (i === j ? { ...c, ...patch } : c)))
    setPreview(null)
  }
  return (
    <div className="sr-stack" aria-busy={busy}>
      {error && <Notice tone="error">{error}</Notice>}
      {success && <Notice tone="ok">{success}</Notice>}
      {warnings.map((w) => (
        <Notice tone="info" key={w}>
          {w}
        </Notice>
      ))}
      <p className="muted">Up to 5,000 rows per import. Blank numbers are stored as 0 and dates use YYYY-MM-DD.</p>
      <div className="sr-form">
        <label>
          Format
          <select
            value={format}
            onChange={(e) => {
              setFormat(e.target.value)
              setFile(null)
              reset()
            }}
          >
            {(kind === 'buckets' ? ['zip'] : existing ? ['csv', 'json', 'xlsx'] : ['csv', 'json', 'xlsx', 'zip']).map(
              (f) => (
                <option key={f}>{f}</option>
              ),
            )}
          </select>
        </label>
        <label>
          Source file
          <input
            type="file"
            key={format}
            accept={'.' + format}
            onChange={(e) => {
              setFile(e.target.files?.[0] || null)
              reset()
            }}
          />
        </label>
        {!existing && (
          <div className="sr-stack sr-wide">
            <label className="sr-primary">
              Display name
              <input
                className="sr-autoid-name"
                value={name}
                placeholder={title || 'Name'}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <AutoId
              label="URL name"
              hint="Used in links and the API. Permanent once created."
              value={id.value}
              custom={id.custom}
              onChange={id.set}
              onReset={id.reset}
              pattern="[a-z][a-z0-9\-]{1,63}"
            />
          </div>
        )}
        {existing && (
          <label>
            Import mode
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.target.value)
                setPreview(null)
              }}
            >
              {['append', 'replace', 'upsert'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        )}
        {existing && mode === 'upsert' && (
          <label>
            Unique match column
            <select
              value={match}
              onChange={(e) => {
                setMatch(e.target.value)
                setPreview(null)
              }}
            >
              <option value="">Select column</option>
              {schema
                .filter((c) => c.unique && !c.generated)
                .map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
            </select>
          </label>
        )}
        {format === 'xlsx' && (
          <label>
            Worksheet
            {inspection?.sheets.length ? (
              <select
                value={sheet}
                onChange={(e) => {
                  setSheet(e.target.value)
                  setPreview(null)
                  setMapping([])
                }}
              >
                {inspection.sheets.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            ) : (
              <input
                value={sheet}
                placeholder="First sheet by default"
                onChange={(e) => {
                  setSheet(e.target.value)
                  setPreview(null)
                }}
              />
            )}
          </label>
        )}
      </div>
      {format !== 'zip' && (
        <div className="sr-actions is-start">
          <button className="btn" disabled={!file || busy} onClick={() => void run('inspect')}>
            Inspect source
          </button>
        </div>
      )}
      {inspection && mapping.length > 0 && (
        <>
          <h4>Review {inspection.row_count} rows and map columns</h4>
          {inspection.warnings.map((w) => (
            <Notice tone="info" key={w}>
              {w}
            </Notice>
          ))}
          <div className="sr-file-list">
            <table>
              <thead>
                <tr>
                  <th>Include</th>
                  <th>Source</th>
                  <th>{existing ? 'Destination column' : 'API identifier'}</th>
                  {!existing && (
                    <>
                      <th>Display label</th>
                      <th>Type</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {mapping.map((c, i) => (
                  <tr key={c.source}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={'Include ' + c.source}
                        checked={c.included}
                        onChange={(e) => change(i, { included: e.target.checked })}
                      />
                    </td>
                    <td>{c.source}</td>
                    <td>
                      {existing ? (
                        <select
                          disabled={!c.included}
                          value={c.key}
                          onChange={(e) => change(i, { key: e.target.value })}
                        >
                          <option value="">Choose column</option>
                          {schema
                            .filter((x) => !x.generated && x.type !== 'file')
                            .map((x) => (
                              <option key={x.key} value={x.key}>
                                {x.label} ({x.key})
                              </option>
                            ))}
                        </select>
                      ) : (
                        <input
                          aria-label={'API identifier ' + c.source}
                          disabled={!c.included}
                          value={c.key}
                          onChange={(e) => change(i, { key: e.target.value })}
                        />
                      )}
                    </td>
                    {!existing && (
                      <>
                        <td>
                          <input
                            aria-label={'Label ' + c.source}
                            value={c.label}
                            disabled={!c.included}
                            onChange={(e) => change(i, { label: e.target.value })}
                          />
                        </td>
                        <td>
                          <select
                            aria-label={'Type ' + c.source}
                            value={c.type}
                            disabled={!c.included}
                            onChange={(e) => change(i, { type: e.target.value })}
                          >
                            {importTypes
                              .filter((t) => !['single_select', 'multiple_select'].includes(t))
                              .map((t) => (
                                <option key={t}>{t}</option>
                              ))}
                          </select>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details>
            <summary>Sample rows (up to 20)</summary>
            <div className="sr-file-list">
              <table>
                <thead>
                  <tr>
                    {inspection.headers.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {inspection.sample.map((r, i) => (
                    <tr key={i}>
                      {inspection.headers.map((h) => (
                        <td key={h}>{typeof r[h] === 'object' ? JSON.stringify(r[h]) : String(r[h] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {preview && (
        <div className="sr-review">
          <strong>Validation passed</strong>
          <p>
            {String(preview.rows ?? '')} rows · {String(preview.mode ?? mode)}
          </p>
          {((preview.warnings as string[] | undefined) || []).map((w) => (
            <Notice tone="info" key={w}>
              {w}
            </Notice>
          ))}
        </div>
      )}
      <div className="sr-actions">
        {existing && (
          <button
            className="btn"
            disabled={busy || !mapping.length || (mode === 'upsert' && !match)}
            onClick={() => void run('preview')}
          >
            Validate preview
          </button>
        )}
        <button
          className="btn btn-primary"
          disabled={
            busy || !file || (existing ? !preview?.confirmation : !slug || (format !== 'zip' && !mapping.length))
          }
          onClick={() => void run('commit')}
        >
          {existing ? 'Commit import' : 'Create from import'}
        </button>
      </div>
    </div>
  )
}
export function Portability({
  base,
  resource,
  reload,
}: {
  base: string
  resource: Resource
  reload: () => Promise<void>
}) {
  const [error, setError] = useState(''),
    [success, setSuccess] = useState(''),
    [actor, setActor] = useState<{ admin: boolean; provision: string[] } | null>(null)
  useEffect(() => {
    void json<{ admin: boolean; provision: string[] }>('/me')
      .then(setActor)
      .catch((e) => setError(err(e)))
  }, [])
  const exp = async (f: string) => {
    try {
      setError('')
      if (f === 'xlsx' || f === 'zip')
        await download(base + '/exports' + (f === 'xlsx' ? '?format=xlsx' : ''), resource.slug + '.' + f)
      else {
        const r = await json<Obj>(base + '/exports?format=' + f)
        saveBlob(
          new Blob([f === 'csv' ? String(r.content) : JSON.stringify(r, null, 2)], {
            type: f === 'csv' ? 'text/csv' : 'application/json',
          }),
          resource.slug + '.' + f,
        )
      }
    } catch (e) {
      setError(err(e))
    }
  }
  const copyId = useAutoId(resource.slug + ' copy', (n) => slugify(n, 'copy')),
    slug = copyId.value
  const clone = async () => {
    try {
      setError('')
      await json(base + '/clone', 'POST', { slug })
      copyId.reset()
      setSuccess('Private resource cloned. Find it in the resource list.')
      await reload()
    } catch (e) {
      setError(err(e))
    }
  }
  return (
    <section className="panel sr-stack">
      <h3>Import, export and clone</h3>
      {error && <Notice tone="error">{error}</Notice>}
      {success && <Notice tone="ok">{success}</Notice>}
      {resource.permissions.includes('read') && (
        <>
          <h4>Export</h4>
          <div className="sr-line">
            {(resource.kind === 'tables' ? ['csv', 'json', 'xlsx'] : ['zip']).map((f) => (
              <button key={f} className="btn" onClick={() => void exp(f)}>
                Export {f.toUpperCase()}
              </button>
            ))}
            <button
              className="btn"
              onClick={() => void download(base + '/package', resource.slug + '.zip').catch((e) => setError(err(e)))}
            >
              Portable package
            </button>
          </div>
          {actor && (actor.admin || actor.provision.includes(resource.kind + '.create')) && (
            <>
              <h4>Clone</h4>
              <div className="sr-stack">
                <AutoId
                  label="Clone URL name"
                  hint="Permanent once created."
                  value={copyId.value}
                  custom={copyId.custom}
                  onChange={copyId.set}
                  onReset={copyId.reset}
                  pattern="[a-z][a-z0-9\-]{1,63}"
                />
                <div className="sr-actions is-start">
                  <button className="btn" disabled={!slug} onClick={() => void clone()}>
                    Clone as private copy
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}
      {resource.kind === 'tables' &&
        resource.permissions.includes('read') &&
        (resource.permissions.includes('create') || resource.permissions.includes('update')) && (
          <>
            <h4>Import rows</h4>
            <ImportWizard base={base} kind="tables" reload={reload} />
          </>
        )}
    </section>
  )
}
export function ImportResource({ kind, reload }: { kind: string; reload: () => Promise<void> }) {
  return (
    <details className="panel sr-stack">
      <summary>Import a new {kind === 'tables' ? 'table' : 'bucket'} from a file</summary>
      <ImportWizard kind={kind} reload={reload} />
    </details>
  )
}
const settingsFields: { key: string; label: string; unit?: number; flag?: boolean; max?: number; min?: number }[] = [
  { key: 'max_tables_per_user', label: 'Maximum tables per owner' },
  { key: 'max_buckets_per_user', label: 'Maximum buckets per owner' },
  { key: 'storage_limit_bytes', label: 'Storage quota (GB)', unit: 1073741824 },
  { key: 'max_file_bytes', label: 'Maximum bucket file size (MB)', unit: 1048576, max: 1024, min: 1 },
  { key: 'history_days', label: 'History retention (days)', max: 36500 },
  { key: 'recycle_days', label: 'Recycle bin retention (days)', max: 36500 },
  { key: 's3_enabled', label: 'Enable the S3-compatible API (experimental)', flag: true },
  { key: 's3_root_endpoint', label: 'Also serve S3 at the root URL (experimental)', flag: true },
]
export function AdminPage() {
  const [settings, setSettings] = useState<Record<string, number> | null>(null),
    [usage, setUsage] = useState<Obj | null>(null),
    [error, setError] = useState(''),
    [success, setSuccess] = useState(''),
    [busy, setBusy] = useState(false)
  const load = async () => {
    try {
      setSettings(await json<Record<string, number>>('/admin/settings'))
      setUsage(await json('/admin/usage'))
    } catch (e) {
      setError(err(e))
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const save = async () => {
    if (!settings) return
    setBusy(true)
    setError('')
    try {
      await json('/admin/settings', 'PATCH', settings)
      setSuccess('Settings saved.')
      await load()
    } catch (e) {
      setError(err(e))
    } finally {
      setBusy(false)
    }
  }
  const bytes = (v: unknown) => (typeof v === 'number' ? (v / 1048576).toFixed(2) + ' MiB' : 'Unavailable')
  const resources = Array.isArray(usage?.resources) ? (usage.resources as Obj[]) : []
  return (
    <>
      <PageHeader title="Storage & retention" />
      <section className="panel sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        {success && <Notice tone="ok">{success}</Notice>}
        <p>
          Zero means unlimited for resource/storage quotas and history retention. Zero recycle days disables automatic
          purge.
        </p>
        {settings && (
          <form
            className="sr-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            {settingsFields
              .filter((f) => f.key in settings)
              .map((f) => {
                const value = settings[f.key] ?? 0,
                  set = (v: number) => setSettings((old) => (old ? { ...old, [f.key]: v } : old))
                return f.flag ? (
                  <label className="sr-check sr-wide" key={f.key}>
                    <input type="checkbox" checked={value === 1} onChange={(e) => set(e.target.checked ? 1 : 0)} />
                    {f.label}
                  </label>
                ) : (
                  <label key={f.key}>
                    {f.label}
                    <input
                      type="number"
                      required
                      step={f.unit ? 'any' : 1}
                      min={f.min ?? 0}
                      max={f.max}
                      value={value / (f.unit || 1)}
                      onChange={(e) => set(Math.round(Number(e.target.value) * (f.unit || 1)))}
                    />
                  </label>
                )
              })}
            <div className="sr-actions">
              <button className="btn btn-primary" disabled={busy}>
                Save limits and retention
              </button>
            </div>
          </form>
        )}
        <div className="sr-toolbar">
          <h3 style={{ margin: 0 }}>Usage</h3>
          <button className="btn" onClick={() => void load()}>
            Refresh usage
          </button>
        </div>
        {usage && (
          <>
            <div className="sr-stat-grid">
              {[
                ['Database', usage.database_bytes],
                ['Files', usage.file_bytes],
                ['Total observed', usage.total_bytes],
                ['Trash files', usage.trash_file_bytes],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <span>{String(label)}</span>
                  <strong>{bytes(value)}</strong>
                </div>
              ))}
            </div>
            <p>{String(usage.accounting || 'Observed usage, not a strict disk quota.')}</p>
            <p>{String(usage.audit_events ?? 0)} audit events</p>
            <div className="sr-file-list">
              <table>
                <thead>
                  <tr>
                    <th>Resource</th>
                    <th>Type</th>
                    <th>Records</th>
                    <th>Files</th>
                  </tr>
                </thead>
                <tbody>
                  {resources.map((r) => (
                    <tr key={String(r.id)}>
                      <td>
                        {String(r.name)}
                        {r.trashed ? ' (trash)' : ''}
                      </td>
                      <td>{String(r.kind)}</td>
                      <td>{String(r.records)}</td>
                      <td>{bytes(r.file_bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </>
  )
}
export function ApiConsole() {
  const [contract, setContract] = useState<{ paths: Record<string, Record<string, { summary: string }>> } | null>(null),
    [method, setMethod] = useState('GET'),
    [path, setPath] = useState('/api/v1/me'),
    [body, setBody] = useState('{}'),
    [result, setResult] = useState(''),
    [error, setError] = useState('')
  useEffect(() => {
    fetch('/openapi.json')
      .then((r) => r.json())
      .then(setContract)
      .catch((e) => setError(err(e)))
  }, [])
  const run = async () => {
    try {
      if (!path.startsWith('/api/v1/') || path.startsWith('//')) throw Error('Use a local /api/v1 path')
      if (
        !['GET', 'HEAD'].includes(method) &&
        !(await ask({
          title: 'Send this ' + method + ' request?',
          body: 'It runs as you and changes real data.',
          confirm: 'Send ' + method,
          danger: true,
        }))
      )
        return
      const r = await request(path, method, ['GET', 'HEAD'].includes(method) ? undefined : JSON.parse(body))
      setResult(await r.text())
      setError('')
    } catch (e) {
      setError(err(e))
    }
  }
  return (
    <section className="panel sr-stack">
      <h3>Interactive API explorer</h3>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="sr-form">
        <label className="sr-wide">
          Operation
          <select
            onChange={(e) => {
              const [m, p] = e.target.value.split(' ')
              if (m && p) {
                setMethod(m)
                setPath(p)
              }
            }}
          >
            <option>Select operation</option>
            {contract &&
              Object.entries(contract.paths).flatMap(([p, ops]) =>
                Object.entries(ops).map(([m, o]) => (
                  <option key={m + p} value={m.toUpperCase() + ' ' + p}>
                    {m.toUpperCase()} {p} — {o.summary}
                  </option>
                )),
              )}
          </select>
        </label>
        <label>
          Method
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          Path
          <input value={path} onChange={(e) => setPath(e.target.value)} />
        </label>
        <label className="sr-wide">
          Request body (JSON)
          <textarea value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <div className="sr-actions">
          <button className="btn btn-primary" onClick={() => void run()}>
            Send as signed-in user
          </button>
        </div>
      </div>
      {result && <pre>{result}</pre>}
    </section>
  )
}
