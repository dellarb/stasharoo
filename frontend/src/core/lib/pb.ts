import { rememberOidcExpiry } from './oidcSession'
import PocketBase, { getTokenPayload, type RecordModel, type SendOptions } from 'pocketbase'
import {
  authorizationFrom,
  isAuthAttemptUrl,
  isAuthRejection,
  isExpiredSession,
  isStillCurrentSession,
  shouldInvalidateSession,
  SESSION_ENDED_NOTICE,
} from './authGuard'

/**
 * The PocketBase client. CORE FILE.
 *
 * Same-origin by default: in dev Vite proxies /api to PocketBase, in production
 * PocketBase serves this app from pb_public. Apps use `pb` directly for their
 * own collections, and `getApi`/`callApi` for their own hook routes.
 */
export const pb = new PocketBase(import.meta.env.VITE_PB_URL ?? '/')

// Don't cancel overlapping identical requests (StrictMode double-invokes effects).
pb.autoCancellation(false)

// Session invalidation is centralised here, not the SDK default (which clears
// on any 401, notice-less and even when a newer session has replaced the
// token the request was sent with): afterSend reports a 401 to
// invalidateSession, which acts only if that token is still current.
pb.autoClearAuthStore(false)
pb.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
  if (isAuthRejection(response.status) && !isAuthAttemptUrl(response.url)) {
    invalidateSession(authorizationFrom(options?.headers))
  }
  return data
}

const NOTICE_KEY = 'pbb.authNotice'

/** Leave a message for the sign-in screen (survives the sign-out that follows). */
export function leaveSignInNotice(text: string) {
  try {
    sessionStorage.setItem(NOTICE_KEY, text)
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

/** Read and forget the sign-in notice. */
export function takeSignInNotice(): string | null {
  try {
    const text = sessionStorage.getItem(NOTICE_KEY)
    sessionStorage.removeItem(NOTICE_KEY)
    return text
  } catch {
    return null
  }
}

/**
 * End the session `sentToken` belongs to — but only if it is still the
 * current one. A late failure for a previous account's token must not clear
 * whoever signed in since. Leaves the session-ended notice first, so the
 * sign-in screen can show it when the clear lands.
 */
export function invalidateSession(sentToken: string | null | undefined): boolean {
  if (!isStillCurrentSession(sentToken, pb.authStore.token)) return false
  leaveSignInNotice(SESSION_ENDED_NOTICE)
  pb.authStore.clear()
  return true
}

/** invalidateSession, for a failed request: only a 401 ends a session. */
export function invalidateSessionOn401(status: number, sentToken: string | null | undefined): boolean {
  return shouldInvalidateSession(status, sentToken, pb.authStore.token) ? invalidateSession(sentToken) : false
}

/**
 * End the session if its token is present but past expiry. Expiry itself
 * fires no auth-store change, so without this an idle tab keeps rendering
 * the signed-in shell from stale state.
 */
export function expireSessionIfNeeded(): boolean {
  if (!isExpiredSession(pb.authStore.token, pb.authStore.isValid)) return false
  rememberOidcExpiry(pb.authStore.token)
  leaveSignInNotice(SESSION_ENDED_NOTICE)
  pb.authStore.clear()
  return true
}

/** The authenticated `users` record. The auth record *is* the profile. */
export interface AuthUser extends RecordModel {
  email: string
  full_name: string
  phone: string
  role: string
  suspended: boolean
  deleted_at: string
  verified: boolean
  created: string
  updated: string
}

/**
 * When the stored token expires (ms since epoch), or 0 if it carries no
 * `exp`. Client-side decode for refresh scheduling only: the payload is
 * unverified here, and the server enforces the real expiry on every request.
 */
export function tokenExpiryMs(): number {
  const payload = getTokenPayload(pb.authStore.token) as { exp?: number }
  return payload.exp ? payload.exp * 1000 : 0
}

/** The current session's user, or null. */
export function currentUser(): AuthUser | null {
  const record = pb.authStore.record
  return pb.authStore.isValid && record?.collectionName === 'users' ? (record as AuthUser) : null
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** A POST to a hook route (`/api/app/...`). Errors carry the server's message. */
export async function callApi<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) })
}

/** A GET from a hook route. */
export async function getApi<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'GET' })
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const sentToken = pb.authStore.token || null
  if (sentToken) headers.Authorization = sentToken
  const response = await fetch(baseUrl() + path, { ...init, headers })
  const text = await response.text()
  let payload: unknown = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    // non-JSON error page
  }
  if (!response.ok) {
    // A 401 for the exact token we sent ends the session (centralised in
    // invalidateSessionOn401); every other status is the caller's to show.
    invalidateSessionOn401(response.status, sentToken)
    const p = payload as { message?: string; error?: string } | null
    throw new ApiError(response.status, p?.error ?? p?.message ?? `Request failed (${response.status})`)
  }
  return payload as T
}

function baseUrl(): string {
  return (import.meta.env.VITE_PB_URL ?? '/').replace(/\/$/, '')
}

/** A readable message from an SDK or API error. */
export function messageOf(err: unknown, fallback: string): string {
  const data = (err as { response?: { message?: string; data?: Record<string, { message?: string }> } } | null)?.response
  const field = data?.data && Object.values(data.data)[0]?.message
  if (field) return field
  if (data?.message) return data.message
  if (err instanceof Error && err.message) return err.message
  return fallback
}
