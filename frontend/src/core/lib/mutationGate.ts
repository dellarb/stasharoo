/**
 * A counter of writes that are in flight.
 *
 * The version check reloads the page when a new front end is deployed, but a
 * reload during a save would abandon the request mid-flight and leave the user
 * unsure whether it happened. This is a plain module rather than a context so
 * the API helpers in `lib/*Api.ts` can reach it without prop drilling.
 *
 * `isMutating()` is read synchronously at decision time, so nothing has to
 * re-render for the gate to work.
 */

let pending = 0
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

/** Marks a write as started. Always call the returned release exactly once. */
export function beginMutation(): () => void {
  pending += 1
  notify()
  let released = false
  return () => {
    if (released) return
    released = true
    pending = Math.max(0, pending - 1)
    notify()
  }
}

export function isMutating(): boolean {
  return pending > 0
}

export function subscribeMutations(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Runs `fn` with the gate held, so a version reload cannot interrupt it.
 * A reload is never triggered *by* this; it is only prevented during `fn`.
 */
export async function withMutation<T>(fn: () => Promise<T>): Promise<T> {
  const release = beginMutation()
  try {
    return await fn()
  } finally {
    release()
  }
}
