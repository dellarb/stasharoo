import { useEffect, useRef, useState } from 'react'
import { finishOidc, finishOidcMfa, oidcCallback, shouldAutoOidc, startOidc } from '../lib/oidc'
import { pb } from '../lib/pb'
import type { ServerConfig } from '../lib/types'
import { Field } from '../ui/Field'
import { Notice } from '../ui/Parts'

export function OidcLogin({ config }: { config: ServerConfig }) {
  const oidc = config.oidc
  const handled = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [mfa, setMfa] = useState<{ id: string; path: string } | null>(null)
  const [email, setEmail] = useState('')
  const [otpId, setOtpId] = useState('')
  const [code, setCode] = useState('')
  const begin = () => {
    setBusy(true); setError('')
    void startOidc().catch(() => { setError('Could not start SSO. Try again or use another sign-in method.'); setBusy(false) })
  }
  useEffect(() => {
    if (!oidc?.enabled || handled.current) return
    handled.current = true
    if (oidcCallback()) {
      setBusy(true)
      void finishOidc(oidc.callbackURL).then(r => {
        if (r.mfaId) setMfa({ id: r.mfaId, path: r.returnPath })
      }).catch(() => setError('SSO could not be completed. Retry or sign in locally to link your account.')).finally(() => setBusy(false))
    } else if (shouldAutoOidc(oidc.autoRedirect)) begin()
    // Run once per sign-in screen. The pending transaction is one-time.
  }, [oidc])
  if (!oidc?.enabled) return null
  async function sendCode(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { setOtpId((await pb.collection('users').requestOTP(email.trim())).otpId) }
    catch (_) { setError('Could not request a verification code.') }
    finally { setBusy(false) }
  }
  async function verify(event: React.FormEvent) {
    event.preventDefault(); if (!mfa) return
    setBusy(true); setError('')
    try { await finishOidcMfa(otpId, code.trim(), mfa.id, mfa.path) }
    catch (_) { setError('Verification failed. Try again.') }
    finally { setBusy(false) }
  }
  return <div className="form-stack">
    {error && <Notice tone="error">{error}</Notice>}
    {mfa ? (otpId ? <form className="form-stack" onSubmit={verify}>
      <Field label="Verification code"><input required value={code} onChange={e => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" /></Field>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>Verify and sign in</button>
    </form> : <form className="form-stack" onSubmit={sendCode}>
      <Field label="Your local account email"><input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>
      <button type="submit" className="btn btn-block" disabled={busy}>Send verification code</button>
    </form>) : <button className="btn btn-block" type="button" disabled={busy} onClick={begin}>
      {busy ? 'Connecting…' : 'Continue with ' + oidc.displayName}
    </button>}
  </div>
}
