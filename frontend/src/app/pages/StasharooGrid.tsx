import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, KeyboardEvent, ReactNode } from 'react'
import { Notice } from '../../core/ui/Parts'
import { json } from './api'
import { ask, SortIcon } from './ui'
import { ColumnDialog, DeleteColumnDialog } from './StasharooForms'
export type Column = {
  id: string
  key: string
  type: string
  label: string
  required: boolean
  unique: boolean
  indexed?: boolean
  generated?: string
  values?: string[]
  min?: number
  max?: number
  default?: unknown
  max_size?: number
  max_files?: number
  mime_types?: string[]
}
export type GridRow = Record<string, unknown> & { id: string; _revision: number }
type CellPosition = { row: number; col: number }
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function display(v: unknown): string {
  return v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v)
}
export function decode(c: Column, v: string): unknown {
  if (c.type === 'integer' || c.type === 'decimal') {
    if (!v.trim()) {
      if (c.required) throw Error('Required number')
      return 0
    }
    const n = Number(v)
    if (!Number.isFinite(n) || (c.type === 'integer' && !Number.isSafeInteger(n))) throw Error('Invalid ' + c.type)
    if ((c.min !== undefined && n < c.min) || (c.max !== undefined && n > c.max)) throw Error('Outside allowed range')
    return n
  }
  if (c.type === 'boolean') {
    if (!['true', 'false', '1', '0'].includes(v.toLowerCase())) throw Error('Use true or false')
    return ['true', '1'].includes(v.toLowerCase())
  }
  if (c.type === 'json' || c.type === 'multiple_select') {
    const value = v.trim() ? JSON.parse(v) : c.type === 'multiple_select' ? [] : null
    if (c.type === 'multiple_select' && (!Array.isArray(value) || value.some((x) => !c.values?.includes(x))))
      throw Error('Invalid selection')
    return value
  }
  if (c.required && !v) throw Error('Required value')
  if (c.type === 'single_select' && v && !c.values?.includes(v)) throw Error('Invalid selection')
  if (
    ['text', 'long_text'].includes(c.type) &&
    ((c.min !== undefined && v.length < c.min) || (c.max !== undefined && v.length > c.max))
  )
    throw Error('Outside allowed length')
  return v
}
export function parseTSV(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false
  const push = () => {
    row.push(cell)
    cell = ''
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"' && !cell) {
      quoted = true
      continue
    }
    if (ch === '\t') {
      push()
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      push()
      rows.push(row)
      row = []
      continue
    }
    cell += ch
  }
  if (quoted) throw Error('Unclosed quoted cell')
  if (cell || row.length || !rows.length) {
    push()
    rows.push(row)
  }
  if (rows.length > 500 || rows.some((r) => r.length > 100)) throw Error('Paste exceeds batch limit')
  return rows
}
function tsv(v: unknown) {
  const s = display(v)
  return /[\t\r\n"]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
}
export function TypedInput({
  column,
  value,
  onChange,
  disabled = false,
}: {
  column: Column
  value: unknown
  onChange: (v: string) => void
  disabled?: boolean
}) {
  const s = display(value),
    common = { disabled, 'aria-label': column.label, 'data-grid-input': true }
  if (column.type === 'boolean')
    return (
      <select {...common} value={s === 'true' ? 'true' : 'false'} onChange={(e) => onChange(e.target.value)}>
        <option value="false">False</option>
        <option value="true">True</option>
      </select>
    )
  if (column.type === 'single_select')
    return (
      <select {...common} value={s} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {column.values?.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    )
  if (column.type === 'multiple_select')
    return (
      <select
        {...common}
        multiple
        size={Math.min(4, Math.max(2, column.values?.length || 2))}
        value={(() => {
          try {
            return JSON.parse(s || '[]') as string[]
          } catch {
            return []
          }
        })()}
        onChange={(e) => onChange(JSON.stringify(Array.from(e.target.selectedOptions, (o) => o.value)))}
      >
        {column.values?.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    )
  if (column.type === 'long_text' || column.type === 'json')
    return <textarea {...common} rows={1} value={s} onChange={(e) => onChange(e.target.value)} />
  return (
    <input
      {...common}
      value={s}
      type={
        column.type === 'date' ? 'date' : column.type === 'email' ? 'email' : column.type === 'url' ? 'url' : 'text'
      }
      inputMode={['integer', 'decimal'].includes(column.type) ? 'decimal' : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}
function EditableCell({
  c,
  row,
  editable,
  save,
  error,
}: {
  c: Column
  row: GridRow
  editable: boolean
  save: (value: unknown) => Promise<boolean>
  error: (message: string) => void
}) {
  const [value, setValue] = useState(display(row[c.key])),
    [invalid, setInvalid] = useState(false)
  const initial = display(row[c.key]),
    cancel = useRef(false)
  useEffect(() => {
    setValue(initial)
    setInvalid(false)
  }, [initial, row._revision])
  async function commit() {
    if (cancel.current) {
      cancel.current = false
      return
    }
    if (!editable || value === initial) return
    try {
      const v = decode(c, value)
      setInvalid(!(await save(v)))
    } catch (e) {
      setInvalid(true)
      error(message(e))
    }
  }
  if (!editable || c.generated) return <span className="sr-cell-text">{initial}</span>
  return (
    <div
      className={invalid ? 'sr-invalid' : undefined}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) void commit()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          cancel.current = true
          setValue(initial)
          setInvalid(false)
          e.stopPropagation()
          ;(e.target as HTMLElement).blur()
        }
      }}
    >
      <TypedInput column={c} value={value} onChange={setValue} />
    </div>
  )
}
type Props = {
  base: string
  columns: Column[]
  permissions: string[]
  attachment: (row: GridRow, column: Column, reload: () => Promise<void>, error: (s: string) => void) => ReactNode
  history: (row: GridRow) => void
  reloadSchema?: () => Promise<void>
}
export type MenuItem = { label: string; run: () => void; disabled?: boolean; danger?: boolean }
export type MenuState = { x: number; y: number; label: string; items: MenuItem[][] }
export function DataGrid({ base, columns, permissions, attachment, history, reloadSchema }: Props) {
  const [data, setData] = useState<GridRow[]>([]),
    [total, setTotal] = useState(0),
    [more, setMore] = useState(false),
    [page, setPage] = useState(1),
    [sort, setSort] = useState('id'),
    [filter, setFilter] = useState(''),
    [filterField, setFilterField] = useState(''),
    [filterOp, setFilterOp] = useState('eq'),
    [filterValue, setFilterValue] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<string[]>([]),
    [anchor, setAnchor] = useState<CellPosition | null>(null),
    [focus, setFocus] = useState<CellPosition | null>(null),
    [widths, setWidths] = useState<Record<string, number>>({}),
    [order, setOrder] = useState<string[]>([]),
    [draft, setDraft] = useState<Record<string, string>>({}),
    [adding, setAdding] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null),
    [colDialog, setColDialog] = useState<{
      kind: 'add' | 'edit' | 'delete'
      column?: Column
      insertAt?: number
    } | null>(null)
  const grid = useRef<HTMLTableElement>(null),
    sequence = useRef(0),
    lock = useRef(false),
    drag = useRef<string | null>(null)
  const visible = [
    ...order.filter((id) => columns.some((c) => c.id === id)),
    ...columns.filter((c) => !order.includes(c.id)).map((c) => c.id),
  ].map((id) => columns.find((c) => c.id === id)!)
  const canUpdate = permissions.includes('update'),
    canCreate = permissions.includes('create')
  const reload = useCallback(async () => {
    const n = ++sequence.current
    setLoading(true)
    try {
      const r = await json<{ rows: GridRow[]; total: number; has_more: boolean }>(
        base + '/rows?' + new URLSearchParams({ page: String(page), sort, filter, limit: '100' }),
      )
      if (n === sequence.current) {
        setData(r.rows)
        setTotal(r.total)
        setMore(r.has_more)
        setSelected([])
        setAnchor(null)
        setFocus(null)
      }
    } catch (e) {
      if (n === sequence.current) setError(message(e))
    } finally {
      if (n === sequence.current) setLoading(false)
    }
  }, [base, page, sort, filter])
  useEffect(() => {
    void reload()
    return () => {
      sequence.current++
    }
  }, [reload])
  useEffect(() => {
    setDraft({})
    setAdding(false)
    setOrder([])
    setWidths({})
  }, [base])
  async function mutate(fn: () => Promise<unknown>, refresh = true) {
    if (lock.current) {
      setError('Another change is being saved. Retry this cell after it completes.')
      return false
    }
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
      if (refresh) await reload()
      return true
    } catch (e) {
      setError(message(e))
      return false
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const save = (r: GridRow, c: Column, value: unknown) =>
    mutate(async () => {
      const result = await json<GridRow>(base + '/rows/' + r.id, 'PATCH', { [c.key]: value, _revision: r._revision })
      setData((old) => old.map((x) => (x.id === r.id ? result : x)))
    }, false)
  function focusCell(row: number, col: number, extend = false) {
    if (!visible.length || !data.length) return
    row = Math.max(0, Math.min(data.length - 1, row))
    col = Math.max(0, Math.min(visible.length - 1, col))
    const p = { row, col }
    setFocus(p)
    if (!extend) setAnchor(p)
    grid.current?.querySelector<HTMLElement>('[data-cell="' + row + ':' + col + '"]')?.focus()
  }
  function range() {
    if (!anchor || !focus) return null
    return {
      top: Math.min(anchor.row, focus.row),
      bottom: Math.max(anchor.row, focus.row),
      left: Math.min(anchor.col, focus.col),
      right: Math.max(anchor.col, focus.col),
    }
  }
  function selectedCell(i: number, j: number) {
    const r = range()
    return r && i >= r.top && i <= r.bottom && j >= r.left && j <= r.right
  }
  function key(e: KeyboardEvent<HTMLTableCellElement>, i: number, j: number) {
    if (e.target !== e.currentTarget) {
      if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault()
        ;(e.target as HTMLElement).blur()
        focusCell(i + 1, j)
      }
      return
    }
    const offsets: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      Tab: [0, e.shiftKey ? -1 : 1],
      Enter: [1, 0],
    }
    if (e.key === 'F2') {
      e.preventDefault()
      e.currentTarget.querySelector<HTMLElement>('[data-grid-input]')?.focus()
      return
    }
    const d = offsets[e.key]
    if (d) {
      if (e.key === 'Tab' && (j + d[1] < 0 || j + d[1] >= visible.length)) {
        const next = i + (e.shiftKey ? -1 : 1)
        if (next < 0 || next >= data.length) return
        e.preventDefault()
        focusCell(next, e.shiftKey ? visible.length - 1 : 0)
        return
      }
      e.preventDefault()
      focusCell(i + d[0], j + d[1], e.shiftKey && e.key !== 'Tab')
    }
  }
  function copy(e: ClipboardEvent<HTMLTableElement>) {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    )
      return
    const r = range()
    if (!r) return
    e.preventDefault()
    e.clipboardData.setData(
      'text/plain',
      data
        .slice(r.top, r.bottom + 1)
        .map((row) =>
          visible
            .slice(r.left, r.right + 1)
            .map((c) => tsv(row[c.key]))
            .join('\t'),
        )
        .join('\r\n'),
    )
  }
  function paste(e: ClipboardEvent<HTMLTableCellElement>, i: number, j: number) {
    const t = e.clipboardData.getData('text/plain')
    if (e.target !== e.currentTarget && !/[\t\r\n]/.test(t)) return
    e.preventDefault()
    void pasteText(t, i, j)
  }
  async function pasteText(t: string, i: number, j: number) {
    if (!canUpdate || lock.current) return
    try {
      const cells = parseTSV(t)
      const operations = cells.map((values, offset) => {
        const r = data[i + offset]
        if (!r) throw Error('Paste exceeds loaded rows')
        const patch: Record<string, unknown> = { _revision: r._revision }
        values.forEach((v, k) => {
          const c = visible[j + k]
          if (!c || c.generated || c.type === 'file') throw Error('Paste includes a non-editable column')
          try {
            patch[c.key] = decode(c, v)
          } catch (err) {
            throw Error('Row ' + (i + offset + 1) + ', ' + c.label + ': ' + message(err))
          }
        })
        return { operation: 'update', id: r.id, data: patch }
      })
      await mutate(() => json(base + '/rows/bulk', 'POST', { operations }))
    } catch (e) {
      setError(message(e))
    }
  }
  function resize(e: React.PointerEvent<HTMLButtonElement>, c: Column) {
    e.preventDefault()
    e.stopPropagation()
    const start = e.clientX,
      w = widths[c.id] || 180,
      target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) =>
      setWidths((old) => ({ ...old, [c.id]: Math.max(90, Math.min(700, w + ev.clientX - start)) }))
    const end = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
  }
  function reorder(from: string, to: string) {
    const ids = visible.map((c) => c.id).filter((id) => id !== from),
      at = ids.indexOf(to)
    ids.splice(at < 0 ? ids.length : at, 0, from)
    setOrder(ids)
  }
  async function add() {
    try {
      const payload = Object.fromEntries(
        columns
          .filter((c) => !c.generated && c.type !== 'file' && Object.hasOwn(draft, c.key))
          .map((c) => [c.key, decode(c, draft[c.key])]),
      )
      if (await mutate(() => json(base + '/rows', 'POST', payload))) {
        setDraft({})
        setAdding(false)
      }
    } catch (e) {
      setError(message(e))
    }
  }
  const opLabels: Record<string, string> = {
    eq: 'is',
    ne: 'is not',
    contains: 'contains',
    starts_with: 'starts with',
    gt: 'greater than',
    ge: 'at least',
    lt: 'less than',
    le: 'at most',
  }
  const sortDir = (c: Column) => (sort === c.key ? 'asc' : sort === '-' + c.key ? 'desc' : '')
  const moveColumn = (c: Column, delta: number) => {
    const ids = visible.map((x) => x.id),
      i = ids.indexOf(c.id),
      j = i + delta
    if (j < 0 || j >= ids.length) return
    ids.splice(i, 1)
    ids.splice(j, 0, c.id)
    setOrder(ids)
  }
  const sortable = (c: Column) => !['file', 'json', 'multiple_select'].includes(c.type)
  const filterable = columns.filter((c) => sortable(c))

  async function deleteRows(rows: GridRow[]) {
    if (!rows.length) return
    if (
      await ask({
        title: 'Delete ' + rows.length + (rows.length === 1 ? ' row?' : ' rows?'),
        body: 'This removes them from the table. Attachments cannot be recovered from history.',
        confirm: 'Delete',
        danger: true,
      })
    )
      void mutate(() =>
        json(base + '/rows/bulk', 'POST', {
          operations: rows.map((r) => ({ operation: 'delete', id: r.id, data: { _revision: r._revision } })),
        }),
      )
  }
  function duplicateRow(r: GridRow) {
    void mutate(() =>
      json(
        base + '/rows',
        'POST',
        Object.fromEntries(
          columns
            .filter((c) => !c.generated && c.type !== 'file' && r[c.key] !== undefined && r[c.key] !== null)
            .map((c) => [c.key, r[c.key]]),
        ),
      ),
    )
  }
  function copyRange() {
    const r = range()
    if (!r) return
    void navigator.clipboard
      ?.writeText(
        data
          .slice(r.top, r.bottom + 1)
          .map((row) =>
            visible
              .slice(r.left, r.right + 1)
              .map((c) => tsv(row[c.key]))
              .join('\t'),
          )
          .join('\r\n'),
      )
      .catch(() => setError('Clipboard access was denied by the browser.'))
  }
  function pasteClipboard(i: number, j: number) {
    if (!navigator.clipboard?.readText) {
      setError('Clipboard access is unavailable. Use Ctrl+V on the cell.')
      return
    }
    navigator.clipboard
      .readText()
      .then((t) => pasteText(t, i, j))
      .catch(() => setError('Clipboard access was denied by the browser. Use Ctrl+V on the cell.'))
  }
  const canStructure = permissions.includes('manage_structure') && !!reloadSchema
  function openMenu(e: React.MouseEvent, label: string, items: MenuItem[][]) {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    )
      return
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, label, items: items.filter((g) => g.length) })
  }
  function columnMenu(e: React.MouseEvent, c: Column, j: number) {
    const at = columns.findIndex((x) => x.id === c.id)
    openMenu(e, c.label + ' column', [
      sortable(c)
        ? [
            {
              label: 'Sort ascending',
              run: () => {
                setSort(c.key)
                setPage(1)
              },
            },
            {
              label: 'Sort descending',
              run: () => {
                setSort('-' + c.key)
                setPage(1)
              },
            },
          ]
        : [],
      [
        { label: 'Move left', disabled: j === 0, run: () => moveColumn(c, -1) },
        { label: 'Move right', disabled: j === visible.length - 1, run: () => moveColumn(c, 1) },
      ],
      canStructure
        ? [
            { label: 'Insert column left', run: () => setColDialog({ kind: 'add', insertAt: at }) },
            { label: 'Insert column right', run: () => setColDialog({ kind: 'add', insertAt: at + 1 }) },
            { label: 'Edit column…', run: () => setColDialog({ kind: 'edit', column: c }) },
            { label: 'Delete column…', danger: true, run: () => setColDialog({ kind: 'delete', column: c }) },
          ]
        : [],
    ])
  }
  function rowMenu(e: React.MouseEvent, r: GridRow, i: number, j: number | null) {
    if (j !== null && !selectedCell(i, j)) focusCell(i, j)
    const targets = selected.includes(r.id) ? data.filter((x) => selected.includes(x.id)) : [r]
    openMenu(e, 'Row ' + ((page - 1) * 100 + i + 1), [
      j !== null
        ? [
            { label: 'Copy', run: copyRange },
            { label: 'Paste', disabled: !canUpdate || busy, run: () => pasteClipboard(i, j) },
          ]
        : [],
      [
        ...(canCreate
          ? [
              { label: 'Add row…', run: () => setAdding(true) },
              { label: 'Duplicate row', disabled: busy, run: () => duplicateRow(r) },
            ]
          : []),
        { label: 'Open row history', run: () => history(r) },
      ],
      permissions.includes('delete')
        ? [
            {
              label: targets.length > 1 ? 'Delete ' + targets.length + ' rows…' : 'Delete row…',
              danger: true,
              disabled: busy,
              run: () => void deleteRows(targets),
            },
          ]
        : [],
    ])
  }
  const hintId = 'sr-grid-hint-' + base.replace(/\W/g, '')
  return (
    <section className="sr-stack" aria-busy={busy || loading}>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="sr-toolbar">
        <form
          className="sr-toolbar-group"
          onSubmit={(e) => {
            e.preventDefault()
            setPage(1)
            setFilter(filterField ? filterField + '.' + filterOp + '.' + filterValue : '')
          }}
        >
          <select aria-label="Filter column" value={filterField} onChange={(e) => setFilterField(e.target.value)}>
            <option value="">All rows</option>
            {filterable.map((c) => (
              <option key={c.id} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
          {filterField && (
            <>
              <select aria-label="Filter operator" value={filterOp} onChange={(e) => setFilterOp(e.target.value)}>
                {Object.keys(opLabels).map((op) => (
                  <option key={op} value={op}>
                    {opLabels[op]}
                  </option>
                ))}
              </select>
              <input
                aria-label="Filter value"
                placeholder="Value"
                value={filterValue}
                onChange={(e) => setFilterValue(e.target.value)}
              />
              <button className="btn" disabled={busy}>
                Apply filter
              </button>
            </>
          )}
          {filter && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setFilter('')
                setFilterField('')
                setFilterValue('')
                setPage(1)
              }}
            >
              Clear filter
            </button>
          )}
        </form>
        <div className="sr-toolbar-group is-end">
          {permissions.includes('delete') && (
            <button
              className="btn btn-danger"
              disabled={busy || !selected.length}
              onClick={() => void deleteRows(data.filter((r) => selected.includes(r.id)))}
            >
              Delete {selected.length || ''} selected
            </button>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              setOrder([])
              setWidths({})
            }}
          >
            Reset columns
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void reload()}>
            Refresh
          </button>
          {canCreate && (
            <button
              className="btn btn-primary"
              disabled={busy}
              aria-expanded={adding}
              onClick={() => setAdding((v) => !v)}
            >
              Add row
            </button>
          )}
        </div>
      </div>
      {adding && (
        <form
          className="sr-form"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <h3>New row</h3>
          {columns
            .filter((c) => !c.generated && c.type !== 'file')
            .map((c, n) => (
              <label key={c.id} className={n === 0 ? 'sr-primary' : ''}>
                {c.label}
                {c.required ? ' (required)' : ''}
                <TypedInput
                  column={c}
                  value={draft[c.key] ?? display(c.default)}
                  onChange={(v) => setDraft((old) => ({ ...old, [c.key]: v }))}
                />
              </label>
            ))}
          {columns.some((c) => c.type === 'file') && (
            <p className="muted">Attachments are added after the row is saved.</p>
          )}
          <div className="sr-actions">
            <button type="button" className="btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy}>
              Save row
            </button>
          </div>
        </form>
      )}
      <div className="sr-sheet">
        <div className="sr-sheet-scroll">
          <table ref={grid} role="grid" aria-label="Table data" aria-describedby={hintId} onCopy={copy}>
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: 56 }} />
              {visible.map((c) => (
                <col key={c.id} style={{ width: widths[c.id] || 180 }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="sr-corner sr-check-col" scope="col">
                  <input
                    aria-label="Select all loaded rows"
                    type="checkbox"
                    checked={data.length > 0 && selected.length === data.length}
                    onChange={(e) => setSelected(e.target.checked ? data.map((r) => r.id) : [])}
                  />
                </th>
                <th className="sr-corner sr-row-col" scope="col">
                  <span
                    className="sr-sr-only"
                    style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}
                  >
                    Row and history
                  </span>
                  <span aria-hidden="true">#</span>
                </th>
                {visible.map((c) => (
                  <th
                    key={c.id}
                    scope="col"
                    draggable
                    onContextMenu={(e) =>
                      columnMenu(
                        e,
                        c,
                        visible.findIndex((x) => x.id === c.id),
                      )
                    }
                    className={['integer', 'decimal'].includes(c.type) ? 'is-num' : ''}
                    aria-sort={sortDir(c) === 'asc' ? 'ascending' : sortDir(c) === 'desc' ? 'descending' : undefined}
                    onDragStart={() => {
                      drag.current = c.id
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      if (drag.current && drag.current !== c.id) reorder(drag.current, c.id)
                      drag.current = null
                    }}
                  >
                    <button
                      type="button"
                      className="sr-th-btn"
                      disabled={!sortable(c)}
                      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                      title={sortable(c) ? 'Sort by ' + c.label + '. Alt+Arrow moves this column.' : c.label}
                      onClick={() => {
                        setSort(sort === c.key ? '-' + c.key : c.key)
                        setPage(1)
                      }}
                      onKeyDown={(e) => {
                        if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                          e.preventDefault()
                          moveColumn(c, e.key === 'ArrowLeft' ? -1 : 1)
                          requestAnimationFrame(() =>
                            grid.current
                              ?.querySelector<HTMLElement>(
                                'th:nth-child(' +
                                  (visible.findIndex((x) => x.id === c.id) + 3 + (e.key === 'ArrowLeft' ? -1 : 1)) +
                                  ') .sr-th-btn',
                              )
                              ?.focus(),
                          )
                        }
                      }}
                    >
                      <span>
                        {c.label}
                        {c.required ? ' *' : ''}
                      </span>
                      {sortable(c) && <SortIcon dir={sortDir(c)} />}
                    </button>
                    <button
                      type="button"
                      className="sr-resize"
                      aria-label={'Resize ' + c.label + ' column'}
                      onPointerDown={(e) => resize(e, c)}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                          e.preventDefault()
                          setWidths((old) => ({
                            ...old,
                            [c.id]: Math.max(
                              90,
                              Math.min(700, (old[c.id] || 180) + (e.key === 'ArrowLeft' ? -20 : 20)),
                            ),
                          }))
                        }
                      }}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((r, i) => (
                <tr
                  key={r.id}
                  aria-selected={selected.includes(r.id) || undefined}
                  onContextMenu={(e) => rowMenu(e, r, i, null)}
                >
                  <td className="sr-gutter sr-check-col">
                    <input
                      type="checkbox"
                      aria-label={'Select row ' + ((page - 1) * 100 + i + 1)}
                      checked={selected.includes(r.id)}
                      onChange={(e) =>
                        setSelected((old) => (e.target.checked ? [...old, r.id] : old.filter((x) => x !== r.id)))
                      }
                    />
                  </td>
                  <td className="sr-gutter sr-row-col">
                    <button
                      className="sr-rowno"
                      title="Open row history"
                      aria-label={'Row ' + ((page - 1) * 100 + i + 1) + ' history'}
                      onClick={() => history(r)}
                    >
                      {(page - 1) * 100 + i + 1}
                    </button>
                  </td>
                  {visible.map((c, j) => (
                    <td
                      data-cell={i + ':' + j}
                      data-type={c.type}
                      tabIndex={(focus?.row === i && focus.col === j) || (!focus && i === 0 && j === 0) ? 0 : -1}
                      className={selectedCell(i, j) ? 'sr-selected' : ''}
                      key={c.id}
                      onClick={(e) => {
                        if (e.target === e.currentTarget) focusCell(i, j, e.shiftKey)
                      }}
                      onFocus={(e) => {
                        if (e.target !== e.currentTarget) {
                          setAnchor({ row: i, col: j })
                          setFocus({ row: i, col: j })
                        }
                      }}
                      onContextMenu={(e) => {
                        e.stopPropagation()
                        rowMenu(e, r, i, j)
                      }}
                      onKeyDown={(e) => key(e, i, j)}
                      onPaste={(e) => void paste(e, i, j)}
                    >
                      {c.type === 'file' ? (
                        attachment(r, c, reload, setError)
                      ) : (
                        <EditableCell
                          c={c}
                          row={r}
                          editable={canUpdate}
                          save={(value) => save(r, c, value)}
                          error={setError}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!data.length && !loading && (
            <p className="sr-empty-sheet">{filter ? 'No rows match this filter.' : 'This table has no rows yet.'}</p>
          )}
        </div>
        <div className="sr-statusbar">
          <span>
            <b>{total.toLocaleString()}</b> {total === 1 ? 'row' : 'rows'}
            {selected.length > 0 && (
              <>
                {' '}
                · <b>{selected.length}</b> selected
              </>
            )}
            {loading && ' · Loading…'}
          </span>
          <div className="sr-line">
            <button className="sr-act" disabled={page === 1 || busy} onClick={() => setPage((p) => p - 1)}>
              Previous
            </button>
            <span>Page {page}</span>
            <button className="sr-act" disabled={!more || busy} onClick={() => setPage((p) => p + 1)}>
              Next
            </button>
          </div>
        </div>
      </div>
      <p id={hintId} className="sr-hint">
        <kbd>Arrows</kbd> move, <kbd>Shift</kbd>+arrows select, <kbd>F2</kbd> edits, <kbd>Ctrl/Cmd C</kbd> copies, paste
        a block to update many cells at once. <kbd>Alt</kbd>+<kbd>←/→</kbd> on a header moves the column.
      </p>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {colDialog?.kind === 'delete' && colDialog.column && (
        <DeleteColumnDialog
          base={base}
          column={colDialog.column}
          onClose={() => setColDialog(null)}
          onSaved={async () => {
            setOrder([])
            await reloadSchema?.()
            await reload()
          }}
        />
      )}
      {(colDialog?.kind === 'add' || colDialog?.kind === 'edit') && (
        <ColumnDialog
          base={base}
          columns={columns}
          column={colDialog.column}
          insertAt={colDialog.insertAt}
          onClose={() => setColDialog(null)}
          onSaved={async (note) => {
            setOrder([])
            await reloadSchema?.()
            await reload()
            if (note) setError(note)
          }}
        />
      )}
    </section>
  )
}

export function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null),
    [pos, setPos] = useState({ left: menu.x, top: menu.y })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4)),
    })
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [menu])
  useEffect(() => {
    const away = (e: Event) => {
        if (!ref.current?.contains(e.target as Node)) onClose()
      },
      esc = (e: globalThis.KeyboardEvent) => {
        if (e.key === 'Escape') onClose()
      }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', esc)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    document.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      document.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])
  function nav(e: KeyboardEvent<HTMLDivElement>) {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')],
      at = items.indexOf(document.activeElement as HTMLElement)
    const go = (n: number) => {
      e.preventDefault()
      items[(n + items.length) % items.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(items.length - 1)
    else if (e.key === 'Tab') e.preventDefault()
  }
  return (
    <div
      ref={ref}
      className="sr-menu"
      role="menu"
      aria-label={menu.label}
      style={pos}
      onKeyDown={nav}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((g, n) => (
        <div key={n} role="group" className="sr-menu-group">
          {g.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              className={it.danger ? 'is-danger' : undefined}
              onClick={() => {
                onClose()
                it.run()
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
