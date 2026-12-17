/**
 * Detects that a newer front end has been deployed than the one this tab is
 * running.
 *
 * The build ID is baked in at compile time (`__BUILD_ID__`, see `vite.config.ts`)
 * and the same value is served as `/version.json` (fetched with `cache: 'no-store'`), so
 * the probe is never answered from cache. `index.html` is only `no-cache`, which
 * means a *reload* picks up the new code but an open tab never does — hence the
 * navigation check in `useVersionCheck`.
 *
 * A probe failure is "unknown", never "out of date": a flaky network must not
 * reload anyone's page.
 */

// `__BUILD_ID__` is declared in vite-env.d.ts; under `vite dev` it is undefined.
export const CURRENT_BUILD: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev'

/** How long a probe result is reused before asking again. */
const PROBE_FRESH_FOR_MS = 20_000
/** A slow probe must never hold up the app; navigation proceeds regardless. */
const PROBE_TIMEOUT_MS = 4_000
/** At most one automatic reload per tab in this window, so a broken deploy cannot loop. */
const RELOAD_COOLDOWN_MS = 30_000

const RELOADED_KEY = 'pbb.reloadedForBuild'
const RELOADED_AT_KEY = 'pbb.reloadedAt'
const NOTICE_KEY = 'pbb.refreshNotice'

let cachedBuild: string | null = null
let cachedAt = 0
let inFlight: Promise<string | null> | null = null

async function readDeployedBuild(): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      signal: controller.signal,
      // A version probe is not worth credentials or referrer data.
      credentials: 'same-origin',
    })
    if (!res.ok) return null
    const body = (await res.json()) as { build?: unknown }
    return typeof body.build === 'string' && body.build ? body.build : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** The build ID currently deployed, or null when it cannot be determined. */
export async function deployedBuild(): Promise<string | null> {
  const now = Date.now()
  if (cachedBuild && now - cachedAt < PROBE_FRESH_FOR_MS) return cachedBuild
  if (inFlight) return inFlight

  inFlight = readDeployedBuild()
    .then((build) => {
      // Only cache a definite answer; a failed probe is retried next time.
      if (build) {
        cachedBuild = build
        cachedAt = Date.now()
      }
      return build
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode); the cooldown then simply does
    // not apply, which is the pre-existing behaviour.
  }
}

/** True when this tab already reloaded for `build`, so a repeat would loop. */
export function alreadyReloadedFor(build: string): boolean {
  if (read(RELOADED_KEY) !== build) return false
  const at = Number(read(RELOADED_AT_KEY) ?? 0)
  return Date.now() - at < RELOAD_COOLDOWN_MS
}

/**
 * Records that this tab is about to reload for `build`, and leaves a marker so
 * the fresh page can say so once.
 */
export function markReloadFor(build: string): void {
  write(RELOADED_KEY, build)
  write(RELOADED_AT_KEY, String(Date.now()))
  write(NOTICE_KEY, '1')
}

/** True exactly once per reload: consumed so a later navigation does not repeat it. */
export function consumeRefreshNotice(): boolean {
  if (read(NOTICE_KEY) !== '1') return false
  try {
    sessionStorage.removeItem(NOTICE_KEY)
  } catch {
    // Ignored: worst case the pill shows again on the next page.
  }
  return true
}
