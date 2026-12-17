import { useEffect, useState } from 'react'
import { callApi, getApi, messageOf, pb } from '../lib/pb'
import { confirmForLink, startOidc, type LinkStep } from '../lib/oidc'
import { useSession } from '../lib/session'
import { Field } from '../ui/Field'
import { Notice } from '../ui/Parts'

type Step = { kind: 'idle' } | { kind: 'password' } | { kind: 'code'; otpId: string; mfaId?: string }

/**
 * Link or unlink the signed-in user's SSO identity. CORE FILE. Linking asks
 * for a fresh local sign-in first; the server refuses a link without the
 * one-time grant that sign-in returns.
 */
export function OidcAccountLink() {
  const { profile, config, signOut } = useSession()
  const hasPassword = config.authMethods.includes('password')
  const [linked, setLinked] = useState<boolean | null>(null)
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void getApi<{ linked: boolean; available: boolean }>('/api/app/oidc/me').then(r => {
      if (live && (r.available || r.linked)) setLinked(r.linked)
    }).catch(() => { if (live) setError('Could not check your SSO identity.') })
    return () => { live = false }
  }, [])

  async function run(fn: () => Promise<void>, fallback: string) {
    setBusy(true); setError('')
    try { await fn() } catch (err) { setError(messageOf(err, fallback)); setBusy(false) }
  }
  async function sendCode(mfaId?: string) {
    const { otpId } = await pb.collection('users').requestOTP(profile.email)
    setCode(''); setStep({ kind: 'code', otpId, mfaId }); setBusy(false)
  }
  async function next(result: LinkStep) {
    if ('grant' in result) return startOidc({ grant: result.grant })
    await sendCode(result.mfaId)
  }
  const begin = () => hasPassword ? setStep({ kind: 'password' }) : void run(() => sendCode(), 'Could not send a verification code.')

  if (linked === null) return error ? <section className="panel"><Notice tone="error">{error}</Notice></section> : null
  return <section className="panel">
    <h2>Single sign-on</h2>
    {linked ? <>
      <p>Your account is linked to the identity provider.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => {
        if (!window.confirm('Unlink single sign-on?\n\nThis signs you out everywhere; sign in again with your local account.')) return
        void run(async () => { await callApi('/api/app/oidc/unlink'); await signOut() }, 'Could not unlink.')
      }}>Unlink</button>
    </> : step.kind === 'idle' ? <>
      <p>Link your identity-provider account to this account. You will confirm your local sign-in first.</p>
      <button type="button" className="btn" disabled={busy} onClick={begin}>Link my account</button>
    </> : step.kind === 'password' ? <form className="form-stack" onSubmit={e => {
      e.preventDefault()
      void run(async () => next(await confirmForLink({ identity: profile.email, password }, 'auth-with-password')), 'Password not accepted.')
    }}>
      <Field label="Confirm your password"><input type="password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <button type="submit" className="btn btn-primary" disabled={busy}>Continue</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setStep({ kind: 'idle' })}>Cancel</button>
    </form> : <form className="form-stack" onSubmit={e => {
      e.preventDefault()
      void run(async () => next(await confirmForLink({ otpId: step.otpId, password: code.trim(), ...(step.mfaId ? { mfaId: step.mfaId } : {}) }, 'auth-with-otp')), 'Code not accepted.')
    }}>
      <p>We emailed a code to {profile.email}.</p>
      <Field label="Verification code"><input required value={code} onChange={e => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" /></Field>
      <button type="submit" className="btn btn-primary" disabled={busy}>Continue</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setStep({ kind: 'idle' })}>Cancel</button>
    </form>}
    {error && <Notice tone="error">{error}</Notice>}
  </section>
}
