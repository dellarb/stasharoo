import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { json } from './api'
import { ask } from './ui'
type Mapping = { from: string; to: string }
type Source = {
  id: string
  name: string
  table: { id: string; slug: string; name: string }
  auth: 'header' | 'url'
  paused: boolean
  log_failures: boolean
  mapping: Mapping[]
  path: string
  header: string
  last_received: string
}
type Secret = { secret: string; url: string }
type Candidate = { slug: string; name: string; ok: boolean; problems: string[] }
type Column = { key: string; label: string; type: string; generated?: string }
type Preview = { additions: { key: string; label: string; type: string }[]; problems: string[]; ok: boolean }
type Draft = { name: string; table: string; newTable: string; auth: 'header' | 'url'; log: boolean; mapping: Mapping[] }
const NEW = '__new__',
  system = ['payload', 'source', 'received_at', 'note', 'idempotency_key', 'status']
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const blank = (): Draft => ({ name: '', table: '', newTable: '', auth: 'header', log: false, mapping: [] })
const absolute = (path: string) => location.origin + path
export function InboundPage() {
  const [sources, setSources] = useState<Source[]>([]),
    [tables, setTables] = useState<Candidate[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<Source | null>(null),
    [open, setOpen] = useState(false),
    [draft, setDraft] = useState<Draft>(blank()),
    [columns, setColumns] = useState<Column[]>([]),
    [preview, setPreview] = useState<Preview | null>(null),
    [secret, setSecret] = useState<(Secret & { name: string; auth: string; header: string }) | null>(null)
  const reload = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([
        json<{ sources: Source[] }>('/inbound'),
        json<{ tables: Candidate[] }>('/inbound/tables'),
      ])
      setSources(s.sources)
      setTables(t.tables)
    } catch (e) {
      setError(message(e))
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  const slug = edit ? edit.table.slug : draft.table
  useEffect(() => {
    if (!slug || slug === NEW) {
      setColumns([])
      return
    }
    let live = true
    json<{ columns: Column[] }>('/tables/' + encodeURIComponent(slug) + '/schema')
      .then((r) => {
        if (live) setColumns(r.columns.filter((c) => !system.includes(c.key) && c.type !== 'file' && !c.generated))
      })
      .catch(() => {
        if (live) setColumns([])
      })
    return () => {
      live = false
    }
  }, [slug])
  useEffect(() => {
    if (!open || edit || !draft.table) {
      setPreview(null)
      return
    }
    let live = true
    const b: Record<string, unknown> = { log_failures: draft.log }
    if (draft.table === NEW) b.new_table = draft.newTable || 'New table'
    else b.table = draft.table
    json<Preview>('/inbound/preview', 'POST', b)
      .then((p) => {
        if (live) setPreview(p)
      })
      .catch(() => {
        if (live) setPreview(null)
      })
    return () => {
      live = false
    }
  }, [open, edit, draft.table, draft.newTable, draft.log])
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  function begin(s?: Source) {
    setEdit(s || null)
    setDraft(
      s
        ? { name: s.name, table: s.table.slug, newTable: '', auth: s.auth, log: s.log_failures, mapping: s.mapping }
        : blank(),
    )
    setOpen(true)
    setError('')
    setSecret(null)
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
      await reload()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const reveal = (s: Source & Secret) =>
    setSecret({
      secret: s.secret,
      url: s.url,
      name: s.name,
      auth: s.auth,
      header: s.header || 'X-Stasharoo-Inbound-Key',
    })
  const save = () =>
    run(async () => {
      const mapping = draft.mapping.filter((m) => m.from.trim() && m.to).map((m) => ({ from: m.from.trim(), to: m.to }))
      if (edit) {
        await json('/inbound/' + edit.id, 'PATCH', { name: draft.name, log_failures: draft.log, mapping })
      } else {
        const b: Record<string, unknown> = { name: draft.name, auth: draft.auth, log_failures: draft.log, mapping }
        if (draft.table === NEW) b.new_table = draft.newTable
        else b.table = draft.table
        reveal(await json<Source & Secret>('/inbound', 'POST', b))
      }
      setOpen(false)
    })
  const rotate = (s: Source, auth?: 'header' | 'url') =>
    run(async () => {
      if (
        !(await ask({
          title: 'Rotate credential for ' + s.name + '?',
          body: 'The current secret stops working immediately. Update the sender with the new one.',
          confirm: 'Rotate',
          danger: true,
        }))
      )
        return
      reveal(await json<Source & Secret>('/inbound/' + s.id + '/rotate', 'POST', auth ? { auth } : {}))
    })
  const remove = (s: Source) =>
    run(async () => {
      if (
        !(await ask({
          title: 'Delete source ' + s.name + '?',
          body: 'Senders using it stop working. Rows already captured stay in ' + s.table.name + '.',
          confirm: 'Delete source',
          danger: true,
        }))
      )
        return
      await json('/inbound/' + s.id, 'DELETE', {})
    })
  const pause = (s: Source) =>
    run(async () => {
      await json('/inbound/' + s.id, 'PATCH', { paused: !s.paused })
    })
  const setMap = (i: number, p: Partial<Mapping>) =>
    patch({ mapping: draft.mapping.map((m, j) => (j === i ? { ...m, ...p } : m)) })
  return (
    <>
      <PageHeader
        title="Inbound webhooks"
        lead="Webhook sources that append JSON to ordinary tables. Open the table to view, filter and manage captured rows."
      />
      <section className="sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        {secret && (
          <div className="sr-review sr-stack">
            <Notice tone="info">Copy this now for “{secret.name}”. The secret cannot be shown again.</Notice>
            {secret.auth === 'url' ? (
              <label>
                Secret URL
                <input readOnly value={absolute(secret.url)} onFocus={(e) => e.currentTarget.select()} />
              </label>
            ) : (
              <>
                <label>
                  Endpoint (POST JSON)
                  <input readOnly value={absolute(secret.url)} />
                </label>
                <label>
                  {secret.header} header
                  <input readOnly value={secret.secret} onFocus={(e) => e.currentTarget.select()} />
                </label>
              </>
            )}
            <div className="sr-actions">
              <button className="btn" onClick={() => setSecret(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        {!open && (
          <div className="sr-line">
            <button className="btn btn-primary" onClick={() => begin()}>
              New source
            </button>
          </div>
        )}
        {sources.map((s) => (
          <div className="sr-key-card" key={s.id}>
            <div className="sr-key-head">
              <strong>{s.name}</strong>
              <span className={'sr-status ' + (s.paused ? 'is-off' : 'is-on')}>{s.paused ? 'Paused' : 'Active'}</span>
            </div>
            <dl>
              <dt>Table</dt>
              <dd>
                <Link to={'/resources/tables/' + s.table.slug}>{s.table.name}</Link>
              </dd>
              <dt>Credential</dt>
              <dd>{s.auth === 'url' ? 'Secret URL' : 'Header ' + s.header}</dd>
              <dt>Endpoint</dt>
              <dd>
                <code>{absolute(s.path)}</code>
                {s.auth === 'url' ? ' + secret' : ''}
              </dd>
              <dt>Mapped fields</dt>
              <dd>
                {s.mapping.length ? s.mapping.map((m) => m.from + ' → ' + m.to).join(', ') : 'None (payload only)'}
              </dd>
              <dt>Failed deliveries</dt>
              <dd>{s.log_failures ? 'Logged to the table' : 'Not logged'}</dd>
              <dt>Last received</dt>
              <dd>{s.last_received ? new Date(s.last_received).toLocaleString() : '—'}</dd>
            </dl>
            <div className="sr-actions">
              <button className="btn" onClick={() => begin(s)}>
                Edit
              </button>
              <button className="btn" onClick={() => void pause(s)}>
                {s.paused ? 'Resume' : 'Pause'}
              </button>
              <button className="btn" onClick={() => void rotate(s)}>
                Rotate secret
              </button>
              <button className="btn" onClick={() => void rotate(s, s.auth === 'url' ? 'header' : 'url')}>
                {s.auth === 'url' ? 'Switch to header key' : 'Switch to secret URL'}
              </button>
              <button className="btn" onClick={() => void remove(s)}>
                Delete
              </button>
            </div>
          </div>
        ))}
        {!sources.length && !open && <p className="muted">No inbound sources.</p>}
        {open && (
          <form
            className="sr-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <h3>{edit ? 'Edit source' : 'New source'}</h3>
            <label className="sr-primary">
              Name
              <input required value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
            </label>
            <label>
              Table
              {edit ? (
                <input readOnly value={edit.table.name} />
              ) : (
                <select required value={draft.table} onChange={(e) => patch({ table: e.target.value, mapping: [] })}>
                  <option value="">Choose a table</option>
                  <option value={NEW}>Create a new table…</option>
                  {tables.map((t) => (
                    <option key={t.slug} value={t.slug} disabled={!t.ok} title={t.problems.join('; ')}>
                      {t.name}
                      {t.ok ? '' : ' (not compatible)'}
                    </option>
                  ))}
                </select>
              )}
            </label>
            {draft.table === NEW && (
              <label>
                New table name
                <input required value={draft.newTable} onChange={(e) => patch({ newTable: e.target.value })} />
              </label>
            )}
            {!edit && (
              <fieldset className="sr-group">
                <legend>Credential</legend>
                <div className="sr-group-body">
                  <label className="sr-check">
                    <input
                      type="radio"
                      name="auth"
                      checked={draft.auth === 'header'}
                      onChange={() => patch({ auth: 'header' })}
                    />
                    Header key (recommended)
                  </label>
                  <label className="sr-check">
                    <input
                      type="radio"
                      name="auth"
                      checked={draft.auth === 'url'}
                      onChange={() => patch({ auth: 'url' })}
                    />
                    Secret URL, for senders that cannot set headers
                  </label>
                </div>
              </fieldset>
            )}
            <label className="sr-check">
              <input type="checkbox" checked={draft.log} onChange={(e) => patch({ log: e.target.checked })} />
              Log failed deliveries as rows (adds a Status column)
            </label>
            <fieldset className="sr-group">
              <legend>Field mappings (optional)</legend>
              <div className="sr-group-body">
                <p className="muted small">
                  Copy a value from the JSON into an existing column, e.g. <code>order.total</code> or{' '}
                  <code>items.0.sku</code>. The full JSON is always saved in Payload; a value that does not fit is
                  skipped with a warning on the row.
                </p>
                {draft.mapping.map((m, i) => (
                  <div className="sr-line" key={i}>
                    <input
                      aria-label="JSON path"
                      placeholder="order.total"
                      value={m.from}
                      onChange={(e) => setMap(i, { from: e.target.value })}
                    />
                    <span aria-hidden>→</span>
                    <select aria-label="Column" value={m.to} onChange={(e) => setMap(i, { to: e.target.value })}>
                      <option value="">Column</option>
                      {columns.map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.label} ({c.type})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => patch({ mapping: draft.mapping.filter((_, j) => j !== i) })}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn"
                    disabled={!columns.length}
                    onClick={() => patch({ mapping: [...draft.mapping, { from: '', to: '' }] })}
                  >
                    Add mapping
                  </button>
                </div>
              </div>
            </fieldset>
            {preview && (
              <div className="sr-stack">
                {preview.additions.length > 0 && (
                  <Notice tone="info">
                    This will add columns: {preview.additions.map((c) => c.label + ' (' + c.type + ')').join(', ')}.
                  </Notice>
                )}
                {preview.problems.map((p) => (
                  <Notice key={p} tone="error">
                    {p}
                  </Notice>
                ))}
              </div>
            )}
            <div className="sr-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || (!edit && (!draft.table || (preview !== null && !preview.ok)))}
              >
                {edit ? 'Save source' : 'Create source'}
              </button>
            </div>
          </form>
        )}
      </section>
    </>
  )
}
