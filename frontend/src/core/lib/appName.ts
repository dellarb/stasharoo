import { useSyncExternalStore } from 'react'

/**
 * The app name from the server (APP_NAME / app_config.appName). CORE FILE.
 * Set once by App after /api/app/config loads; also sets document.title.
 */
let name = ''
const listeners = new Set<() => void>()

export function setAppName(next: string) {
  if (next === name) return
  name = next
  document.title = next
  listeners.forEach((l) => l())
}

export function useAppName(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => name,
  )
}
