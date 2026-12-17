import { getTokenPayload } from 'pocketbase'

// These markers affect browser navigation only, never server authorization.
const origin = 'pbb.oidc.origin'
const renew = 'pbb.oidc.renew'
const skip = 'pbb.oidc.skipAuto'
const pending = 'pbb.oidc.pending'
const signedOut = 'pbb.oidc.signedOut'

function marker(token: string): string {
  const c = getTokenPayload(token) as { id?: string; exp?: number; refreshable?: boolean }
  return c.refreshable === false && c.id && c.exp ? c.id + ':' + c.exp : ''
}

export function markOidcSession(token: string): boolean {
  const value = marker(token)
  if (!value) return false
  try {
    localStorage.setItem(origin, value)
    localStorage.removeItem(signedOut)
  } catch { /* no persistent browser marker */ }
  return true
}

export function isOidcSession(token: string): boolean {
  try { const value = marker(token); return !!value && localStorage.getItem(origin) === value }
  catch { return false }
}

export function rememberOidcExpiry(token: string) {
  if (!isOidcSession(token)) return
  try { sessionStorage.setItem(renew, '1') } catch { /* fall back to explicit login */ }
}

export function suppressOidcOnLogout() {
  try {
    sessionStorage.setItem(skip, '1')
    sessionStorage.removeItem(renew)
    sessionStorage.removeItem(pending)
    localStorage.removeItem(origin)
    localStorage.setItem(signedOut, '1')
  } catch { /* existing local logout must always succeed */ }
}

export function signedOutOfOidc(): boolean {
  try { return localStorage.getItem(signedOut) === '1' } catch { return false }
}
