import { useEffect, useRef, useState } from 'react'
import { app } from '../../app.config'
import { messageOf, pb } from '../lib/pb'
import type { ServerConfig } from '../lib/types'
import { Field } from '../ui/Field'
import { Notice } from '../ui/Parts'
import { OidcLogin } from './OidcLogin'
import { AuthLayout } from './AuthLayout'

/**
 * Every signed-out screen. CORE FILE.
 *
 * Methods come from the server (AUTH_METHODS): password, and/or "otp" (an
 * emailed magic link that also shows a 6-digit code). When AUTH_MFA applies to
 * the account, PocketBase answers the first factor with an `mfaId`; the other
 * factor then completes the sign-in.
 *
 * Links land on hash routes so PocketBase's SPA fallback always serves the app:
 *   #/auth/reset/<token>                  invite or password reset
 *   #/auth/otp/<otpId>/<code>             magic link
 *   #/auth/confirm-verification/<token>   email verification
 *   #/auth/forgot                         forgot-password form
 */
type Step =
  | { kind: 'signin' }
  | { kind: 'forgot' }
  | { kind: 'reset'; token: string }
  | { kind: 'code'; otpId: string; mfaId?: string }
  | { kind: 'mfa-password'; mfaId: string }

export function AuthForm({ config, notice }: { config: ServerConfig; notice?: string | null }) {
  const hasPassword = config.authMethods.includes('password')
  const hasOtp = config.authMethods.includes('otp')
  const [step, setStep] = useState<Step>(() => stepFromHash())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const handled = useRef(false)

  function go(next: Step, hash = '') {
    if (window.location.hash !== hash) window.history.replaceState(null, '', window.location.pathname + hash)
    setStep(next)
    setError(null)
    setPassword('')
    setCode('')
  }

  /** Run an auth call; an MFA challenge moves on to the other factor. */
  async function attempt(fn: () => Promise<unknown>, onMfa: (mfaId: string) => Promise<void> | void) {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await fn()
      window.history.replaceState(null, '', window.location.pathname)
    } catch (err) {
      const mfaId = (err as { response?: { mfaId?: string } }).response?.mfaId
      if (mfaId) await onMfa(mfaId)
      else setError(messageOf(err, 'Sign-in failed.'))
    }
    setBusy(false)
  }

  // Links: complete magic-link sign-in or email verification on arrival.
  useEffect(() => {
    if (handled.current) return
    handled.current = true
    const otp = window.location.hash.match(/^#\/auth\/otp\/([A-Za-z0-9]+)\/([0-9A-Za-z]+)$/)
    if (otp) {
      void attempt(
        () => pb.collection('users').authWithOTP(otp[1], otp[2]),
        (mfaId) => go({ kind: 'mfa-password', mfaId }),
      )
      return
    }
    const verify = window.location.hash.match(/^#\/auth\/confirm-verification\/([A-Za-z0-9._~-]+)$/)
    if (verify) {
      void pb.collection('users').confirmVerification(verify[1])
        .then(() => setMessage('Email verified. You can sign in.'))
        .catch((err) => setError(messageOf(err, 'This verification link is invalid or has expired.')))
        .finally(() => window.history.replaceState(null, '', window.location.pathname))
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- run once, on arrival
  }, [])

  async function requestCode(mfaId?: string) {
    const target = email.trim()
    if (!target) {
      setError('Enter your email address first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const { otpId } = await pb.collection('users').requestOTP(target)
      go({ kind: 'code', otpId, mfaId })
      setMessage(mfaId
        ? 'We emailed you a code to confirm it’s you.'
        : 'Check your email for a sign-in link. You can also type the code here.')
    } catch (err) {
      setError(messageOf(err, 'Could not send the email. Try again shortly.'))
    }
    setBusy(false)
  }

  function signInWithPassword(event: React.FormEvent) {
    event.preventDefault()
    void attempt(
      () => pb.collection('users').authWithPassword(email.trim(), password),
      (mfaId) => requestCode(mfaId),
    )
  }

  function signInWithCode(event: React.FormEvent, otpId: string, mfaId?: string) {
    event.preventDefault()
    void attempt(
      // The SDK replaces (not merges) its body with options.body, so send it whole.
      () => pb.collection('users').authWithOTP(otpId, code.trim(), mfaId ? { body: { otpId, password: code.trim(), mfaId } } : undefined),
      (next) => go({ kind: 'mfa-password', mfaId: next }),
    )
  }

  function finishWithPassword(event: React.FormEvent, mfaId: string) {
    event.preventDefault()
    void attempt(
      () => pb.collection('users').authWithPassword(email.trim(), password, { body: { identity: email.trim(), password, mfaId } }),
      () => setError('Sign-in could not be completed. Start again.'),
    )
  }

  async function sendReset(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await pb.collection('users').requestPasswordReset(email.trim())
    } catch (err) {
      // PocketBase does not reveal unknown emails; anything else is a real failure.
      const status = (err as { status?: number }).status
      if (status !== 400 && status !== 404) {
        setError(messageOf(err, 'Could not reach the server. Try again shortly.'))
        setBusy(false)
        return
      }
    }
    setMessage('If that email has an account, a reset link is on its way.')
    setBusy(false)
  }

  async function setNewPassword(event: React.FormEvent, token: string) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await pb.collection('users').confirmPasswordReset(token, password, password)
      go({ kind: 'signin' })
      setMessage('Password set. You can now sign in.')
    } catch (err) {
      setError(messageOf(err, 'This link is invalid or has expired. Ask for a new one.'))
    }
    setBusy(false)
  }

  const feedback = (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {message && <Notice tone="ok">{message}</Notice>}
    </>
  )
  const back = (
    <p>
      <button type="button" className="btn-link" onClick={() => go({ kind: 'signin' })}>
        Back to sign in
      </button>
    </p>
  )
  const emailField = (
    <Field label="Email">
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
    </Field>
  )

  if (step.kind === 'reset') {
    return (
      <AuthLayout title="Set your password" lead="Choose a password for your account.">
        <form onSubmit={(e) => setNewPassword(e, step.token)} className="form-stack">
          <Field label="New password" hint="At least 8 characters.">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" />
          </Field>
          {feedback}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Saving…' : 'Set password'}
          </button>
        </form>
        {back}
      </AuthLayout>
    )
  }

  if (step.kind === 'forgot') {
    return (
      <AuthLayout title="Reset your password" lead="We’ll email a reset link if an account exists.">
        <form onSubmit={sendReset} className="form-stack">
          {emailField}
          {feedback}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
        {back}
      </AuthLayout>
    )
  }

  if (step.kind === 'code') {
    return (
      <AuthLayout title={step.mfaId ? 'Confirm it’s you' : 'Check your email'} lead={email ? `Sent to ${email}.` : undefined}>
        <form onSubmit={(e) => signInWithCode(e, step.otpId, step.mfaId)} className="form-stack">
          <Field label="Code from the email">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
            />
          </Field>
          {feedback}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Checking…' : 'Continue'}
          </button>
        </form>
        {back}
      </AuthLayout>
    )
  }

  if (step.kind === 'mfa-password') {
    return (
      <AuthLayout title="One more step" lead="Enter your email and password to finish signing in.">
        <form onSubmit={(e) => finishWithPassword(e, step.mfaId)} className="form-stack">
          {emailField}
          <Field label="Password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </Field>
          {feedback}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {back}
      </AuthLayout>
    )
  }

  const text = app.signIn ?? {}
  const Note = text.note === undefined ? 'Accounts are by invitation only. Ask an administrator if you need access.' : text.note
  return (
    <AuthLayout title={text.title ?? 'Sign in'} lead={text.lead}>
      {config.oidc?.enabled && <OidcLogin config={config} />}
      {hasPassword ? (
        <form onSubmit={signInWithPassword} className="form-stack">
          {emailField}
          <Field label="Password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </Field>
          {feedback}
          {notice && <Notice tone="info">{notice}</Notice>}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          {hasOtp && (
            <button type="button" className="btn btn-block" disabled={busy} onClick={() => void requestCode()}>
              Email me a sign-in link instead
            </button>
          )}
        </form>
      ) : hasOtp ? (
        <form onSubmit={(e) => { e.preventDefault(); void requestCode() }} className="form-stack">
          {emailField}
          {feedback}
          {notice && <Notice tone="info">{notice}</Notice>}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Sending…' : 'Email me a sign-in link'}
          </button>
        </form>
      ) : null}

      {hasPassword && (
        <p>
          <button type="button" className="btn-link" onClick={() => go({ kind: 'forgot' }, '#/auth/forgot')} disabled={busy}>
            Forgot your password?
          </button>
        </p>
      )}
      {typeof Note === 'string' ? <p className="muted small">{Note}</p> : Note ? <Note /> : null}
    </AuthLayout>
  )
}

function stepFromHash(): Step {
  const hash = window.location.hash
  const reset = hash.match(/^#\/auth\/reset\/([A-Za-z0-9._~-]+)$/)
  if (reset) return { kind: 'reset', token: reset[1] }
  if (hash === '#/auth/forgot') return { kind: 'forgot' }
  return { kind: 'signin' }
}

/** True while the URL carries an auth link that must be handled even when signed in. */
export function isAuthLink(): boolean {
  return /^#\/auth\/(reset|forgot|otp|confirm-verification)(\/|$)/.test(window.location.hash)
}
