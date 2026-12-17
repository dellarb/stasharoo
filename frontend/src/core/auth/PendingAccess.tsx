import { AuthLayout } from './AuthLayout'

/**
 * Signed in, but the server says the account cannot use the app (e.g. its role
 * is not on the ladder). Rare: suspended and deleted accounts are signed out by
 * the server. CORE FILE.
 */
export function PendingAccess({ email, onSignOut }: { email: string; onSignOut: () => Promise<void> }) {
  return (
    <AuthLayout title="No access yet">
      <p>
        You’re signed in as <strong>{email}</strong>, but this account has no access to the app.
      </p>
      <p className="muted">Ask an administrator to check your account.</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void onSignOut()}>
          Sign out
        </button>
      </div>
    </AuthLayout>
  )
}
