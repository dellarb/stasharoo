import { app } from '../../app.config'
import { useAppName } from '../lib/appName'

/** Full-page frame for signed-out screens. CORE FILE; branding comes from app.config.ts. */
export function AuthLayout({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  const name = useAppName()
  return (
    <div className="auth">
      <div className="brand-stripe" aria-hidden="true" />
      <main className="auth-card">
        <div className="auth-brand">
          <span className="brand-mark">
            <img src={app.logo} alt="" width={44} height={44} />
          </span>
          <span className="auth-brand-text">
            <strong>{name}</strong>
            <span>{app.tagline}</span>
          </span>
        </div>
        <h1>{title}</h1>
        {lead && <p className="lead">{lead}</p>}
        {children}
      </main>
    </div>
  )
}
