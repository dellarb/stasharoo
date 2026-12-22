import { useEffect, useRef, useState } from 'react'
import { Notice } from '../../core/ui/Parts'
import { json } from './api'
import { AutoId } from './AutoId'
import { keyify } from './slug'
import type { Column } from './StasharooGrid'
import { decode } from './StasharooGrid'
type Obj = Record<string, unknown>
const types = [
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
  'file',
]
export const permissionNames: Record<string, string> = {
  read: 'Read',
  create: 'Create rows / files',
  update: 'Update rows / files',
  delete: 'Delete rows / files',
  manage_structure: 'Manage structure',
  control_access: 'Control access',
  delete_resource: 'Delete resource',
}
export const allPermissions = Object.keys(permissionNames)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
function lines(s: string) {
  return [
    ...new Set(
      s
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
}
export function localDate(s: string) {
  if (!s) return ''
  const d = new Date(s)
  return Number.isFinite(d.getTime())
    ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : ''
}
export function Checkbox({
  checked,
  onChange,
  children,
  disabled = false,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  children: React.ReactNode
  disabled?: boolean
}) {
  return (
    <label className="sr-check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  )
}
export function PermissionPicker({
  value,
  onChange,
  allowed = allPermissions,
  presets = true,
}: {
  value: string[]
  onChange: (v: string[]) => void
  allowed?: string[]
  presets?: boolean
}) {
  const preset = (p: string[]) => onChange(p.filter((x) => allowed.includes(x)))
  return (
    <fieldset className="sr-fieldset">
      <legend>Permissions</legend>
      {presets && (
        <div className="sr-line" role="group" aria-label="Permission presets">
          <span className="muted small">Preset</span>
          <button type="button" className="sr-act" onClick={() => preset(['read'])}>
            Viewer
          </button>
          <button type="button" className="sr-act" onClick={() => preset(['read', 'create', 'update', 'delete'])}>
            Editor
          </button>
          <button
            type="button"
            className="sr-act"
            onClick={() => preset(allPermissions.filter((p) => p !== 'delete_resource'))}
          >
            Manager
          </button>
          <button type="button" className="sr-act" onClick={() => preset([])}>
            Clear
          </button>
        </div>
      )}
      <div className="sr-perms">
        {allowed.map((p) => (
          <Checkbox
            key={p}
            checked={value.includes(p)}
            onChange={(v) => onChange(v ? [...value, p] : value.filter((x) => x !== p))}
          >
            {permissionNames[p] || p}
          </Checkbox>
        ))}
      </div>
    </fieldset>
  )
}
type FormColumn = {
  key: string
  label: string
  type: string
  required: boolean
  unique: boolean
  indexed: boolean
  generated: string
  values: string
  min: string
  max: string
  hasDefault: boolean
  defaultValue: string
  maxSize: string
  maxFiles: string
  mimeTypes: string
}
function fromColumn(c?: Column): FormColumn {
  return {
    key: c?.key || '',
    label: c?.label || '',
    type: c?.type || 'text',
    required: c?.required || false,
    unique: c?.unique || false,
    indexed: c?.indexed || false,
    generated: c?.generated || '',
    values: c?.values?.join('\n') || '',
    min: c?.min === undefined ? '' : String(c.min),
    max: c?.max === undefined ? '' : String(c.max),
    hasDefault: !!c && Object.hasOwn(c, 'default'),
    defaultValue: c?.default === undefined ? '' : typeof c.default === 'string' ? c.default : JSON.stringify(c.default),
    maxSize: String(c?.max_size || 5242880),
    maxFiles: String(c?.max_files || 1),
    mimeTypes: c?.mime_types?.join('\n') || '',
  }
}
export async function movePlan(base: string, c: Column, position: number) {
  const plan = await json<Obj>(base + '/schema/preview', 'POST', {
    operation: 'update',
    field: c.id,
    changes: { position },
  })
  await json(base + '/columns/' + c.id, 'PATCH', { changes: { position }, confirmation: plan.confirmation })
}
type DialogProps = {
  base: string
  columns: Column[]
  onClose: () => void
  onSaved: (note?: string) => Promise<void> | void
}
export function ColumnDialog({
  base,
  columns,
  column,
  insertAt,
  onClose,
  onSaved,
}: DialogProps & { column?: Column; insertAt?: number }) {
  const editing = column || null,
    ref = useRef<HTMLDialogElement>(null),
    [form, setForm] = useState<FormColumn>(fromColumn(column)),
    [customKey, setCustomKey] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  const done = () => ref.current?.close()
  const [preview, setPreview] = useState<{ id: string; changes: Obj; plan: Obj } | null>(null)
  const numeric = ['integer', 'decimal'].includes(form.type),
    text = ['text', 'long_text'].includes(form.type),
    select = ['single_select', 'multiple_select'].includes(form.type),
    unique = ['text', 'long_text', 'integer', 'decimal', 'email', 'url', 'date', 'datetime'].includes(form.type)
  const patch = (v: Partial<FormColumn>) => {
    setForm((old) => ({ ...old, ...v }))
    setPreview(null)
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function payload() {
    const b: Obj = {
      label: form.label || form.key,
      type: form.type,
      required: form.required,
      unique: unique && form.unique,
      indexed: !['file', 'json', 'multiple_select'].includes(form.type) && form.indexed,
    }
    if (!editing && form.key) b.key = form.key
    if (form.generated) b.generated = form.generated
    if (select) b.values = lines(form.values)
    if (text || numeric) {
      if (form.min !== '') b.min = Number(form.min)
      if (form.max !== '') b.max = Number(form.max)
    }
    if (form.type === 'file') {
      b.max_size = Number(form.maxSize)
      b.max_files = Number(form.maxFiles)
      b.mime_types = lines(form.mimeTypes)
    }
    if (form.hasDefault && !form.generated && form.type !== 'file')
      b.default = decode(
        {
          ...form,
          id: '',
          values: lines(form.values),
          min: form.min === '' ? undefined : Number(form.min),
          max: form.max === '' ? undefined : Number(form.max),
          generated: form.generated || undefined,
        },
        form.defaultValue,
      )
    // Explicit clearing is only sent where the current server contract accepts it.
    if (editing) {
      for (const k of ['min', 'max', 'default'] as const) {
        if (Object.hasOwn(editing, k) && !Object.hasOwn(b, k))
          throw Error(
            'Removing an existing ' +
              k +
              ' is not supported by the current schema API. Set a replacement value instead.',
          )
      }
    }
    return b
  }
  async function plan(c: Column, changes: Obj) {
    const result = await json<Obj>(base + '/schema/preview', 'POST', { operation: 'update', field: c.id, changes })
    setPreview({ id: c.id, changes, plan: result })
  }
  async function save() {
    await run(async () => {
      const b = payload()
      if (editing) await plan(editing, b)
      else {
        const d = await json<Column>(base + '/columns', 'POST', b)
        let note = ''
        if (insertAt !== undefined) {
          try {
            await movePlan(base, d, insertAt)
          } catch (e) {
            note = 'Column "' + d.label + '" was added, but could not be positioned: ' + message(e)
          }
        }
        await onSaved(note)
        done()
      }
    })
  }
  async function apply() {
    if (!preview) return
    await run(async () => {
      await json(base + '/columns/' + preview.id, 'PATCH', {
        changes: preview.changes,
        confirmation: preview.plan.confirmation,
      })
      await onSaved()
      done()
    })
  }
  return (
    <dialog
      ref={ref}
      className="sr-dialog sr-dialog-wide"
      aria-label={editing ? 'Edit column' : 'New column'}
      onClose={onClose}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {preview ? (
        <div className="sr-stack sr-review" role="region" aria-label="Review schema change">
          <h2>Review schema change</h2>
          <p>
            Validate and apply proposed changes. Affected rows: {String(preview.plan.affected ?? 'unknown')} /{' '}
            {String(preview.plan.total ?? 'unknown')}
          </p>
          <details>
            <summary>Before and after definitions</summary>
            <pre>{JSON.stringify({ before: preview.plan.before, after: preview.plan.after }, null, 2)}</pre>
          </details>
          <div className="sr-actions">
            <button className="btn" onClick={() => setPreview(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => void apply()}>
              Confirm changes
            </button>
          </div>
        </div>
      ) : (
        <>
          <form
            className="sr-form"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <h2>{editing ? 'Edit column' : insertAt !== undefined ? 'Insert column' : 'New column'}</h2>
            <label className="sr-primary">
              Display label
              <input
                required={!editing}
                className="sr-autoid-name"
                value={form.label}
                onChange={(e) =>
                  patch(
                    editing || customKey
                      ? { label: e.target.value }
                      : { label: e.target.value, key: keyify(e.target.value, (k) => columns.some((c) => c.key === k)) },
                  )
                }
              />
            </label>
            <label>
              Type
              <select
                disabled={!!editing?.generated}
                value={form.type}
                onChange={(e) =>
                  patch({
                    type: e.target.value,
                    generated: '',
                    unique: false,
                    indexed: false,
                    min: '',
                    max: '',
                    hasDefault: false,
                  })
                }
              >
                {types.map((t) => (
                  <option key={t} value={t}>
                    {t.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            <AutoId
              label="API identifier"
              hint={
                editing
                  ? 'Permanent. Used as the field name in the API.'
                  : 'Field name in the API. Permanent once created.'
              }
              value={form.key}
              custom={customKey}
              readOnly={!!editing}
              pattern="[a-z][a-z0-9_]{0,47}"
              invalid={
                !editing && form.key && columns.some((c) => c.key === form.key) ? 'Already used by another column.' : ''
              }
              onChange={(v) => {
                if (v === '') {
                  setCustomKey(false)
                  patch({ key: keyify(form.label, (k) => columns.some((c) => c.key === k)) })
                } else {
                  setCustomKey(true)
                  patch({ key: v })
                }
              }}
              onReset={() => {
                setCustomKey(false)
                patch({ key: keyify(form.label, (k) => columns.some((c) => c.key === k)) })
              }}
            />
            {(select || text || numeric || form.type === 'file') && (
              <fieldset className="sr-group">
                <legend>
                  {select ? 'Choices' : form.type === 'file' ? 'Attachments' : text ? 'Length limits' : 'Value limits'}
                </legend>
                <div className="sr-group-body">
                  {select && (
                    <label className="sr-wide">
                      Allowed choices (one per line)
                      <textarea
                        required
                        rows={4}
                        value={form.values}
                        onChange={(e) => patch({ values: e.target.value })}
                      />
                    </label>
                  )}
                  {(text || numeric) && (
                    <>
                      <label>
                        {text ? 'Minimum length' : 'Minimum value'}
                        <input
                          type="number"
                          step={numeric ? 'any' : 1}
                          value={form.min}
                          onChange={(e) => patch({ min: e.target.value })}
                        />
                      </label>
                      <label>
                        {text ? 'Maximum length' : 'Maximum value'}
                        <input
                          type="number"
                          step={numeric ? 'any' : 1}
                          value={form.max}
                          onChange={(e) => patch({ max: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                  {form.type === 'file' && (
                    <>
                      <label>
                        Max bytes per file
                        <input
                          type="number"
                          min={1}
                          max={20971520}
                          value={form.maxSize}
                          onChange={(e) => patch({ maxSize: e.target.value })}
                        />
                      </label>
                      <label>
                        Max attachments
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={form.maxFiles}
                          onChange={(e) => patch({ maxFiles: e.target.value })}
                        />
                      </label>
                      <label className="sr-wide">
                        Allowed MIME types (one per line)
                        <textarea value={form.mimeTypes} onChange={(e) => patch({ mimeTypes: e.target.value })} />
                      </label>
                    </>
                  )}
                </div>
              </fieldset>
            )}
            <fieldset className="sr-group">
              <legend>Rules</legend>
              <div className="sr-group-body">
                <Checkbox checked={form.required} onChange={(v) => patch({ required: v })}>
                  Required
                </Checkbox>
                <Checkbox
                  checked={form.unique || !!form.generated}
                  disabled={!unique || !!form.generated}
                  onChange={(v) => patch({ unique: v })}
                >
                  Unique values
                </Checkbox>
                <Checkbox
                  checked={form.indexed}
                  disabled={['file', 'json', 'multiple_select'].includes(form.type)}
                  onChange={(v) => patch({ indexed: v })}
                >
                  Indexed for faster filtering
                </Checkbox>
              </div>
            </fieldset>
            {((!form.generated && form.type !== 'file') || form.type === 'integer' || form.type === 'text') && (
              <details className="sr-group">
                <summary>Advanced: defaults and generated values</summary>
                <div className="sr-group-body" style={{ marginTop: 8 }}>
                  <label>
                    Generated value
                    <select
                      disabled={!!editing}
                      value={form.generated}
                      onChange={(e) => patch({ generated: e.target.value, hasDefault: false })}
                    >
                      <option value="">None</option>
                      {form.type === 'integer' && <option value="increment">Auto-increment</option>}
                      {form.type === 'text' && <option value="uuid">UUIDv4</option>}
                    </select>
                  </label>
                  {!form.generated && form.type !== 'file' && (
                    <>
                      <Checkbox checked={form.hasDefault} onChange={(v) => patch({ hasDefault: v })}>
                        Use a static default
                      </Checkbox>
                      {form.hasDefault && (
                        <label className="sr-wide">
                          Default value
                          <textarea
                            value={form.defaultValue}
                            onChange={(e) => patch({ defaultValue: e.target.value })}
                          />
                        </label>
                      )}
                    </>
                  )}
                </div>
              </details>
            )}
            <div className="sr-actions">
              <button type="button" className="btn" onClick={done}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={busy}>
                {editing ? 'Preview changes' : 'Create column'}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  )
}
export function SchemaForm({
  base,
  columns,
  permissions,
  reload,
}: {
  base: string
  columns: Column[]
  permissions: string[]
  reload: () => Promise<void>
}) {
  const [dialog, setDialog] = useState<{ kind: 'add' | 'edit' | 'delete'; column?: Column } | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    allowed = permissions.includes('manage_structure')
  async function move(c: Column, to: number) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await movePlan(base, c, to)
      await reload()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const saved = async (note?: string) => {
    await reload()
    setError(note || '')
  }
  return (
    <section className="panel sr-stack">
      <div className="sr-toolbar">
        <h3 style={{ margin: 0 }}>Columns</h3>
        {allowed && (
          <button className="btn btn-primary" onClick={() => setDialog({ kind: 'add' })}>
            Add column
          </button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!!columns.length && (
        <div className="sr-list">
          {columns.map((c, i) => (
            <div className="sr-column-row" key={c.id}>
              <div>
                <strong>{c.label}</strong>
                <div className="sr-column-meta">
                  <code>{c.key}</code>
                  <span className="sr-pill">{c.type.replaceAll('_', ' ')}</span>
                  {c.required && <span className="sr-pill">required</span>}
                  {c.unique && <span className="sr-pill">unique</span>}
                  {c.generated && <span className="sr-pill">{c.generated}</span>}
                </div>
              </div>
              {allowed && (
                <div className="sr-row-actions">
                  <button className="sr-act" onClick={() => setDialog({ kind: 'edit', column: c })}>
                    Edit
                  </button>
                  <button
                    className="sr-act"
                    disabled={busy || i === 0}
                    aria-label={'Move ' + c.label + ' up'}
                    onClick={() => void move(c, i - 1)}
                  >
                    Move up
                  </button>
                  <button
                    className="sr-act"
                    disabled={busy || i === columns.length - 1}
                    aria-label={'Move ' + c.label + ' down'}
                    onClick={() => void move(c, i + 1)}
                  >
                    Move down
                  </button>
                  <button
                    className="sr-act is-danger"
                    disabled={busy}
                    onClick={() => setDialog({ kind: 'delete', column: c })}
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {dialog?.kind === 'delete' && dialog.column && (
        <DeleteColumnDialog base={base} column={dialog.column} onClose={() => setDialog(null)} onSaved={saved} />
      )}
      {(dialog?.kind === 'add' || dialog?.kind === 'edit') && (
        <ColumnDialog
          base={base}
          columns={columns}
          column={dialog.column}
          onClose={() => setDialog(null)}
          onSaved={saved}
        />
      )}
    </section>
  )
}
export function DeleteColumnDialog({
  base,
  column,
  onClose,
  onSaved,
}: Omit<DialogProps, 'columns'> & { column: Column }) {
  const ref = useRef<HTMLDialogElement>(null),
    [step, setStep] = useState<1 | 2>(1),
    [plan, setPlan] = useState<Obj | null>(null),
    [typed, setTyped] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  const done = () => ref.current?.close()
  async function review() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setPlan(await json<Obj>(base + '/schema/preview', 'POST', { operation: 'delete', field: column.id, changes: {} }))
      setStep(1)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void review()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function remove() {
    if (busy || !plan || typed !== column.key) return
    setBusy(true)
    setError('')
    try {
      await json(base + '/columns/' + column.id, 'DELETE', { changes: {}, confirmation: plan.confirmation })
      await onSaved()
      done()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <dialog ref={ref} className="sr-dialog" aria-labelledby="sr-del-col-t" onClose={onClose}>
      <h2 id="sr-del-col-t">Delete column “{column.label}”?</h2>
      {error && <Notice tone="error">{error}</Notice>}
      {step === 1 ? (
        <>
          <p>
            Step 1 of 2: review. This removes the column <code>{column.key}</code> and its data permanently. There is no
            schema rollback.
          </p>
          {plan && (
            <>
              <p>
                Rows with data in this column: <b>{String(plan.affected ?? 'unknown')}</b> of{' '}
                {String(plan.total ?? 'unknown')}.
              </p>
              <details>
                <summary>Column definition</summary>
                <pre>{JSON.stringify(plan.before, null, 2)}</pre>
              </details>
            </>
          )}
          {!plan && !error && <p className="muted">Checking affected rows…</p>}
          <div className="sr-actions">
            <button type="button" className="btn" onClick={done}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger-solid" disabled={!plan || busy} onClick={() => setStep(2)}>
              Continue
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Step 2 of 2: confirm. Type <code>{column.key}</code> to delete this column.
          </p>
          <label>
            Column key
            <input
              autoFocus
              autoComplete="off"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void remove()
                }
              }}
            />
          </label>
          <div className="sr-actions">
            <button type="button" className="btn" onClick={() => setStep(1)}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-danger-solid"
              disabled={busy || typed !== column.key}
              onClick={() => void remove()}
            >
              Delete column
            </button>
          </div>
        </>
      )}
    </dialog>
  )
}
