import { useCallback, useEffect, useRef, useState } from 'react'
import { Notice, PageHeader } from '../../core/ui/Parts'
import { json } from './api'
import { Checkbox, PermissionPicker, allPermissions, localDate } from './StasharooForms'
import { ContextMenu, type MenuItem, type MenuState } from './StasharooGrid'
import { ask } from './ui'

type Obj = Record<string, unknown>
type Key = {
  id: string
  name: string
  enabled: boolean
  administrator: boolean
  expires: string
  manager: string
  provision: string[]
  global: Record<string, string[]>
  last_used?: string
  s3?: boolean
}
type Actor = { admin: boolean; provision: string[]; id?: string }
type KeyDraft = {
  name: string
  expires: string
  manager: string
  administrator: boolean
  provision: string[]
  tables: string[]
  buckets: string[]
}
type Secret = { title: string; fields: [string, string][] }
const keyDraft = (k?: Key): KeyDraft => ({
  name: k?.name || '',
  expires: localDate(k?.expires || ''),
  manager: k?.manager || '',
  administrator: k?.administrator || false,
  provision: k?.provision || [],
  tables: k?.global?.tables || [],
  buckets: k?.global?.buckets || [],
})
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** PocketBase dates use a space separator; Safari needs the ISO "T". */
function when(s?: string) {
  if (!s) return null
  const d = new Date(s.replace(' ', 'T'))
  return Number.isFinite(d.getTime()) ? d : null
}
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }),
  fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function ago(d: Date) {
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000)
  if (s < 60) return 'Just now'
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  for (const [size, unit] of [
    [31536000, 'year'],
    [2592000, 'month'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ] as [number, Intl.RelativeTimeFormatUnit][])
    if (s >= size) return rtf.format(-Math.floor(s / size), unit)
  return 'Just now'
}

/** Collapse a permission set to its preset name where one fits, so the table stays one line per scope. */
function scope(p: string[] = []) {
  if (!p.length) return ''
  const has = (...xs: string[]) => xs.every((x) => p.includes(x)) && p.length === xs.length
  if (has(...allPermissions)) return 'Full'
  if (has(...allPermissions.filter((x) => x !== 'delete_resource'))) return 'Manager'
  if (has('read', 'create', 'update', 'delete')) return 'Editor'
  if (has('read')) return 'Viewer'
  return p
    .map(
      (x) =>
        (
          ({
            read: 'Read',
            create: 'Create',
            update: 'Update',
            delete: 'Delete',
            manage_structure: 'Structure',
            control_access: 'Access',
            delete_resource: 'Delete resource',
          }) as Record<string, string>
        )[x] || x,
    )
    .join(', ')
}

function Access({ k }: { k: Key }) {
  if (k.administrator)
    return (
      <span className="sr-key-scope">
        <b>Full application access</b>
      </span>
    )
  const rows: [string, string][] = []
  const t = scope(k.global?.tables),
    b = scope(k.global?.buckets)
  if (t) rows.push(['Tables', t])
  if (b) rows.push(['Buckets', b])
  const create = [
    k.provision.includes('tables.create') && 'tables',
    k.provision.includes('buckets.create') && 'buckets',
  ].filter(Boolean)
  if (create.length) rows.push(['Can create', create.join(' & ')])
  if (!rows.length) return <span className="muted">Per-resource grants</span>
  return (
    <span className="sr-key-access">
      {rows.map(([l, v]) => (
        <span key={l} className="sr-key-scope">
          <span className="muted">{l}:</span> {v}
        </span>
      ))}
    </span>
  )
}

function KeyDialog({
  edit,
  actor,
  onClose,
  onSaved,
}: {
  edit: Key | null
  actor: Actor | null
  onClose: () => void
  onSaved: (token?: string, name?: string) => Promise<void>
}) {
  const ref = useRef<HTMLDialogElement>(null),
    [draft, setDraft] = useState<KeyDraft>(keyDraft(edit || undefined)),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal()
  }, [])
  const patch = (p: Partial<KeyDraft>) => setDraft((old) => ({ ...old, ...p }))
  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const b: Obj = {
        name: draft.name,
        expires: draft.expires ? new Date(draft.expires).toISOString() : '',
        provision: draft.provision,
      }
      if (actor?.admin) {
        b.global = { tables: draft.tables, buckets: draft.buckets }
        b.administrator = draft.administrator
        if (draft.manager) b.manager = draft.manager
      }
      if (
        draft.administrator &&
        !edit?.administrator &&
        !(await ask({
          title: 'Give this key administrator authority?',
          body: 'It will have unrestricted access to the whole application.',
          confirm: 'Grant administrator',
          danger: true,
        }))
      )
        return
      const k = await json<Key & { token?: string }>(edit ? '/keys/' + edit.id : '/keys', edit ? 'PATCH' : 'POST', b)
      await onSaved(k.token, k.name || draft.name)
      ref.current?.close()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog ref={ref} className="sr-dialog sr-dialog-wide" aria-labelledby="sr-key-dialog-t" onClose={onClose}>
      <form
        className="sr-form"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <h2 id="sr-key-dialog-t" style={{ gridColumn: '1/-1', margin: 0 }}>
          {edit ? 'Edit ' + edit.name : 'New API key'}
        </h2>
        {error && (
          <div style={{ gridColumn: '1/-1' }}>
            <Notice tone="error">{error}</Notice>
          </div>
        )}
        <label className="sr-primary">
          Name
          <input
            required
            autoFocus
            value={draft.name}
            placeholder="e.g. Gatemate reader"
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label>
          Expires (optional)
          <input type="datetime-local" value={draft.expires} onChange={(e) => patch({ expires: e.target.value })} />
        </label>
        {actor?.admin && (
          <label>
            Designated manager user ID
            <input
              value={draft.manager}
              placeholder="Defaults to you"
              onChange={(e) => patch({ manager: e.target.value })}
            />
          </label>
        )}
        <fieldset className="sr-group">
          <legend>What this key may do</legend>
          <div className="sr-group-body">
            {['tables.create', 'buckets.create']
              .filter((p) => actor?.admin || actor?.provision.includes(p))
              .map((p) => (
                <Checkbox
                  key={p}
                  checked={draft.provision.includes(p)}
                  onChange={(v) =>
                    patch({ provision: v ? [...draft.provision, p] : draft.provision.filter((x) => x !== p) })
                  }
                >
                  {p === 'tables.create' ? 'Can create tables' : 'Can create buckets'}
                </Checkbox>
              ))}
            {actor?.admin && (
              <Checkbox checked={draft.administrator} onChange={(v) => patch({ administrator: v })}>
                Administrator: full application access
              </Checkbox>
            )}
          </div>
        </fieldset>
        {actor?.admin && !draft.administrator && (
          <fieldset className="sr-group">
            <legend>Global grants</legend>
            <div className="sr-group-body">
              <div className="sr-stack">
                <h4>Tables</h4>
                <PermissionPicker value={draft.tables} onChange={(v) => patch({ tables: v })} />
              </div>
              <div className="sr-stack">
                <h4>Buckets</h4>
                <PermissionPicker value={draft.buckets} onChange={(v) => patch({ buckets: v })} />
              </div>
            </div>
          </fieldset>
        )}
        <p className="muted" style={{ gridColumn: '1/-1', margin: 0 }}>
          Set per-resource grants on each table or bucket’s Access tab. Ordinary keys cannot delegate access.
        </p>
        <div className="sr-actions">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {edit ? 'Save changes' : 'Create key'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function SecretReveal({
  secret,
  onDone,
  onError,
}: {
  secret: Secret
  onDone: () => void
  onError: (m: string) => void
}) {
  const [copied, setCopied] = useState('')
  const copy = (l: string, v: string) =>
    void navigator.clipboard
      .writeText(v)
      .then(() => setCopied(l))
      .catch((e) => onError(message(e)))
  return (
    <section className="sr-key-secret" aria-labelledby="sr-key-secret-t">
      <div className="sr-toolbar">
        <div>
          <h3 id="sr-key-secret-t" style={{ margin: 0 }}>
            {secret.title}
          </h3>
          <p className="muted" style={{ margin: '2px 0 0' }}>
            Copy it now. The secret cannot be shown again.
          </p>
        </div>
        <button type="button" className="btn" onClick={onDone}>
          Done
        </button>
      </div>
      <dl>
        {secret.fields.map(([l, v]) => (
          <div key={l}>
            <dt>{l}</dt>
            <dd>
              <code>{v}</code>
              <button type="button" className="sr-act" onClick={() => copy(l, v)}>
                {copied === l ? 'Copied' : 'Copy'}
              </button>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function KeyManager() {
  const [keys, setKeys] = useState<Key[] | null>(null),
    [actor, setActor] = useState<Actor | null>(null),
    [dialog, setDialog] = useState<{ edit: Key | null } | null>(null),
    [secret, setSecret] = useState<Secret | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [search, setSearch] = useState(''),
    [menu, setMenu] = useState<(MenuState & { trigger: HTMLElement }) | null>(null)
  const reload = useCallback(async () => {
    try {
      const [k, a] = await Promise.all([json<{ keys: Key[] }>('/keys'), json<Actor>('/me')])
      setKeys(k.keys)
      setActor(a)
    } catch (e) {
      setError(message(e))
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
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
  const confirmRun = (o: Parameters<typeof ask>[0], fn: () => Promise<void>) =>
    void (async () => {
      if (await ask(o)) await run(fn)
    })()
  function actions(k: Key): MenuItem[][] {
    return [
      [
        { label: 'Edit', run: () => setDialog({ edit: k }) },
        {
          label: k.enabled ? 'Disable' : 'Enable',
          run: () =>
            void run(async () => {
              await json('/keys/' + k.id, 'PATCH', { enabled: !k.enabled })
            }),
        },
      ],
      [
        {
          label: 'Rotate secret',
          run: () =>
            confirmRun(
              {
                title: 'Rotate the secret for ' + k.name + '?',
                body: 'The old secret stops working immediately.',
                confirm: 'Rotate',
                danger: true,
              },
              async () => {
                const x = await json<{ token: string }>('/keys/' + k.id + '/rotate', 'POST', {})
                setSecret({ title: 'New secret for ' + k.name, fields: [['API key', x.token]] })
              },
            ),
        },
        {
          label: k.s3 ? 'Rotate S3 secret' : 'Enable S3 access',
          disabled: !k.enabled,
          run: () => {
            const go = async () => {
              const x = await json<{ access_key_id: string; secret_access_key: string }>(
                '/keys/' + k.id + '/s3',
                'POST',
                {},
              )
              setSecret({
                title: 'S3 credentials for ' + k.name,
                fields: [
                  ['Access key ID', x.access_key_id],
                  ['Secret access key', x.secret_access_key],
                  ['Endpoint', location.origin + '/s3'],
                ],
              })
            }
            if (k.s3)
              confirmRun(
                {
                  title: 'Rotate the S3 secret for ' + k.name + '?',
                  body: 'The old S3 secret stops working immediately.',
                  confirm: 'Rotate',
                  danger: true,
                },
                go,
              )
            else void run(go)
          },
        },
        ...(k.s3
          ? [
              {
                label: 'Revoke S3 access',
                danger: true,
                run: () =>
                  confirmRun(
                    {
                      title: 'Revoke S3 access for ' + k.name + '?',
                      body: 'S3 clients using this key lose access. The API key itself is unchanged.',
                      confirm: 'Revoke S3',
                      danger: true,
                    },
                    async () => {
                      await json('/keys/' + k.id + '/s3', 'DELETE')
                    },
                  ),
              },
            ]
          : []),
      ],
      [
        {
          label: 'Revoke key',
          danger: true,
          run: () =>
            confirmRun(
              {
                title: 'Revoke ' + k.name + '?',
                body: 'Every client using this key loses access immediately. This cannot be undone.',
                confirm: 'Revoke key',
                danger: true,
              },
              async () => {
                await json('/keys/' + k.id, 'DELETE')
              },
            ),
        },
      ],
    ]
  }
  function openMenu(e: React.MouseEvent<HTMLButtonElement>, k: Key) {
    const r = e.currentTarget.getBoundingClientRect()
    setMenu({
      x: r.right - 208,
      y: r.bottom + 4,
      label: 'Actions for ' + k.name,
      items: actions(k),
      trigger: e.currentTarget,
    })
  }
  const canCreate = !!actor && (actor.admin || actor.provision.includes('keys.create'))
  const q = search.trim().toLowerCase(),
    list = (keys || []).filter((k) => !q || (k.name + ' ' + k.id).toLowerCase().includes(q))
  const now = Date.now()
  return (
    <>
      <PageHeader title="API keys" lead="Independent credentials for your applications and agents." />
      <section className="sr-stack">
        {error && <Notice tone="error">{error}</Notice>}
        {secret && <SecretReveal secret={secret} onDone={() => setSecret(null)} onError={setError} />}
        <div className="sr-toolbar">
          <div className="sr-toolbar-group" style={{ flex: '1 1 20rem' }}>
            <input
              type="search"
              className="sr-grow"
              aria-label="Search API keys"
              placeholder="Search by name or key ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {canCreate && (
            <div className="sr-toolbar-group is-end">
              <button type="button" className="btn btn-primary" onClick={() => setDialog({ edit: null })}>
                New API key
              </button>
            </div>
          )}
        </div>
        {keys === null ? (
          <p className="muted">Loading…</p>
        ) : !list.length ? (
          <div className="sr-list">
            <p className="sr-empty">
              {keys.length
                ? 'No keys match this search.'
                : 'No API keys yet. Create one to give an application or agent scoped access.'}
            </p>
          </div>
        ) : (
          <div className="sr-key-table">
            <table>
              <caption className="sr-only">API keys</caption>
              <thead>
                <tr>
                  <th scope="col">Key</th>
                  <th scope="col">Status</th>
                  <th scope="col">Access</th>
                  <th scope="col">Expires</th>
                  <th scope="col">Last used</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((k) => {
                  const exp = when(k.expires),
                    used = when(k.last_used),
                    expired = !!exp && exp.getTime() < now
                  return (
                    <tr key={k.id} className={k.enabled && !expired ? undefined : 'is-inactive'}>
                      <td className="sr-key-cell-name">
                        <div className="sr-key-name">
                          <strong>{k.name}</strong>
                          <span>
                            <code title="Key ID">{k.id}</code>
                            {k.manager && k.manager !== actor?.id && (
                              <>
                                {' '}
                                · managed by <code>{k.manager}</code>
                              </>
                            )}
                          </span>
                        </div>
                      </td>
                      <td data-label="Status">
                        <span className="sr-key-badges">
                          <span className={'sr-status ' + (expired ? 'is-off' : k.enabled ? 'is-on' : 'is-off')}>
                            {expired ? 'Expired' : k.enabled ? 'Active' : 'Disabled'}
                          </span>
                          {k.administrator && <span className="sr-status is-admin">Admin</span>}
                          {k.s3 && <span className="sr-status is-off">S3</span>}
                        </span>
                      </td>
                      <td data-label="Access">
                        <Access k={k} />
                      </td>
                      <td className="sr-key-date" data-label="Expires">
                        {exp ? (
                          <time dateTime={exp.toISOString()} title={fullFmt.format(exp)}>
                            {dateFmt.format(exp)}
                          </time>
                        ) : (
                          <span className="muted">Never</span>
                        )}
                      </td>
                      <td className="sr-key-date" data-label="Last used">
                        {used ? (
                          <time dateTime={used.toISOString()} title={fullFmt.format(used)}>
                            {ago(used)}
                          </time>
                        ) : (
                          <span className="muted">Never</span>
                        )}
                      </td>
                      <td className="sr-key-actions">
                        <button type="button" className="sr-act" disabled={busy} onClick={() => setDialog({ edit: k })}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="sr-act sr-key-more"
                          disabled={busy}
                          aria-haspopup="menu"
                          aria-expanded={menu?.label === 'Actions for ' + k.name}
                          aria-label={'More actions for ' + k.name}
                          onClick={(e) => openMenu(e, k)}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            aria-hidden="true"
                            focusable="false"
                          >
                            <circle cx="5" cy="12" r="1.8" />
                            <circle cx="12" cy="12" r="1.8" />
                            <circle cx="19" cy="12" r="1.8" />
                          </svg>
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {menu && (
        <ContextMenu
          menu={menu}
          onClose={() => {
            const t = menu.trigger
            setMenu(null)
            requestAnimationFrame(() => {
              if (!document.querySelector('dialog[open]')) t.focus()
            })
          }}
        />
      )}
      {dialog && (
        <KeyDialog
          edit={dialog.edit}
          actor={actor}
          onClose={() => setDialog(null)}
          onSaved={async (token, name) => {
            if (token) setSecret({ title: 'Secret for ' + name, fields: [['API key', token]] })
            await reload()
          }}
        />
      )}
    </>
  )
}
