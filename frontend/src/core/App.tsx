import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { app } from '../app.config'
import { AccountsPage } from './admin/AccountsPage'
import { SettingsPage } from './admin/SettingsPage'
import { AuthForm, isAuthLink } from './auth/AuthForm'
import { oidcCallback } from './lib/oidc'
import { AuthLayout } from './auth/AuthLayout'
import { PendingAccess } from './auth/PendingAccess'
import { setAppName } from './lib/appName'
import { labelFor, roleAtLeast, SessionContext, type Session } from './lib/session'
import { useAuth } from './lib/useAuth'
import { useIdleSignOut } from './lib/useIdleSignOut'
import { Shell } from './shell/Shell'
import { Notice } from './ui/Parts'

/**
 * Root: config + session, then either the signed-out screens or the shell with
 * core routes (/accounts, /settings) and the app's routes from app.config.ts.
 * CORE FILE.
 */
export default function App() {
  const { config, profile, loading, notice, signOut, reload } = useAuth()
  // Re-render when an emailed link lands in an already-open tab (hash-only change).
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash)
  useIdleSignOut(config?.idleMinutes ?? 0, !!profile, signOut)

  useEffect(() => {
    if (config) setAppName(config.appName)
  }, [config])

  const session = useMemo<Session | null>(() => {
    if (!config || !profile) return null
    return {
      profile,
      config,
      atLeast: (minRole) => roleAtLeast(config.roles, profile.role, minRole),
      roleLabel: (role) => labelFor(config.roles, role),
      reload,
      signOut,
    }
  }, [config, profile, reload, signOut])

  if (loading) {
    return (
      <div className="boot" role="status">
        Loading…
      </div>
    )
  }
  if (!config) {
    return (
      <AuthLayout title="Unavailable">
        <Notice tone="error">{notice ?? 'Cannot reach the server.'}</Notice>
      </AuthLayout>
    )
  }
  // Auth links must work even with a session open (e.g. a reset link).
  // Each new link remounts the form so it is handled from scratch.
  if (!profile || isAuthLink() || (config.oidc?.enabled && oidcCallback())) return <AuthForm key={isAuthLink() ? hash : 'form'} config={config} notice={notice} />
  if (!session || !config.roles.some((r) => r.value === profile.role)) {
    return <PendingAccess email={profile.email} onSignOut={signOut} />
  }

  const guard = (minRole: string | undefined, el: React.ReactElement) =>
    !minRole || session.atLeast(minRole) ? el : <Navigate to="/" replace />
  const Home = app.home

  return (
    <SessionContext.Provider value={session}>
      <BrowserRouter basename={config.basePath || undefined}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Home />} />
            {app.routes.map(({ path, component: Page, minRole }) => (
              <Route key={path} path={path} element={guard(minRole, <Page />)} />
            ))}
            <Route path="accounts" element={guard('admin', <AccountsPage />)} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionContext.Provider>
  )
}

function subscribeHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}
