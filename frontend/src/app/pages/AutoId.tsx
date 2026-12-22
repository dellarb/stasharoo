import { useId } from 'react'
type Props = {
  label: string
  hint: string
  value: string
  custom: boolean
  onChange: (v: string) => void
  onReset: () => void
  readOnly?: boolean
  pattern?: string
  invalid?: string
}
/** Quiet identifier row shown under a human name: derived automatically, always visible, editable in place. */
export function AutoId({ label, hint, value, custom, onChange, onReset, readOnly = false, pattern, invalid }: Props) {
  const id = useId()
  return (
    <div className="sr-autoid">
      <div className="sr-autoid-row">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          className="sr-autoid-input"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          pattern={pattern}
          readOnly={readOnly}
          aria-describedby={id + '-h'}
          aria-invalid={!!invalid}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {!readOnly && (
          <span className={'sr-autoid-badge' + (custom ? ' is-custom' : '')}>{custom ? 'custom' : 'auto'}</span>
        )}
        {custom && !readOnly && (
          <button type="button" className="sr-autoid-reset" onClick={onReset}>
            Reset
          </button>
        )}
      </div>
      <small id={id + '-h'} className={invalid ? 'sr-autoid-hint is-error' : 'sr-autoid-hint'}>
        {invalid || hint}
      </small>
    </div>
  )
}
