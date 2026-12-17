import { Link } from 'react-router'
import { Icon, type IconName } from './Icon'

/** A plain labelled chip (roles, account states). */
export function Chip({ tone = 'neutral', children }: { tone?: string; children: React.ReactNode }) {
  return <span className={`chip tone-${tone}`}>{children}</span>
}

/** Monogram avatar. */
export function Avatar({ text, size = 'md' }: { text: string; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`avatar avatar-${size} avatar-plain`} aria-hidden="true">
      {text}
    </span>
  )
}

export function PageHeader({
  title,
  lead,
  back,
  actions,
}: {
  title: React.ReactNode
  lead?: React.ReactNode
  back?: { to: string; label: string }
  actions?: React.ReactNode
}) {
  return (
    <header className="page-head">
      {back && (
        <Link to={back.to} className="back-link">
          <Icon name="arrowLeft" size={16} />
          {back.label}
        </Link>
      )}
      <div className="page-head-row">
        <div className="page-head-text">
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
    </header>
  )
}

export function EmptyState({
  icon = 'search',
  title,
  children,
  action,
}: {
  icon?: IconName
  title: string
  children?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={26} />
      </span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  )
}

export function Notice({
  tone,
  children,
}: {
  tone: 'error' | 'ok' | 'info'
  children: React.ReactNode
}) {
  return (
    <p className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={tone === 'ok' ? 'check' : 'alert'} size={18} />
      <span>{children}</span>
    </p>
  )
}

export function Skeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="skeleton-row" />
      ))}
    </div>
  )
}
