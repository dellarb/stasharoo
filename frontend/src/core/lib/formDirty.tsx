import { useEffect, useRef } from 'react'

/**
 * A process-wide "an unsaved form is open" signal.
 *
 * The version check reloads on navigation, which quietly discards a half-typed
 * form. Rather than thread a prop from every form page up to `Shell`, a form
 * declares itself dirty here and the check consults the flag before reloading.
 *
 * Counted rather than boolean: two forms can be mounted at once (a page and its
 * dialog), and whichever unmounts first must not clear the other's flag.
 *
 * A released flag lingers for `LINGER_MS`. Navigating away from a dirty form
 * unmounts it and lands on the new route in the same commit, so a flag that
 * vanished on unmount would let the version check reload exactly when it should
 * not — the user may be heading back to that form with the browser's Back
 * button, and the reload would have thrown their edit away.
 */

const LINGER_MS = 2_000

let activeForms = 0
let releasedAt = 0

export function isFormDirty(): boolean {
  if (activeForms > 0) return true
  return releasedAt > 0 && Date.now() - releasedAt < LINGER_MS
}

function release() {
  activeForms = Math.max(0, activeForms - 1)
  if (activeForms === 0) releasedAt = Date.now()
}

/**
 * Registers unsaved changes for as long as `dirty` is true, and while the
 * component is mounted. Safe to call on every render of a form page.
 *
 * The counter moves in effects, not during render: the flag is only read later,
 * from a navigation handler, so it does not need updating within the render
 * pass, and mutating shared state while rendering would make the render impure.
 * Typing is its own commit, so the flag is always current by the time a link is
 * clicked.
 */
export function useFormDirty(dirty: boolean): void {
  const acquired = useRef(false)

  useEffect(() => {
    if (dirty && !acquired.current) {
      acquired.current = true
      activeForms += 1
      releasedAt = 0
    } else if (!dirty && acquired.current) {
      acquired.current = false
      release()
    }
  }, [dirty])

  // Leaving the page must not leave the flag stuck on forever.
  useEffect(
    () => () => {
      if (acquired.current) {
        acquired.current = false
        release()
      }
    },
    [],
  )
}
