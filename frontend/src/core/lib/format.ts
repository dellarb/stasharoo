/** Two-letter monogram from a full name or email. */
export function initialsFromName(name: string | null | undefined): string {
  const text = (name ?? '').trim()
  // For an email, only the local part ("jo.smith@x.com" -> "JS").
  const parts = (text.includes('@') ? text.split('@')[0] : text).split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const a = parts[0][0] ?? ''
  const b = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (a + b).toUpperCase()
}

/** The app's time zone (VITE_TIMEZONE at build time), so every screen agrees on "when". */
export const TIME_ZONE = import.meta.env.VITE_TIMEZONE || 'Australia/Perth'

/** Date and time in the app's time zone. PocketBase dates ("2026-01-02 03:04:05.000Z") are accepted. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString(undefined, { timeZone: TIME_ZONE, dateStyle: 'medium', timeStyle: 'short' })
}
