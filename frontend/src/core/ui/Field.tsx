import { cloneElement, useId } from 'react'

/**
 * A labelled control. The label wraps the control, so clicking it focuses the
 * input and screen readers announce them together; the hint is linked with
 * aria-describedby.
 */
export function Field({
  label,
  hint,
  wide,
  children,
}: {
  label: string
  hint?: string
  wide?: boolean
  children: React.ReactElement<{ 'aria-describedby'?: string }>
}) {
  const hintId = useId()
  return (
    <label className={wide ? 'field field-wide' : 'field'}>
      <span className="field-label">{label}</span>
      {hint ? <ControlWithHint hintId={hintId}>{children}</ControlWithHint> : children}
      {hint && (
        <span className="field-hint" id={hintId}>
          {hint}
        </span>
      )}
    </label>
  )
}

function ControlWithHint({
  hintId,
  children,
}: {
  hintId: string
  children: React.ReactElement<{ 'aria-describedby'?: string }>
}) {
  return cloneElement(children, { 'aria-describedby': hintId })
}

/** A titled group of fields inside a form. */
export function FormSection({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section className="form-section">
      <div className="form-section-head">
        <h2>{title}</h2>
        {description && <p className="muted">{description}</p>}
      </div>
      <div className="form-grid">{children}</div>
    </section>
  )
}
