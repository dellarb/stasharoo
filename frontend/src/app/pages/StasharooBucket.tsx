import { useCallback, useEffect, useRef, useState } from 'react'
import { Notice } from '../../core/ui/Parts'
import { json, download } from './api'
import { formatDateTime } from '../../core/lib/format'
import { ask, FolderIcon, FileIcon } from './ui'
import { pb } from '../../core/lib/pb'
type Item = {
  id: string
  path: string
  description: string
  folder: boolean
  byte_size: number
  mime_type: string
  sha256: string
  _revision: number
  updated: string
}
type Props = { base: string; permissions: string[] }
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const name = (p: string) => p.split('/').at(-1) || p
const parent = (p: string) => p.split('/').slice(0, -1).join('/')
const size = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
const safePreview = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']
export function BucketBrowser({ base, permissions }: Props) {
  const [items, setItems] = useState<Item[]>([]),
    [folder, setFolder] = useState(''),
    [search, setSearch] = useState(''),
    [sort, setSort] = useState('name'),
    [error, setError] = useState(''),
    [info, setInfo] = useState(''),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [newFolder, setNewFolder] = useState(''),
    [pending, setPending] = useState<File[]>([]),
    [edit, setEdit] = useState<Item | null>(null),
    [editPath, setEditPath] = useState(''),
    [description, setDescription] = useState(''),
    [share, setShare] = useState<Item | null>(null),
    [expiry, setExpiry] = useState(''),
    [link, setLink] = useState(''),
    [preview, setPreview] = useState<{ url: string; type: string; name: string } | null>(null)
  const seq = useRef(0),
    lock = useRef(false),
    picker = useRef<HTMLInputElement>(null)
  const create = permissions.includes('create'),
    update = permissions.includes('update'),
    remove = permissions.includes('delete'),
    control = permissions.includes('control_access')
  const reload = useCallback(async () => {
    const n = ++seq.current
    try {
      const all: Item[] = []
      let page = 1
      while (true) {
        const r = await json<{ files: Item[]; has_more: boolean }>(base + '/files?limit=500&page=' + page)
        all.push(...r.files)
        if (!r.has_more) break
        if (++page > 20) throw Error('Bucket exceeds 10,000-item browser limit')
      }
      if (n === seq.current) {
        setItems(all)
        setSelected([])
        setFolder((old) => (!old || all.some((x) => x.folder && x.path === old) ? old : ''))
      }
    } catch (e) {
      if (n === seq.current) setError(msg(e))
    }
  }, [base])
  useEffect(() => {
    void reload()
    return () => {
      seq.current++
    }
  }, [reload])
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url)
    },
    [preview],
  )
  useEffect(() => {
    setFolder('')
    setSearch('')
    setPending([])
    setEdit(null)
    setShare(null)
    setLink('')
    setPreview(null)
  }, [base])
  async function run(fn: () => Promise<void>, refresh = true) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setInfo('')
    try {
      await fn()
      if (refresh) await reload()
    } catch (e) {
      setError(msg(e))
      if (refresh) await reload()
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const visible = items
    .filter((x) => (search ? x.path.toLowerCase().includes(search.toLowerCase()) : parent(x.path) === folder))
    .sort(
      (a, b) =>
        Number(b.folder) - Number(a.folder) ||
        (sort === 'size'
          ? b.byte_size - a.byte_size
          : sort === 'updated'
            ? b.updated.localeCompare(a.updated)
            : a.path.localeCompare(b.path)),
    )
  const logical = (n: string) => (folder ? folder + '/' + n : n)
  function go(p: string) {
    setFolder(p)
    setSearch('')
    setSelected([])
    setEdit(null)
  }
  async function upload() {
    await run(async () => {
      const queue = [...pending],
        seen = new Set<string>(),
        done: string[] = []
      for (const f of queue) {
        const path = logical(f.name)
        if (seen.has(path) || items.some((x) => x.path === path)) throw Error('Path already exists: ' + path)
        seen.add(path)
      }
      for (const f of queue) {
        try {
          const body = new FormData()
          body.set('path', logical(f.name))
          body.set('file', f)
          await json(base + '/files', 'POST', body)
          done.push(f.name)
          setPending((old) => old.filter((x) => x !== f))
        } catch (e) {
          throw Error(done.length + ' of ' + queue.length + ' uploaded; stopped at ' + f.name + ': ' + msg(e))
        }
      }
      setInfo(done.length + ' files uploaded.')
      if (picker.current) picker.current.value = ''
    })
  }
  async function erase(list: Item[]) {
    if (!list.length) return
    const folders = list.filter((x) => x.folder && items.some((y) => y.path.startsWith(x.path + '/')))
    if (folders.length) {
      setError('Non-empty folders must be emptied first: ' + folders.map((x) => x.path).join(', '))
      return
    }
    if (
      !(await ask({
        title: 'Delete ' + list.length + (list.length === 1 ? ' item?' : ' items?'),
        body: 'File contents cannot be rolled back.',
        confirm: 'Delete',
        danger: true,
      }))
    )
      return
    await run(async () => {
      let done = 0
      for (const f of list) {
        try {
          await json(base + '/files/' + f.id, 'DELETE', { _revision: f._revision })
          done++
        } catch (e) {
          throw Error(done + ' of ' + list.length + ' deleted; ' + msg(e))
        }
      }
      setInfo(done + ' items deleted.')
    })
  }
  function openEdit(f: Item) {
    setEdit(f)
    setEditPath(f.path)
    setDescription(f.description)
  }
  async function replace(f: Item, file: File) {
    if (
      !(await ask({
        title: 'Replace ' + name(f.path) + '?',
        body: 'The old file and its share link will be removed.',
        confirm: 'Replace',
        danger: true,
      }))
    )
      return
    await run(async () => {
      const body = new FormData()
      body.set('file', file)
      body.set('_revision', String(f._revision))
      await json(base + '/files/' + f.id + '/content', 'PUT', body)
    })
  }
  async function view(f: Item) {
    await run(async () => {
      const r = await fetch('/api/v1' + base + '/files/' + f.id + '/content', {
        headers: { Authorization: pb.authStore.token },
        cache: 'no-store',
      })
      if (!r.ok) throw Error('Preview unavailable')
      const blob = await r.blob()
      if (!safePreview.includes(blob.type)) throw Error('File is not a supported preview type')
      setPreview({ url: URL.createObjectURL(blob), type: blob.type, name: name(f.path) })
    }, false)
  }
  function shareFile(f: Item) {
    setShare(f)
    setExpiry('')
    setLink('')
  }
  async function shareAction(revoke = false) {
    if (!share) return
    await run(async () => {
      const r = await json<{ url?: string }>(base + '/share-links', revoke ? 'DELETE' : 'POST', {
        file_id: share.id,
        expires: expiry ? new Date(expiry).toISOString() : '',
      })
      setLink(r.url ? location.origin + r.url : '')
      if (revoke) setInfo('Share link revoked.')
    }, false)
  }
  const crumbs = folder.split('/').filter(Boolean)
  const childCount = (f: Item) => items.filter((y) => parent(y.path) === f.path).length
  return (
    <section className="sr-stack" aria-busy={busy}>
      {error && <Notice tone="error">{error}</Notice>}
      {info && <Notice tone="ok">{info}</Notice>}
      <nav className="sr-crumbs" aria-label="Folder path">
        <button onClick={() => go('')} aria-current={folder ? undefined : 'page'}>
          <FolderIcon />
          Root
        </button>
        {crumbs.map((part, i, parts) => (
          <span className="sr-line" style={{ gap: 2 }} key={i}>
            <span className="sr-sep" aria-hidden="true">
              /
            </span>
            <button
              onClick={() => go(parts.slice(0, i + 1).join('/'))}
              aria-current={i === parts.length - 1 ? 'page' : undefined}
            >
              {part}
            </button>
          </span>
        ))}
      </nav>
      <div className="sr-toolbar">
        <div className="sr-toolbar-group">
          <input
            type="search"
            placeholder="Search all paths"
            aria-label="Search files"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setSelected([])
            }}
          />
          <select aria-label="Sort files" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="name">Sort: Name</option>
            <option value="size">Sort: Size</option>
            <option value="updated">Sort: Modified</option>
          </select>
        </div>
        <div className="sr-toolbar-group is-end">
          {remove && (
            <button
              className="btn btn-danger"
              disabled={!selected.length || busy}
              onClick={() => void erase(items.filter((x) => selected.includes(x.id)))}
            >
              Delete {selected.length || ''} selected
            </button>
          )}
          <button className="btn" disabled={busy} onClick={() => void reload()}>
            Refresh
          </button>
          {create && (
            <form
              className="sr-toolbar-group"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  await json(base + '/folders', 'POST', { path: logical(newFolder) })
                  setNewFolder('')
                })
              }}
            >
              <input
                aria-label="New folder name"
                placeholder="New folder name"
                required
                value={newFolder}
                onChange={(e) => setNewFolder(e.target.value)}
              />
              <button className="btn" disabled={busy}>
                Create folder
              </button>
            </form>
          )}
        </div>
      </div>
      {create && (
        <div
          className="sr-drop"
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (!busy) setPending(Array.from(e.dataTransfer.files))
          }}
        >
          <div className="sr-drop-text">
            <strong>Drop files here, or choose files</strong>
            <span className="muted small">
              Uploads go to {folder || 'the root folder'}. Existing paths are never overwritten.
            </span>
          </div>
          <input
            ref={picker}
            type="file"
            multiple
            aria-label="Choose files"
            onChange={(e) => setPending(Array.from(e.target.files || []))}
          />
          {pending.length > 0 && (
            <>
              <p style={{ margin: 0, flexBasis: '100%' }}>
                {pending.length} {pending.length === 1 ? 'file' : 'files'} queued ·{' '}
                {size(pending.reduce((n, f) => n + f.size, 0))}
              </p>
              <ul>
                {pending.map((f, i) => (
                  <li key={i}>
                    {f.name} · {size(f.size)}
                  </li>
                ))}
              </ul>
              <div className="sr-actions" style={{ flexBasis: '100%' }}>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setPending([])
                    if (picker.current) picker.current.value = ''
                  }}
                >
                  Clear
                </button>
                <button className="btn btn-primary" disabled={busy} onClick={() => void upload()}>
                  Upload files
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="sr-files">
        <table>
          <thead>
            <tr>
              <th className="sr-sel" scope="col">
                <input
                  type="checkbox"
                  aria-label="Select visible files"
                  checked={visible.length > 0 && visible.every((x) => selected.includes(x.id))}
                  onChange={(e) => setSelected(e.target.checked ? visible.map((x) => x.id) : [])}
                />
              </th>
              <th scope="col">Name</th>
              <th scope="col" className="is-num">
                Size
              </th>
              <th scope="col">Modified</th>
              <th scope="col">
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
                  Actions
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((f) => (
              <tr key={f.id}>
                <td className="sr-sel">
                  <input
                    type="checkbox"
                    aria-label={'Select ' + f.path}
                    checked={selected.includes(f.id)}
                    onChange={(e) =>
                      setSelected((old) => (e.target.checked ? [...old, f.id] : old.filter((id) => id !== f.id)))
                    }
                  />
                </td>
                <td>
                  <div className={'sr-entry' + (f.folder ? ' is-folder' : '')}>
                    {f.folder ? <FolderIcon /> : <FileIcon />}
                    <div className="sr-entry-text">
                      {f.folder ? (
                        <button className="sr-link" onClick={() => go(f.path)}>
                          {search ? f.path : name(f.path)}
                        </button>
                      ) : (
                        <span className="sr-file-name">{search ? f.path : name(f.path)}</span>
                      )}
                      {f.description && <small>{f.description}</small>}
                      {f.sha256 && (
                        <details>
                          <summary className="muted">Checksum</summary>
                          <code>{f.sha256}</code>
                        </details>
                      )}
                    </div>
                  </div>
                </td>
                <td className="is-num">
                  {f.folder
                    ? (() => {
                        const n = childCount(f)
                        return n + (n === 1 ? ' item' : ' items')
                      })()
                    : size(f.byte_size)}
                </td>
                <td>{formatDateTime(f.updated)}</td>
                <td>
                  <div className="sr-row-actions">
                    {!f.folder && (
                      <button
                        className="sr-act"
                        disabled={busy}
                        onClick={() =>
                          void download(base + '/files/' + f.id + '/content', name(f.path)).catch((e) =>
                            setError(msg(e)),
                          )
                        }
                      >
                        Download
                      </button>
                    )}
                    {!f.folder && safePreview.includes(f.mime_type) && (
                      <button className="sr-act" disabled={busy} onClick={() => void view(f)}>
                        Preview
                      </button>
                    )}
                    {update && (
                      <button className="sr-act" disabled={busy} onClick={() => openEdit(f)}>
                        Edit
                      </button>
                    )}
                    {update && !f.folder && (
                      <label className="sr-act sr-upload-label">
                        Replace
                        <input
                          type="file"
                          disabled={busy}
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            if (file) void replace(f, file)
                            e.target.value = ''
                          }}
                        />
                      </label>
                    )}
                    {control && !f.folder && (
                      <button className="sr-act" disabled={busy} onClick={() => shareFile(f)}>
                        Share
                      </button>
                    )}
                    {remove && (
                      <button className="sr-act is-danger" disabled={busy} onClick={() => void erase([f])}>
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <p className="sr-empty">{search ? 'No files match this search.' : 'This folder is empty.'}</p>
        )}
      </div>
      {edit && (
        <form
          className="sr-form"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              await json(base + '/files/' + edit.id, 'PATCH', {
                path: editPath,
                description,
                _revision: edit._revision,
              })
              setEdit(null)
            })
          }}
        >
          <h3>Edit {name(edit.path)}</h3>
          <label className="sr-primary sr-wide">
            Path
            <input value={editPath} required onChange={(e) => setEditPath(e.target.value)} />
          </label>
          <label>
            Description
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="sr-actions">
            <button type="button" className="btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy}>
              Save changes
            </button>
          </div>
        </form>
      )}
      {share && (
        <div className="sr-form">
          <h3>Share {name(share.path)}</h3>
          <label>
            Expires (optional)
            <input type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </label>
          <p className="muted">
            Anyone holding the link can download the file. Generating a new link revokes the old one.
          </p>
          {link && (
            <label className="sr-wide">
              Share link
              <input readOnly value={link} />
            </label>
          )}
          <div className="sr-actions">
            <button
              className="btn"
              onClick={() => {
                setShare(null)
                setLink('')
              }}
            >
              Close
            </button>
            <button className="btn btn-danger" disabled={busy} onClick={() => void shareAction(true)}>
              Revoke link
            </button>
            {link && (
              <button
                className="btn"
                onClick={() => void navigator.clipboard.writeText(link).catch((e) => setError(msg(e)))}
              >
                Copy link
              </button>
            )}
            <button className="btn btn-primary" disabled={busy} onClick={() => void shareAction()}>
              Generate link
            </button>
          </div>
        </div>
      )}
      {preview && (
        <div className="sr-stack">
          <div className="sr-toolbar">
            <strong>{preview.name}</strong>
            <button className="btn" onClick={() => setPreview(null)}>
              Close preview
            </button>
          </div>
          {preview.type.startsWith('image/') ? (
            <img className="sr-image-preview" src={preview.url} alt={preview.name} />
          ) : (
            <>
              <p>PDF preview opens in a separate browser tab.</p>
              <a href={preview.url} target="_blank" rel="noopener noreferrer">
                Open PDF
              </a>
            </>
          )}
        </div>
      )}
    </section>
  )
}
