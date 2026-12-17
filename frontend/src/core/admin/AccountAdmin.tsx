import { useCallback, useEffect, useState } from 'react'
import { adminApi, loadAccounts, loadAudit, type AdminResult } from '../lib/adminApi'
import { formatDateTime } from '../lib/format'
import { withMutation } from '../lib/mutationGate'
import { useSession } from '../lib/session'
import type { Account, AuditEntry, Role } from '../lib/types'
import { Notice } from '../ui/Parts'

/**
 * Account administration. CORE FILE. Admin only: the hook routes re-check the
 * caller on every call; the role gates here are cosmetic.
 */
export function AccountAdmin() {
  const { profile, config, roleLabel } = useSession()
  const [rows, setRows] = useState<Account[] | null>(null)
  const [audit, setAudit] = useState<AuditEntry[] | null>(null)
  const [showDeleted, setShowDeleted] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [accounts, entries] = await Promise.all([loadAccounts(showDeleted), loadAudit(50)])
      setRows(accounts)
      setAudit(entries)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [showDeleted])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function run(id: string, fn: () => Promise<AdminResult>, ok: string) {
    setBusyId(id)
    setError(null)
    setMessage(null)
    setLink(null)
    try {
      await withMutation(async () => {
        const result = await fn()
        setMessage(result.mailed === false ? `${ok} The email could not be sent; share the link below.` : ok)
        if (result.invite_url) setLink(result.invite_url)
        await refresh()
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const busy = busyId !== null

  return (
    <>
      <InviteForm busy={busy} onInvite={(email, name, role) => run('invite', () => adminApi.invite(email, name, role), `Invitation sent to ${email}.`)} />

      {link && (
        <Notice tone="info">
          <p>If the email does not arrive, send this one-time link to the person directly:</p>
          <p>
            <code className="small" style={{ wordBreak: 'break-all' }}>{link}</code>
          </p>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {message && <Notice tone="ok">{message}</Notice>}

      <section className="panel">
        <div className="panel-head">
          <h2>{showDeleted ? 'Deleted accounts' : 'Accounts'}</h2>
          <button type="button" className="btn-link" onClick={() => setShowDeleted(!showDeleted)}>
            {showDeleted ? 'Show active accounts' : 'Show deleted'}
          </button>
        </div>
        {!rows && <p className="muted">Loading…</p>}
        {rows && rows.length === 0 && <p className="muted">Nothing here.</p>}
        {rows && rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Role</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const isSelf = row.id === profile.id
                  const deleted = !!row.deleted_at
                  const label = row.email || row.full_name || 'this account'
                  return (
                    <tr key={row.id} className={isSelf ? 'self' : undefined}>
                      <td>{row.full_name || '—'}</td>
                      <td>{deleted ? '—' : row.email}</td>
                      <td>
                        <Status row={row} />
                      </td>
                      <td>
                        {deleted ? (
                          <span className={`badge role-${row.role}`}>{roleLabel(row.role)}</span>
                        ) : (
                          <select
                            aria-label={`Role for ${label}`}
                            value={row.role}
                            disabled={busy || isSelf}
                            title={isSelf ? 'You cannot change your own role' : undefined}
                            onChange={(e) => run(row.id, () => adminApi.setRole(row.id, e.target.value), 'Role updated. They are signed out and must sign in again.')}
                          >
                            {config.roles.map((r) => (
                              <option key={r.value} value={r.value}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        )}
                        {!deleted && row.feature_permissions && (
                          <FeaturePermissions row={row} busy={busy} onChange={(key, granted) =>
                            run(row.id, () => adminApi.setPermission(row.id, key, granted), 'Feature permission updated.')}
                          />
                        )}
                      </td>
                      <td className="actions">
                        {!deleted && !row.verified && !row.suspended && (
                          <button type="button" disabled={busy} onClick={() => run(row.id, () => adminApi.resendInvite(row.id), 'Invitation re-sent.')}>
                            Resend invite
                          </button>
                        )}
                        {!deleted && !row.suspended && (
                          <button
                            type="button"
                            disabled={busy || isSelf}
                            onClick={() => {
                              const reason = window.prompt(`Reason for suspending ${label}?`, '')
                              if (reason !== null) void run(row.id, () => adminApi.suspend(row.id, reason), 'Account suspended; its sessions have been ended.')
                            }}
                          >
                            Suspend
                          </button>
                        )}
                        {!deleted && row.suspended && (
                          <button type="button" disabled={busy} onClick={() => run(row.id, () => adminApi.restore(row.id), 'Account restored.')}>
                            Restore
                          </button>
                        )}
                        {!deleted && row.oidc_linked && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              if (window.confirm(`Unlink single sign-on for ${label}?\n\nTheir sessions end; they can link again after a local sign-in.`)) {
                                void run(row.id, () => adminApi.unlinkOidc(row.id), 'Single sign-on unlinked; their sessions have been ended.')
                              }
                            }}
                          >
                            Unlink SSO
                          </button>
                        )}
                        {!deleted && (
                          <button
                            type="button"
                            className="danger"
                            disabled={busy || isSelf}
                            onClick={() => {
                              if (window.confirm(`Delete ${label}?\n\nThey can no longer sign in. The record and its history are kept; the address can be invited again.`)) {
                                void run(row.id, () => adminApi.remove(row.id), 'Account deleted.')
                              }
                            }}
                          >
                            Delete
                          </button>
                        )}
                        {deleted && (
                          <button
                            type="button"
                            className="danger"
                            disabled={busy}
                            onClick={() => {
                              if (window.confirm('Permanently remove this record? The audit trail is kept.')) {
                                void run(row.id, () => adminApi.purge(row.id), 'Record permanently removed.')
                              }
                            }}
                          >
                            Remove record
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Recent activity</h2>
        {!audit && <p className="muted">Loading…</p>}
        {audit && audit.length === 0 && <p className="muted">No entries yet.</p>}
        {audit && audit.length > 0 && (
          <ul className="audit">
            {audit.map((entry) => (
              <li key={entry.id}>
                <span className={`badge role-${entry.action}`}>{entry.action.replace(/_/g, ' ')}</span>{' '}
                <strong>{entry.target_email || entry.target_id}</strong>
                {entry.detail ? ` — ${entry.detail}` : ''}
                <span className="muted small">
                  {' '}
                  · {entry.actor_email || 'system'} · {formatDateTime(entry.created)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function FeaturePermissions({ row, busy, onChange }: {
  row: Account; busy: boolean; onChange: (key: string, granted: boolean) => Promise<void>
}) {
  const assignments = row.feature_permissions
  if (!assignments) return null
  const effective = new Set([...assignments.direct, ...assignments.role])
  return (
    <details>
      <summary>Feature permissions ({row.suspended ? 0 : effective.size})</summary>
      {row.suspended && <p className="muted small">Suspended — no active feature access.</p>}
      <p className="muted small">Role grants: {assignments.catalogue.filter(p => assignments.role.includes(p.key)).map(p => p.label).join(', ') || 'None'}</p>
      <fieldset disabled={busy}>
        <legend>Direct grants</legend>
        {assignments.catalogue.map(p => (
          <label key={p.key} style={{ display: 'block' }}>
            <input type="checkbox" checked={assignments.direct.includes(p.key)}
              onChange={e => { void onChange(p.key, e.target.checked) }} />{' '}
            {p.label}{assignments.role.includes(p.key) && <span className="muted small"> (also from role)</span>}
          </label>
        ))}
      </fieldset>
    </details>
  )
}

function Status({ row }: { row: Account }) {
  if (row.deleted_at) return <span className="badge status-deleted">deleted</span>
  if (row.suspended) {
    return (
      <span className="badge status-suspended" title={row.suspended_reason || undefined}>
        suspended
      </span>
    )
  }
  if (!row.verified) {
    return (
      <span className="badge status-invited" title="Invitation not yet accepted">
        invited
      </span>
    )
  }
  return <span className="badge status-active" title={row.oidc_linked ? 'Single sign-on linked' : undefined}>active{row.oidc_linked ? ' · SSO' : ''}</span>
}

function InviteForm({ busy, onInvite }: { busy: boolean; onInvite: (email: string, name: string, role: Role) => Promise<void> }) {
  const { config } = useSession()
  const lowest = config.roles[0]?.value ?? ''
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<Role>(lowest)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    await onInvite(email.trim(), fullName.trim(), role)
    setEmail('')
    setFullName('')
    setRole(lowest)
  }

  return (
    <section className="panel">
      <h2>Invite someone</h2>
      <p className="muted small">Sign-up is closed. The invitation email contains a one-time link to get started.</p>
      <form onSubmit={submit} className="inline">
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
        </label>
        <label>
          Full name (optional)
          <input value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="off" />
        </label>
        <label>
          Role
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {config.roles.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Send invitation
        </button>
      </form>
    </section>
  )
}
