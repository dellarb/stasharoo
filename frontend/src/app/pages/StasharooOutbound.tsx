import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { json } from './api'
import { formatDateTime } from '../../core/lib/format'
import { ask } from './ui'
type Failure = { at: string; event_id: string; error: string; attempts?: number }
type Receiver = { id: string; name: string; revoked: boolean; last_used: string; created: string }
type Destination = {
  id: string
  kind: 'webhook' | 'feed'
  name: string
  table: { id: string; slug: string; name: string }
  enabled: boolean
  events: string[]
  fields: string[]
  created: string
  url?: string
  has_token?: boolean
  pending?: number
  failed_total?: number
  dropped?: number
  last_failure?: Failure | null
  last_success?: string
  replayable?: number
  path?: string
  header?: string
  retained?: number
  retention?: { max_hours: number; max_events: number }
  receivers?: Receiver[]
}
type TableRef = { id: string; slug: string; name: string; permissions: string[] }
type Column = { key: string; label: string; type: string }
type Draft = {
  kind: 'webhook' | 'feed'
  name: string
  table: string
  events: string[]
  fields: string[]
  url: string
  token: string
  clearToken: boolean
}
const EVENTS = [
  { key: 'row_added', label: 'Row added' },
  { key: 'row_updated', label: 'Row updated' },
]
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const blank = (kind: 'webhook' | 'feed' = 'webhook'): Draft => ({
  kind,
  name: '',
  table: '',
  events: ['row_added'],
  fields: [],
  url: '',
  token: '',
  clearToken: false,
})
export function OutboundPage() {
  const [items, setItems] = useState<Destination[]>([]),
    [tables, setTables] = useState<TableRef[]>([]),
    [columns, setColumns] = useState<Column[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState<{ id: string; name: string } | null>(null),
    [secret, setSecret] = useState<{ name: string; token: string; path: string; header: string } | null>(null),
    [open, setOpen] = useState(false),
    [edit, setEdit] = useState<Destination | null>(null),
    [draft, setDraft] = useState<Draft>(blank())
  const reload = useCallback(async () => {
    try {
      const [d, t] = await Promise.all([
        json<{ destinations: Destination[] }>('/outbound'),
        json<{ resources: TableRef[] }>('/tables'),
      ])
      setItems(d.destinations)
      setTables(t.resources.filter((x) => x.permissions.includes('manage_structure') && x.permissions.includes('read')))
    } catch (e) {
      setError(message(e))
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  const slug = edit ? edit.table.slug : draft.table
  useEffect(() => {
    if (!slug) {
      setColumns([])
      return
    }
    let live = true
    json<{ columns: Column[] }>('/tables/' + encodeURIComponent(slug) + '/schema')
      .then((r) => {
        if (live) setColumns(r.columns.filter((c) => c.type !== 'file'))
      })
      .catch(() => {
        if (live) setColumns([])
      })
    return () => {
      live = false
    }
  }, [slug])
  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  const toggle = (list: string[], k: string) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k])
  function begin(d?: Destination, kind: 'webhook' | 'feed' = 'webhook') {
    setEdit(d || null)
    setDraft(
      d
        ? {
            kind: d.kind,
            name: d.name,
            table: d.table.slug,
            events: d.events,
            fields: d.fields,
            url: d.url || '',
            token: '',
            clearToken: false,
          }
        : blank(kind),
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
  const save = () =>
    run(async () => {
      const hook = draft.kind === 'webhook'
      if (edit) {
        const b: Record<string, unknown> = { name: draft.name, events: draft.events, fields: draft.fields }
        if (hook) {
          b.url = draft.url
          if (draft.token) b.token = draft.token
          else if (draft.clearToken) b.token = ''
        }
        await json('/outbound/' + edit.id, 'PATCH', b)
      } else {
        const b: Record<string, unknown> = {
          kind: draft.kind,
          name: draft.name,
          table: draft.table,
          events: draft.events,
          fields: draft.fields,
        }
        if (hook) {
          b.url = draft.url
          if (draft.token) b.token = draft.token
        }
        await json('/outbound', 'POST', b)
      }
      setOpen(false)
    })
  const toggleOn = (d: Destination) =>
    run(async () => {
      await json('/outbound/' + d.id, 'PATCH', { enabled: !d.enabled })
    })
  const clear = (d: Destination) =>
    run(async () => {
      await json('/outbound/' + d.id, 'PATCH', { clear_failures: true })
    })
  const replay = (d: Destination) =>
    run(async () => {
      await json('/outbound/' + d.id + '/replay', 'POST', {})
    })
  const addReceiver = (d: Destination) =>
    run(async () => {
      const name = adding?.name || ''
      if (!name.trim()) return
      const k = await json<{ name: string; token: string }>('/outbound/' + d.id + '/receivers', 'POST', {
        name: name.trim(),
      })
      setSecret({
        name: k.name,
        token: k.token,
        path: d.path || '/outbound/v1/feed',
        header: d.header || 'X-Stasharoo-Feed-Key',
      })
      setAdding(null)
    })
  const revoke = (d: Destination, r: Receiver) =>
    run(async () => {
      if (
        !(await ask({
          title: 'Revoke receiver ' + r.name + '?',
          body: 'Its key stops working immediately. Other receivers of ' + d.name + ' are not affected.',
          confirm: 'Revoke key',
          danger: true,
        }))
      )
        return
      await json('/outbound/' + d.id + '/receivers/' + r.id, 'DELETE', {})
    })
  const remove = (d: Destination) =>
    run(async () => {
      if (
        !(await ask({
          title: 'Delete destination ' + d.name + '?',
          body: 'Undelivered events for it are discarded. Rows are not affected.',
          confirm: 'Delete destination',
          danger: true,
        }))
      )
        return
      await json('/outbound/' + d.id, 'DELETE', {})
    })
  return (
    <>
      <PageHeader
        title="Outbound"
        lead="Share committed row additions and updates, by webhook or a feed the receiver polls. Values are limited to the fields you allow; nothing is sent about deleted rows."
      />
      <section className="sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        {secret && (
          <div className="sr-review sr-stack">
            <Notice tone="info">Copy this key now for “{secret.name}”. It cannot be shown again.</Notice>
            <label>
              Endpoint (GET)
              <input readOnly value={location.origin + secret.path} />
            </label>
            <label>
              {secret.header} header
              <input readOnly value={secret.token} onFocus={(e) => e.currentTarget.select()} />
            </label>
            <div className="sr-actions">
              <button className="btn" onClick={() => setSecret(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        {!open && (
          <div className="sr-line">
            <button className="btn btn-primary" onClick={() => begin(undefined, 'webhook')}>
              New webhook
            </button>
            <button className="btn" onClick={() => begin(undefined, 'feed')}>
              New poll feed (experimental)
            </button>
          </div>
        )}
        {items.map((d) => (
          <div className="sr-key-card" key={d.id}>
            <div className="sr-key-head">
              <strong>{d.name}</strong>
              <span className={'sr-status ' + (d.enabled ? 'is-on' : 'is-off')}>{d.enabled ? 'Active' : 'Paused'}</span>
            </div>
            <dl>
              <dt>Table</dt>
              <dd>
                <Link to={'/resources/tables/' + d.table.slug}>{d.table.name}</Link>
              </dd>
              <dt>Events</dt>
              <dd>{d.events.map((k) => EVENTS.find((x) => x.key === k)?.label || k).join(', ')}</dd>
              <dt>Fields sent</dt>
              <dd>{d.fields.length ? d.fields.join(', ') : 'None (event details only)'}</dd>
              {d.kind === 'webhook' ? (
                <>
                  <dt>Endpoint</dt>
                  <dd>
                    <code>{d.url}</code>
                    {d.has_token ? ' · Bearer token set' : ''}
                  </dd>
                  <dt>Queued</dt>
                  <dd>{d.pending}</dd>
                  <dt>Last delivered</dt>
                  <dd>{formatDateTime(d.last_success)}</dd>
                  <dt>Failures</dt>
                  <dd>
                    {d.failed_total || d.dropped ? (
                      <>
                        {d.failed_total} failed{d.dropped ? ', ' + d.dropped + ' dropped (queue full)' : ''}
                        {d.last_failure && (
                          <>
                            {' '}
                            — last {d.last_failure.error} at {formatDateTime(d.last_failure.at)}, event{' '}
                            <code>{d.last_failure.event_id}</code>
                          </>
                        )}
                      </>
                    ) : (
                      'None'
                    )}
                  </dd>
                </>
              ) : (
                <>
                  <dt>Poll endpoint</dt>
                  <dd>
                    <code>GET {location.origin + d.path}</code> with header <code>{d.header}</code>
                  </dd>
                  <dt>Retained</dt>
                  <dd>
                    {d.retained} events (at most {d.retention?.max_hours} hours or {d.retention?.max_events} events)
                  </dd>
                  <dt>Receivers</dt>
                  <dd>
                    {d.receivers?.length
                      ? d.receivers.map((r) => (
                          <div className="sr-line" key={r.id}>
                            <span>
                              {r.name}
                              {r.revoked ? ' (revoked)' : ''} · last used {formatDateTime(r.last_used)}
                            </span>
                            {!r.revoked && (
                              <button className="btn" onClick={() => void revoke(d, r)}>
                                Revoke
                              </button>
                            )}
                          </div>
                        ))
                      : 'None yet'}
                  </dd>
                </>
              )}
            </dl>
            {adding?.id === d.id && (
              <form
                className="sr-line"
                onSubmit={(e) => {
                  e.preventDefault()
                  void addReceiver(d)
                }}
              >
                <input
                  aria-label="Receiver name"
                  required
                  autoFocus
                  placeholder="Receiver name, e.g. reporting service"
                  value={adding.name}
                  onChange={(e) => setAdding({ id: d.id, name: e.target.value })}
                />
                <button className="btn btn-primary" disabled={busy}>
                  Create key
                </button>
                <button type="button" className="btn" onClick={() => setAdding(null)}>
                  Cancel
                </button>
              </form>
            )}
            <div className="sr-actions">
              <button className="btn" onClick={() => begin(d)}>
                Edit
              </button>
              <button className="btn" onClick={() => void toggleOn(d)}>
                {d.enabled ? 'Pause' : 'Resume'}
              </button>
              {d.kind === 'feed' && (
                <button className="btn" onClick={() => setAdding({ id: d.id, name: '' })}>
                  Add receiver
                </button>
              )}
              {d.kind === 'webhook' && d.enabled && d.replayable ? (
                <button className="btn" disabled={busy} onClick={() => void replay(d)}>
                  Replay {d.replayable} failed
                </button>
              ) : null}
              {d.failed_total || d.dropped ? (
                <button className="btn" onClick={() => void clear(d)}>
                  Clear failures
                </button>
              ) : null}
              <button className="btn" onClick={() => void remove(d)}>
                Delete
              </button>
            </div>
          </div>
        ))}
        {!items.length && !open && <p className="muted">No outbound destinations.</p>}
        {open && (
          <form
            className="sr-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <h3>
              {edit ? 'Edit ' : 'New '}
              {draft.kind === 'feed' ? 'poll feed' : 'webhook'}
            </h3>
            <label className="sr-primary">
              Name
              <input required value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
            </label>
            <label>
              Table
              {edit ? (
                <input readOnly value={edit.table.name} />
              ) : (
                <select required value={draft.table} onChange={(e) => patch({ table: e.target.value, fields: [] })}>
                  <option value="">Choose a table</option>
                  {tables.map((t) => (
                    <option key={t.slug} value={t.slug}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
            </label>
            {draft.kind === 'webhook' && (
              <>
                <label>
                  HTTPS endpoint
                  <input
                    required
                    type="url"
                    placeholder="https://example.com/hooks/stasharoo"
                    value={draft.url}
                    onChange={(e) => patch({ url: e.target.value })}
                  />
                </label>
                <label>
                  Bearer token (optional)
                  {edit?.has_token && <span className="muted small"> — one is set; type a new one to replace it</span>}
                  <input
                    type="password"
                    autoComplete="off"
                    value={draft.token}
                    onChange={(e) => patch({ token: e.target.value, clearToken: false })}
                  />
                </label>
                {edit?.has_token && (
                  <label className="sr-check">
                    <input
                      type="checkbox"
                      checked={draft.clearToken}
                      onChange={(e) => patch({ clearToken: e.target.checked, token: '' })}
                    />
                    Remove the token
                  </label>
                )}
              </>
            )}
            <fieldset className="sr-group">
              <legend>Events</legend>
              <div className="sr-group-body">
                {EVENTS.map((x) => (
                  <label className="sr-check" key={x.key}>
                    <input
                      type="checkbox"
                      checked={draft.events.includes(x.key)}
                      onChange={() => patch({ events: toggle(draft.events, x.key) })}
                    />
                    {x.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="sr-group">
              <legend>Fields to include (optional)</legend>
              <div className="sr-group-body">
                <p className="muted small">
                  Without a selection, events carry only the event, table, row and revision. With one, an update is sent
                  only when a selected field changes.
                  {draft.kind === 'feed' &&
                    ' Changing a feed\u2019s events or fields makes receivers\u2019 saved checkpoints expire.'}
                </p>
                {columns.map((c) => (
                  <label className="sr-check" key={c.key}>
                    <input
                      type="checkbox"
                      checked={draft.fields.includes(c.key)}
                      onChange={() => patch({ fields: toggle(draft.fields, c.key) })}
                    />
                    {c.label} <span className="muted small">({c.key})</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="sr-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={
                  busy ||
                  !draft.events.length ||
                  !draft.name ||
                  (draft.kind === 'webhook' && !draft.url) ||
                  (!edit && !draft.table)
                }
              >
                {edit ? 'Save' : 'Create'} {draft.kind === 'feed' ? 'feed' : 'webhook'}
              </button>
            </div>
          </form>
        )}
      </section>
    </>
  )
}
