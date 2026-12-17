import { useCallback, useMemo, useRef, useState } from 'react'
import type { PillMessage } from '../ui/Pill'

/**
 * The app's pill queue. Kept small on purpose: a pill is a passing
 * notification, not a log — showing three at once is already too many.
 */
export function usePills() {
  const [messages, setMessages] = useState<PillMessage[]>([])
  const nextId = useRef(1)

  // Stable identities: callers put these in effect dependency arrays, and a new
  // function each render would re-run those effects forever.
  const dismiss = useCallback((id: number) => {
    setMessages((prev) => prev.filter((m) => m.id !== id))
  }, [])

  const push = useCallback((message: Omit<PillMessage, 'id'>) => {
    const id = nextId.current++
    // Replace rather than append: two stacked "updated" pills say nothing that
    // one does not, and the region is meant to stay unobtrusive.
    setMessages([{ ...message, id }])
    return id
  }, [])

  return useMemo(() => ({ messages, push, dismiss }), [messages, push, dismiss])
}
