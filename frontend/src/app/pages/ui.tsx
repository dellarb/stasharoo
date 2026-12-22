import type { KeyboardEvent, ReactNode } from 'react'

/** Accessible replacement for window.confirm: a native modal <dialog> (focus trap, Esc, inert page). */
export function ask(o: { title: string; body?: string; confirm?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog'),
      id = 'ask-' + Math.random().toString(36).slice(2)
    d.className = 'sr-dialog'
    d.setAttribute('aria-labelledby', id + '-t')
    const h = document.createElement('h2')
    h.id = id + '-t'
    h.textContent = o.title
    d.append(h)
    if (o.body) {
      const p = document.createElement('p')
      p.textContent = o.body
      d.append(p)
    }
    const row = document.createElement('div')
    row.className = 'sr-actions'
    const no = document.createElement('button'),
      yes = document.createElement('button')
    no.type = yes.type = 'button'
    no.className = 'btn'
    no.textContent = 'Cancel'
    yes.className = 'btn ' + (o.danger ? 'btn-danger-solid' : 'btn-primary')
    yes.textContent = o.confirm || 'Confirm'
    row.append(no, yes)
    d.append(row)
    let result = false
    no.onclick = () => d.close()
    yes.onclick = () => {
      result = true
      d.close()
    }
    d.addEventListener('close', () => {
      d.remove()
      resolve(result)
    })
    document.body.append(d)
    d.showModal()
    no.focus()
  })
}

/** WAI-ARIA tabs with arrow-key movement. Panel gets role=tabpanel via <TabPanel>. */
export function Tabs({
  tabs,
  current,
  onChange,
  label,
}: {
  tabs: string[]
  current: string
  onChange: (t: string) => void
  label: string
}) {
  const uid = 'sr-tab-'
  const key = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n =
      e.key === 'ArrowRight'
        ? i + 1
        : e.key === 'ArrowLeft'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : -1
    if (n < 0) return
    e.preventDefault()
    const t = tabs[(n + tabs.length) % tabs.length]
    onChange(t)
    document.getElementById(uid + t)?.focus()
  }
  return (
    <div className="sr-tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t}
          id={uid + t}
          type="button"
          role="tab"
          aria-selected={current === t}
          aria-controls="sr-tabpanel"
          tabIndex={current === t ? 0 : -1}
          className="sr-tab"
          onClick={() => onChange(t)}
          onKeyDown={(e) => key(e, i)}
        >
          {t}
        </button>
      ))}
    </div>
  )
}
export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id="sr-tabpanel" aria-labelledby={id} className="sr-tabpanel">
      {children}
    </div>
  )
}

const svg = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
}
export const FolderIcon = () => (
  <svg {...svg}>
    <path d="M3.5 7.5V18a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1V9.5a1 1 0 0 0-1-1h-8l-2-2.5h-5a1 1 0 0 0-1 1z" />
  </svg>
)
export const FileIcon = () => (
  <svg {...svg}>
    <path d="M6.5 3.5h7l4 4V20a.5.5 0 0 1-.5.5H6.5A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5zM13.5 3.5V8H18" />
  </svg>
)
export const TableIcon = () => (
  <svg {...svg}>
    <path d="M4 5h16v14H4zM4 10h16M4 15h16M9.5 5v14" />
  </svg>
)
export const BucketIcon = () => (
  <svg {...svg}>
    <path d="M4 7c0-1.4 3.6-2.5 8-2.5s8 1.1 8 2.5-3.6 2.5-8 2.5S4 8.4 4 7zM4 7l1.5 11c.2 1.2 3 2 6.5 2s6.3-.8 6.5-2L20 7" />
  </svg>
)
export const SortIcon = ({ dir }: { dir: 'asc' | 'desc' | '' }) => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.25"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    style={{ opacity: dir ? 1 : 0.35 }}
  >
    {dir === 'desc' ? (
      <path d="m6 9 6 6 6-6" />
    ) : dir === 'asc' ? (
      <path d="m6 15 6-6 6 6" />
    ) : (
      <path d="m8 10 4-4 4 4M8 14l4 4 4-4" />
    )}
  </svg>
)
