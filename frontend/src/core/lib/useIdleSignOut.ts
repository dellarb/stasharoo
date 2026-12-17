import { useEffect } from 'react'
import { pb } from './pb'
import { leaveSignInNotice } from './useAuth'

/**
 * Signs the browser out after `minutes` without activity (server setting
 * AUTH_IDLE_MINUTES, 0 = never). CORE FILE.
 *
 * For shared workstations: the token lives in localStorage, so a session left
 * open is usable by the next person. The last-activity time is kept in
 * localStorage too, shared by every tab, so working in one tab keeps the others
 * open, and a browser reopened after the limit is signed out on load.
 */
const KEY = 'pbb.lastActivity'
const CHECK_MS = 30_000
const WRITE_MS = 10_000
const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

// A fresh sign-in starts the clock; a cleared session forgets it. Refreshes
// (valid -> valid) are not activity.
let wasValid = pb.authStore.isValid
pb.authStore.onChange(() => {
  const valid = pb.authStore.isValid
  if (valid && !wasValid) localStorage.setItem(KEY, String(Date.now()))
  if (!valid) localStorage.removeItem(KEY)
  wasValid = valid
})

export function useIdleSignOut(minutes: number, active: boolean, signOut: () => Promise<void>) {
  useEffect(() => {
    if (!active || !minutes) return
    const limit = minutes * 60_000
    let written = 0

    const touch = () => {
      const now = Date.now()
      if (now - written < WRITE_MS) return
      written = now
      localStorage.setItem(KEY, String(now))
    }
    const check = () => {
      const last = Number(localStorage.getItem(KEY) || 0)
      if (last && Date.now() - last > limit) {
        leaveSignInNotice(`Signed out after ${minutes} minutes without activity.`)
        void signOut()
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') check()
    }

    check()
    if (!localStorage.getItem(KEY)) touch()
    for (const ev of EVENTS) window.addEventListener(ev, touch, { passive: true })
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(check, CHECK_MS)
    return () => {
      for (const ev of EVENTS) window.removeEventListener(ev, touch)
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [minutes, active, signOut])
}
