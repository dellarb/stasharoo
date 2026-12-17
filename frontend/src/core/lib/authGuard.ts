/**
 * Session-invalidation decisions shared by every transport (PocketBase SDK,
 * `getApi`/`callApi`, raw fetch, and any app-owned client for its own auth
 * collection, which reuses these with its own PocketBase instance). CORE FILE.
 *
 * Pure and dependency-free on purpose: `tests/frontend.auth.test.mjs` imports
 * this module directly in Node, so it must not touch the DOM, `import.meta`,
 * or the PocketBase client. Everything here is erasable TypeScript only.
 *
 * The rule everywhere: a session ends only on a 401 the *current* session
 * provoked. 403 means "signed in but not allowed this" and 404 means
 * "not yours to see" (the server scopes records that way) — neither ends a
 * session. 429/5xx/network failures are transient and never end one either.
 */

export const SESSION_ENDED_NOTICE = 'Your session has ended. Please sign in again.'

/** The server rejected the credential itself: the session is over. */
export function isAuthRejection(status: number | null | undefined): boolean {
  return status === 401
}

/**
 * True when the session a request was sent with is still the session in the
 * store. Guards every save/clear against completing after sign-out or after
 * a different account signed in on the same browser.
 */
export function isStillCurrentSession(sentToken: string | null | undefined, currentToken: string): boolean {
  return !!sentToken && sentToken === currentToken
}

/** End the session iff this failure was a 401 carried by the current token. */
export function shouldInvalidateSession(
  status: number | null | undefined,
  sentToken: string | null | undefined,
  currentToken: string,
): boolean {
  return isAuthRejection(status) && isStillCurrentSession(sentToken, currentToken)
}

/** A stored token is present but already past its expiry. */
export function isExpiredSession(token: string, isValid: boolean): boolean {
  return !!token && !isValid
}

/**
 * Auth-attempt endpoints return 401 for ordinary reasons that are not a dead
 * session (wrong password, the MFA challenge, a bad refresh the caller is
 * about to handle). Central 401 handling skips them.
 */
export function isAuthAttemptUrl(url: string): boolean {
  return url.includes('/auth-with-') || url.includes('/auth-refresh')
}

/** The Authorization value a request was sent with, from any header shape. */
export function authorizationFrom(headers: unknown): string | null {
  if (!headers) return null
  const maybeGet = headers as { get?: unknown }
  if (typeof maybeGet.get === 'function') {
    try {
      return (maybeGet.get as (name: string) => string | null)('Authorization')
    } catch {
      return null
    }
  }
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'authorization') return String(pair[1] ?? '') || null
    }
    return null
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === 'authorization') return typeof value === 'string' && value ? value : null
  }
  return null
}

export interface RefreshOutcome<R> {
  applied: boolean
  result: R | null
}

/**
 * Run a token refresh and save its result only if the session it started
 * with is still the current one. A refresh that resolves after sign-out (or
 * after another account signed in) is discarded — never saved, and the
 * current store is left untouched, since it may be someone else's session.
 * A rejected request propagates to the caller, which decides (401 ends the
 * session; 429 and friends do not).
 */
export async function refreshSession<R>(args: {
  snapshotToken: string
  currentToken: () => string
  request: () => Promise<R>
  save: (result: R) => void
}): Promise<RefreshOutcome<R>> {
  const result = await args.request()
  if (!isStillCurrentSession(args.snapshotToken, args.currentToken())) return { applied: false, result: null }
  args.save(result)
  return { applied: true, result }
}

export const RENEW_MIN_GAP_MS = 5 * 60_000
const RENEW_MAX_WINDOW_MS = 24 * 3600_000

/**
 * Sliding renewal: refresh once less than half the session lifetime (capped
 * at a day) remains, unless any tab refreshed within RENEW_MIN_GAP_MS. All
 * times in ms; `exp` 0 (no expiry claim) or an unknown lifetime never renews.
 */
export function renewalDue(args: { exp: number; now: number; sessionHours: number; lastRefresh: number }): boolean {
  const windowMs = Math.min(RENEW_MAX_WINDOW_MS, (args.sessionHours * 3600_000) / 2)
  if (!args.exp || !(windowMs > 0)) return false
  if (args.exp <= args.now) return false // expired: ending it is someone else's job
  if (args.exp - args.now > windowMs) return false
  return args.now - args.lastRefresh >= RENEW_MIN_GAP_MS
}

export const FILE_TOKEN_TTL_MS = 60_000

/** Identity a cached file token belongs to: the account and credential it was minted for. */
export function fileTokenOwner(token: string | null | undefined, recordId: string | null | undefined): string {
  return `${recordId ?? ''}|${token ?? ''}`
}

/** One cached protected-file token, valid only for the owner it was minted for. */
export class FileTokenCache {
  #entry: { value: string; at: number; owner: string } | null = null

  clear(): void {
    this.#entry = null
  }

  get(owner: string, now: number, ttlMs: number = FILE_TOKEN_TTL_MS): string | null {
    const entry = this.#entry
    if (!entry || entry.owner !== owner || now - entry.at > ttlMs) return null
    return entry.value
  }

  set(value: string, owner: string, now: number): void {
    this.#entry = { value, at: now, owner }
  }
}

/**
 * A file token for the *current* owner. The owner can change while a token
 * is being minted (sign-out, account switch on a shared browser); a token
 * minted for the previous owner is discarded and re-minted for whoever is
 * current now — which, signed out, fails at the server as it should.
 */
export async function fetchFileToken(args: {
  cache: FileTokenCache
  owner: () => string
  fetchToken: () => Promise<string>
  now?: () => number
  ttlMs?: number
}): Promise<string> {
  const now = args.now ?? Date.now
  for (;;) {
    const owner = args.owner()
    const cached = args.cache.get(owner, now(), args.ttlMs)
    if (cached) return cached
    const value = await args.fetchToken()
    if (args.owner() !== owner) continue
    if (!value) throw new Error('Could not get a file token.')
    args.cache.set(value, owner, now())
    return value
  }
}
