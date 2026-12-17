import { useCallback, useEffect, useState } from 'react'
import { isOidcSession, suppressOidcOnLogout } from './oidcSession'
import { refreshSession, renewalDue } from './authGuard'
import {
  currentUser,
  expireSessionIfNeeded,
  getApi,
  invalidateSessionOn401,
  leaveSignInNotice,
  pb,
  takeSignInNotice,
  tokenExpiryMs,
  type AuthUser,
} from './pb'
import type { Profile, ServerConfig } from './types'

export { leaveSignInNotice }

export interface AuthState {
  config: ServerConfig | null
  profile: Profile | null
  loading: boolean
  /** Shown on the sign-in screen, e.g. after a session was ended server-side. */
  notice: string | null
  signOut: () => Promise<void>
  reload: () => Promise<void>
}

/**
 * Loads the public server config and tracks the session. CORE FILE.
 *
 * The stored session is re-validated against the server on load (auth-refresh),
 * so a suspended or deleted account, whose tokens the server has revoked, is
 * signed out instead of being shown a stale shell.
 *
 * Sliding renewal: while signed in, the token is refreshed again once less
 * than half its lifetime (AUTH_SESSION_HOURS, capped at a day) remains,
 * checked periodically and on wake/focus. A browser that stays open keeps its
 * session; one closed or asleep for longer than the token's lifetime signs in
 * again. AUTH_IDLE_MINUTES (useIdleSignOut) is the separate, opt-in limit on
 * an open but unattended browser. The last-refresh stamp in localStorage is
 * shared by every tab, so parallel tabs do not stampede auth-refresh.
 */
export function useAuth(): AuthState {
  const [config, setConfig] = useState<ServerConfig | null>(null)
  const [profile, setProfile] = useState<Profile | null>(() => toProfile(currentUser()))
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<string | null>(() => takeSignInNotice())

  const reload = useCallback(async () => {
    const snapshotToken = pb.authStore.token
    if (snapshotToken && pb.authStore.isValid) {
      try {
        // The SDK's authRefresh() saves its result unconditionally, which
        // would resurrect this session if the user signed out while it was
        // in flight (or overwrite a different account that signed in
        // since). refreshSession saves only if the snapshot token is still
        // current; a discarded result leaves the store exactly as it is.
        const outcome = await refreshSession({
          snapshotToken,
          currentToken: () => pb.authStore.token,
          request: () =>
            pb.send<{ token: string; record: AuthUser }>('/api/collections/users/auth-refresh', { method: 'POST' }),
          save: (r) => pb.authStore.save(r.token, r.record),
        })
        if (outcome.applied) localStorage.setItem(REFRESH_KEY, String(Date.now()))
      } catch (err) {
        const status = (err as { status?: number }).status
        // 401 only: the server no longer accepts this session (revoked,
        // suspended, deleted — all refused as 401). 429 (rate limited),
        // 5xx and network errors are transient and keep the cached session;
        // the stamp above still throttles the next attempt.
        invalidateSessionOn401(status ?? 0, snapshotToken)
      }
    } else if (snapshotToken) {
      // A stored token already past its expiry (e.g. the browser reopened
      // after a long lapse): end it cleanly, with the notice.
      expireSessionIfNeeded()
    }
    setProfile(toProfile(currentUser()))
  }, [])

  useEffect(() => {
    let active = true
    // Token expiry fires no auth-store change, so arm a timer for it;
    // re-armed on every store change (sign-in, refresh, cross-tab sync).
    // Firing goes through expireSessionIfNeeded, which re-checks validity,
    // so an early fire (clock skew) clears nothing.
    let expiryTimer: number | undefined
    const armExpiry = () => {
      window.clearTimeout(expiryTimer)
      const exp = tokenExpiryMs()
      if (!exp) return
      expiryTimer = window.setTimeout(() => expireSessionIfNeeded(), Math.max(exp - Date.now(), 0) + 100)
    }
    void (async () => {
      try {
        const cfg = await getApi<ServerConfig>('/api/app/config')
        if (active) setConfig(cfg)
      } catch {
        if (active) setNotice('Cannot reach the server. Try again shortly.')
      }
      await reload()
      if (active) setLoading(false)
    })()
    const unsubscribe = pb.authStore.onChange(() => {
      if (!active) return
      armExpiry()
      setProfile(toProfile(currentUser()))
      setNotice(pb.authStore.isValid ? null : takeSignInNotice())
      if (!pb.authStore.isValid) localStorage.removeItem(REFRESH_KEY)
    })
    armExpiry()
    return () => {
      active = false
      window.clearTimeout(expiryTimer)
      unsubscribe()
    }
  }, [reload])

  // Sliding renewal (see the header comment). Runs for the life of the app;
  // each tick is a no-op unless a valid token is near expiry and no tab has
  // refreshed recently.
  const sessionHours = config?.sessionHours ?? 0
  useEffect(() => {
    const tick = () => {
      // Backstop for the expiry timer (sleep, throttled timers): an expired
      // token ends the session instead of leaving stale signed-in state.
      if (expireSessionIfNeeded()) return
      if (!pb.authStore.isValid || isOidcSession(pb.authStore.token)) return
      const lastRefresh = Number(localStorage.getItem(REFRESH_KEY) || 0)
      if (!renewalDue({ exp: tokenExpiryMs(), now: Date.now(), sessionHours, lastRefresh })) return
      // Stamp before refreshing: every tab shares localStorage, so parallel
      // tabs see the stamp and skip instead of stampeding auth-refresh.
      localStorage.setItem(REFRESH_KEY, String(Date.now()))
      void reload()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    const timer = window.setInterval(tick, REFRESH_CHECK_MS)
    window.addEventListener('focus', tick)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', tick)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [reload, sessionHours])

  const signOut = useCallback(async () => {
    suppressOidcOnLogout()
    pb.authStore.clear()
  }, [])

  return { config, profile, loading, notice, signOut, reload }
}

function toProfile(user: AuthUser | null): Profile | null {
  if (!user) return null
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name || null,
    phone: user.phone || null,
    role: user.role,
    verified: user.verified,
    created: user.created,
    updated: user.updated,
  }
}

const REFRESH_KEY = 'pbb.lastRefresh'
const REFRESH_CHECK_MS = 5 * 60_000

