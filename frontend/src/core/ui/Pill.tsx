import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'

export type PillTone = 'ok' | 'error' | 'info'

const TONE_ICON: Record<PillTone, IconName> = {
  ok: 'check',
  error: 'alert',
  info: 'refresh',
}

/**
 * A transient message pinned to the top of the viewport.
 *
 * Use this for things that are global and momentary — "page updated", a
 * background failure — and `Notice` for a message that belongs inline in the
 * page next to the thing it is about. Errors stay until dismissed; a
 * confirmation fades on its own.
 */
export function Pill({
  tone,
  children,
  action,
  onDismiss,
  autoHideMs,
}: {
  tone: PillTone
  children: React.ReactNode
  /** e.g. a "Refresh now" button, for a message that needs a decision. */
  action?: React.ReactNode
  onDismiss?: () => void
  /** Milliseconds before it fades. Omit to keep it until dismissed. */
  autoHideMs?: number
}) {
  // Held in a ref so a caller passing an inline arrow does not restart the
  // countdown on every render — which would mean it never fires.
  const dismiss = useRef(onDismiss)
  useEffect(() => {
    dismiss.current = onDismiss
  }, [onDismiss])
  useEffect(() => {
    if (!autoHideMs) return
    const timer = setTimeout(() => dismiss.current?.(), autoHideMs)
    return () => clearTimeout(timer)
  }, [autoHideMs])

  return (
    <div className={`pill pill-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={TONE_ICON[tone]} size={18} />
      <span className="pill-text">{children}</span>
      {action}
      {onDismiss && tone === 'error' && (
        <button type="button" className="pill-close" onClick={onDismiss} aria-label="Dismiss">
          <Icon name="x" size={16} />
        </button>
      )}
    </div>
  )
}

export interface PillMessage {
  id: number
  tone: PillTone
  text: React.ReactNode
  autoHideMs?: number
  action?: React.ReactNode
}

/**
 * Renders the pills above the app in a fixed region. One region for the whole
 * app keeps stacking order and screen-reader order predictable.
 */
export function PillRegion({
  messages,
  onDismiss,
}: {
  messages: PillMessage[]
  onDismiss: (id: number) => void
}) {
  if (messages.length === 0) return null
  return createPortal(
    <div className="pill-region">
      {messages.map((m) => (
        <Pill
          key={m.id}
          tone={m.tone}
          autoHideMs={m.autoHideMs}
          action={m.action}
          onDismiss={() => onDismiss(m.id)}
        >
          {m.text}
        </Pill>
      ))}
    </div>,
    document.body,
  )
}
