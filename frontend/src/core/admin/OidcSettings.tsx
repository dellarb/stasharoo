import { useEffect, useState } from 'react'
import { callApi, getApi } from '../lib/pb'
import { Field } from '../ui/Field'
import { Notice } from '../ui/Parts'

type Config = {
  enabled: boolean; displayName: string; issuer: string; clientId: string
  autoRedirect: boolean; autoLink: boolean; trustProviderMfa: boolean; sessionMaxMinutes: number
}
type Editable = Pick<Config, 'enabled' | 'displayName' | 'autoRedirect' | 'sessionMaxMinutes'>
type View = { values: Config; managed: Record<string, boolean>; hasSecret: boolean; errors: string[]
  validationErrors: string[]; callbackURL: string; active: boolean; lastError: string }

const yes = (v: boolean) => (v ? 'yes' : 'no')

/**
 * OIDC settings. CORE FILE. The provider and its trust settings come from the
 * environment and are shown read-only; admins edit presentation and session
 * length. Saving applies at once (the server re-runs discovery).
 */
export function OidcSettings() {
  const [view, setView] = useState<View | null>(null)
  const [changes, setChanges] = useState<Partial<Editable>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    let live = true
    void getApi<View>('/api/app/admin/oidc').then(r => { if (live) setView(r) }).catch(() => { if (live) setError('Could not load SSO settings.') })
    return () => { live = false }
  }, [])
  if (!view) return error ? <section className="panel"><Notice tone="error">{error}</Notice></section> : null
  const values = { ...view.values, ...changes }
  const configured = !!view.values.issuer && !!view.values.clientId && view.hasSecret
  function change<K extends keyof Editable>(key: K, value: Editable[K]) {
    setChanges(old => ({ ...old, [key]: value })); setSaved(false)
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setSaved(false); setError('')
    try {
      const result = await callApi<View>('/api/app/admin/oidc', changes)
      setView(result); setChanges({}); setSaved(true)
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save SSO settings.') }
    finally { setBusy(false) }
  }
  const managed = (key: keyof Config) => view.managed[key] ? ' (set in the environment)' : ''
  return <section className="panel" aria-labelledby="oidc-settings-h">
    <h2 id="oidc-settings-h">Single sign-on (OIDC)</h2>
    <p>Status: <strong>{view.active ? 'active' : values.enabled ? 'not active' : 'off'}</strong></p>
    {view.lastError && <Notice tone={view.active ? 'info' : 'error'}>{view.lastError}</Notice>}
    {!configured && <Notice tone="info">The operator sets the provider in the environment: OIDC_ISSUER_URL, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET.</Notice>}
    <dl className="facts">
      <dt>Issuer</dt><dd>{view.values.issuer || '—'}</dd>
      <dt>Client ID</dt><dd>{view.values.clientId || '—'}</dd>
      <dt>Client secret</dt><dd>{view.hasSecret ? 'set' : 'not set'}</dd>
      <dt>Link accounts by verified email</dt><dd>{yes(view.values.autoLink)}</dd>
      <dt>Trust the provider's MFA</dt><dd>{yes(view.values.trustProviderMfa)}</dd>
    </dl>
    <form className="form-stack" onSubmit={save}>
      <label><input type="checkbox" checked={values.enabled} disabled={view.managed.enabled || (!configured && !values.enabled)}
        onChange={e => change('enabled', e.target.checked)} /> {'Enable single sign-on' + managed('enabled')}</label>
      <label><input type="checkbox" checked={values.autoRedirect} disabled={view.managed.autoRedirect}
        onChange={e => change('autoRedirect', e.target.checked)} /> {'Send the sign-in page straight to the provider' + managed('autoRedirect')}</label>
      <Field label={'Provider name on the sign-in button' + managed('displayName')}>
        <input value={values.displayName} disabled={view.managed.displayName} onChange={e => change('displayName', e.target.value)} />
      </Field>
      <Field label={'SSO session length (minutes, not renewable)' + managed('sessionMaxMinutes')}>
        <input type="number" min={1} max={1440} required value={values.sessionMaxMinutes} disabled={view.managed.sessionMaxMinutes}
          onChange={e => change('sessionMaxMinutes', Number(e.target.value))} />
      </Field>
      <Field label="Callback URL (register it at the provider)"><input readOnly value={view.callbackURL} /></Field>
      <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(view.callbackURL)}>Copy callback URL</button>
      {[...view.errors, ...view.validationErrors].map((message, i) => <Notice key={i} tone="error">{message}</Notice>)}
      {error && <Notice tone="error">{error}</Notice>}
      {saved && <Notice tone="ok">Saved and applied.</Notice>}
      <button type="submit" className="btn btn-primary" disabled={busy || Object.keys(changes).length === 0}>Save</button>
    </form>
  </section>
}
