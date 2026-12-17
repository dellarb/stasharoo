import { OidcSettings } from './OidcSettings'
import { OidcAccountLink } from './OidcAccountLink'
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { Field } from '../ui/Field'
import { Avatar, Chip, Notice, PageHeader } from '../ui/Parts'
import { initialsFromName } from '../lib/format'
import { useFormDirty } from '../lib/formDirty'
import { withMutation } from '../lib/mutationGate'
import { messageOf, pb } from '../lib/pb'
import { useSession } from '../lib/session'
import { leaveSignInNotice } from '../lib/useAuth'
import type { Profile } from '../lib/types'
import { CURRENT_BUILD } from '../lib/version'

/** The signed-in person's own profile and password. Role is not editable here. CORE FILE. */
export function SettingsPage() {
  const { profile, config, reload, atLeast } = useSession()
  const onSaved = reload
  const hasPassword = config.authMethods.includes('password')
  const { hash } = useLocation()

  // Honour /settings#password: the router does not scroll to hash targets on its own.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash])

  return (
    <>
      <PageHeader title="Settings" lead="Your own details and sign-in." />
      <div className="settings">
        <ProfileForm profile={profile} onSaved={onSaved} />
        {hasPassword && <PasswordForm profile={profile} />}
        <OidcAccountLink />
        {atLeast('admin') && <OidcSettings />}
        <section className="panel" aria-labelledby="about-h">
          <h2 id="about-h">About</h2>
          <p><strong>Application version:</strong> {__APP_VERSION__}</p>
          <p><strong>Foundation version:</strong> {config.pbbVersion || 'Unknown'}</p>
          <p><strong>PocketBase target:</strong> {__PB_TARGET_VERSION__}</p>
          <p><strong>Frontend build:</strong> {CURRENT_BUILD}</p>
        </section>
      </div>
    </>
  )
}

function ProfileForm({ profile, onSaved }: { profile: Profile; onSaved: () => Promise<void> }) {
  const [fullName, setFullName] = useState(profile.full_name ?? '')
  const [phone, setPhone] = useState(profile.phone ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const dirty = fullName !== (profile.full_name ?? '') || phone !== (profile.phone ?? '')
  // An unsaved edit must survive a version reload.
  useFormDirty(dirty)

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      await withMutation(async () => pb.collection('users').update(profile.id, { full_name: fullName, phone }))
      setSaved(true)
      await onSaved()
    } catch (err) {
      setError(messageOf(err, 'Could not save.'))
    }
    setBusy(false)
  }

  return (
    <section className="panel" id="profile" aria-labelledby="profile-h">
      <h2 id="profile-h">Your profile</h2>
      <div className="profile-id">
        <Avatar text={initialsFromName(profile.full_name || profile.email)} size="lg" />
        <div>
          <strong>{profile.full_name || 'No name yet'}</strong>
          <span className="muted block">{profile.email ?? '—'}</span>
          <RoleChip role={profile.role} />
        </div>
      </div>
      <form onSubmit={save} className="form-stack">
        <Field label="Full name">
          <input value={fullName} onChange={(e) => { setFullName(e.target.value); setSaved(false) }} autoComplete="name" />
        </Field>
        <Field label="Phone">
          <input type="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setSaved(false) }} autoComplete="tel" />
        </Field>
        <p className="muted small">Your email address and role are managed by an administrator.</p>
        {error && <Notice tone="error">{error}</Notice>}
        {saved && <Notice tone="ok">Profile saved.</Notice>}
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy || !dirty}>
            {busy ? 'Saving…' : 'Save profile'}
          </button>
        </div>
      </form>
    </section>
  )
}

function PasswordForm({ profile }: { profile: Profile }) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  async function change(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setDone(false)
    try {
      // PocketBase verifies the old password, then rotates the account's token
      // key: every session, this one included, ends. Sign in again.
      await withMutation(async () => pb.collection('users').update(profile.id, {
        oldPassword: oldPassword,
        password: newPassword,
        passwordConfirm: newPassword,
      }))
      setDone(true)
      setNewPassword('')
      setOldPassword('')
      leaveSignInNotice('Password changed. Sign in with your new password.')
      pb.authStore.clear()
    } catch (err) {
      setError(messageOf(err, 'Could not change the password.'))
    }
    setBusy(false)
  }

  return (
    <section className="panel" id="password" aria-labelledby="pw-h">
      <h2 id="pw-h">Password</h2>
      <form onSubmit={change} className="form-stack">
        <Field label="Current password">
          <input
            type="password"
            value={oldPassword}
            onChange={(e) => { setOldPassword(e.target.value); setDone(false) }}
            required
            autoComplete="current-password"
          />
        </Field>
        <Field label="New password" hint="At least 8 characters.">
          <input
            type="password"
            value={newPassword}
            onChange={(e) => { setNewPassword(e.target.value); setDone(false) }}
            required
            minLength={8}
            autoComplete="new-password"
          />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
        {done && <Notice tone="ok">Password changed.</Notice>}
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy || newPassword.length < 8 || oldPassword.length === 0}>
            {busy ? 'Updating…' : 'Update password'}
          </button>
        </div>
      </form>
    </section>
  )
}

function RoleChip({ role }: { role: string }) {
  const { roleLabel } = useSession()
  return <Chip tone={role}>{roleLabel(role)}</Chip>
}
