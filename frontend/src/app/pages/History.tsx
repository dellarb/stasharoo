import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { formatDateTime } from '../../core/lib/format'
import { json, message } from './api'
import { ask } from './ui'

type Change = { key?: string; before?: unknown; after?: unknown }
type Delta = {
  fields?: Record<string, Change>
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
}
type Event = {
  id: string
  cursor: number
  actor: string
  actor_name?: string
  operation: string
  record_id: string
  batch?: string
  created: string
  delta: Delta & Record<string, unknown>
  resource?: string
  resource_name?: string
  kind?: string
}
type Page = { events: Event[]; next_cursor: number; has_more: boolean }
type Plan = { steps: { operation: string; id: string; data: Record<string, unknown> }[]; confirmation: string }

const ROW = ['row_created', 'row_updated', 'row_deleted']
const show = (v: unknown) =>
  v === undefined || v === null || v === '' ? '(blank)' : typeof v === 'string' ? v : JSON.stringify(v)
const title = (op: string) => {
  const s = op.replaceAll('_', ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function changes(e: Event): [string, string][] {
  if (e.operation === 'row_updated')
    return Object.values(e.delta.fields || {}).map((c) => [String(c.key), show(c.before) + ' → ' + show(c.after)])
  if (e.operation === 'row_created') return Object.entries(e.delta.after || {}).map(([k, v]) => [k, show(v)])
  if (e.operation === 'row_deleted') return Object.entries(e.delta.before || {}).map(([k, v]) => [k, show(v)])
  return Object.entries(e.delta).map(([k, v]) => [k, show(v)])
}

/** Paged, newest-first events from a history or activity endpoint. */
function useEvents(path: string) {
  const [events, setEvents] = useState<Event[]>([]),
    [cursor, setCursor] = useState(0),
    [more, setMore] = useState(false),
    [error, setError] = useState('')
  const load = useCallback(
    async (after = 0) => {
      try {
        const r = await json<Page>(path + (path.includes('?') ? '&' : '?') + 'order=desc&after=' + after)
        setEvents((old) => (after ? [...old, ...r.events] : r.events))
        setCursor(r.next_cursor)
        setMore(r.has_more)
        setError('')
      } catch (e) {
        setError(message(e))
      }
    },
    [path],
  )
  useEffect(() => {
    void load()
  }, [load])
  return { events, error, setError, reload: () => load(), loadMore: more ? () => load(cursor) : undefined }
}

function Entry({ e, children }: { e: Event; children?: React.ReactNode }) {
  const list = changes(e)
  return (
    <details>
      <summary>
        {e.resource_name ? e.resource_name + ' · ' : ''}
        {title(e.operation)} · {e.actor_name || e.actor} · {formatDateTime(e.created)}
      </summary>
      <div className="sr-stack">
        {list.length > 0 && (
          <dl>
            {list.map(([k, v]) => (
              <div key={k}>
                <dt className="sr-slug">{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {e.record_id && (
          <p className="muted">
            Row <span className="sr-slug">{e.record_id}</span>
          </p>
        )}
        {children}
      </div>
    </details>
  )
}

/** History of one resource, or one row. Row changes in tables can be undone from the entry itself. */
export function EventList({
  path,
  base,
  undo,
  onUndone,
}: {
  path: string
  base: string
  undo: boolean
  onUndone?: () => void
}) {
  const { events, error, setError, reload, loadMore } = useEvents(path)
  const [done, setDone] = useState(''),
    [busy, setBusy] = useState(false)
  const rollback = async (target: { mode: 'event'; event_id: string } | { mode: 'batch'; batch: string }) => {
    if (busy) return
    setBusy(true)
    setError('')
    setDone('')
    try {
      const plan = await json<Plan>(base + '/rollback/preview', 'POST', target)
      const verb: Record<string, string> = { create: 'restore', update: 'revert', delete: 'delete' }
      const lines = plan.steps.slice(0, 5).map(
        (s) =>
          (verb[s.operation] || s.operation) +
          ' row ' +
          s.id +
          (s.operation === 'update'
            ? ' (' +
              Object.entries(s.data)
                .map(([k, v]) => k + ' back to ' + show(v))
                .join(', ') +
              ')'
            : ''),
      )
      const body =
        'This will ' +
        lines.join('; ') +
        (plan.steps.length > 5 ? '; and ' + (plan.steps.length - 5) + ' more' : '') +
        '. Attachments are not restored.'
      if (
        !(await ask({
          title: plan.steps.length > 1 ? 'Undo this batch?' : 'Undo this change?',
          body,
          confirm: 'Undo',
          danger: true,
        }))
      )
        return
      await json(base + '/rollback', 'POST', { ...target, confirmation: plan.confirmation })
      setDone('Change undone.')
      await reload()
      onUndone?.()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const batchSize = (b?: string) => events.filter((x) => x.batch === b && ROW.includes(x.operation)).length
  return (
    <div className="sr-stack">
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="ok">{done}</Notice>}
      <div className="sr-actions is-start">
        <button type="button" className="btn" onClick={() => void reload()}>
          Refresh history
        </button>
      </div>
      {!events.length && <p className="muted">No history yet.</p>}
      {events.map((e) => (
        <Entry key={e.id} e={e}>
          {undo && ROW.includes(e.operation) && (
            <div className="sr-actions is-start">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void rollback({ mode: 'event', event_id: e.id })}
              >
                Undo this change
              </button>
              {e.batch && batchSize(e.batch) > 1 && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void rollback({ mode: 'batch', batch: e.batch! })}
                >
                  Undo whole batch
                </button>
              )}
            </div>
          )}
        </Entry>
      ))}
      {loadMore && (
        <div className="sr-actions is-start">
          <button type="button" className="btn" onClick={() => void loadMore()}>
            Load older
          </button>
        </div>
      )}
    </div>
  )
}

export function ActivityPage() {
  const [filter, setFilter] = useState(''),
    [applied, setApplied] = useState('')
  const { events, error, loadMore } = useEvents('/activity?operation=' + encodeURIComponent(applied))
  return (
    <>
      <PageHeader title="Activity" lead="Newest first. Open a table's History tab to undo a row change." />
      <section className="panel sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        <form
          className="sr-toolbar"
          onSubmit={(e) => {
            e.preventDefault()
            setApplied(filter.trim())
          }}
        >
          <div className="sr-toolbar-group">
            <input
              type="search"
              aria-label="Operation filter"
              placeholder="Filter by operation, e.g. row_updated"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button className="btn">Apply filter</button>
          </div>
        </form>
        {!events.length && <p className="muted">Nothing to show.</p>}
        {events.map((e) => (
          <Entry key={e.id} e={e}>
            {e.kind && (
              <p>
                <Link to={'/resources/' + e.kind + '/' + e.resource}>Open {e.resource_name}</Link>
              </p>
            )}
          </Entry>
        ))}
        {loadMore && (
          <div className="sr-actions is-start">
            <button type="button" className="btn" onClick={() => void loadMore()}>
              Load older
            </button>
          </div>
        )}
      </section>
    </>
  )
}
