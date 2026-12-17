import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { app } from '../../app.config'
import { useAppName } from '../lib/appName'
import { initialsFromName } from '../lib/format'
import { usePills } from '../lib/usePills'
import { useSession } from '../lib/session'
import { useVersionCheck } from '../lib/useVersionCheck'
import { consumeRefreshNotice } from '../lib/version'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { Icon } from '../ui/Icon'
import { Chip } from '../ui/Parts'
import { PillRegion } from '../ui/Pill'

/**
 * The signed-in frame: sidebar (icon rail on tablets, bottom bar on phones),
 * top bar with the user menu, and the routed page. CORE FILE; the nav comes
 * from app.config.ts, filtered by the server's role ladder.
 */
export function Shell() {
  const { atLeast } = useSession()
  const name = useAppName()
  const items = [{ to: '/', label: 'Home', icon: 'home' as const, end: true }, ...app.nav.map((n) => ({ ...n, end: false }))]
    .filter((n) => !('minRole' in n) || !n.minRole || atLeast(n.minRole))
  const { pathname } = useLocation()
  const mainRef = useRef<HTMLElement>(null)
  const pills = usePills()

  // Reloads onto a new deploy when the user navigates; see the hook for why
  // navigation is the only safe moment.
  useVersionCheck()

  // The reload discarded the old page, so this is the first chance to say it
  // happened. A ref makes the consume-once effect safe under StrictMode.
  const pushPill = pills.push
  const announced = useRef(false)
  useEffect(() => {
    if (announced.current || !consumeRefreshNotice()) return
    announced.current = true
    pushPill({ tone: 'ok', text: 'Page updated to the latest version', autoHideMs: 5000 })
  }, [pushPill])

  // Move focus to the page on navigation so keyboard and screen-reader users
  // land on new content, not the link they just used.
  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <aside className="sidebar">
        <div className="brand-stripe" aria-hidden="true" />
        <NavLink to="/" className="brand" aria-label={`${name} home`}>
          <span className="brand-mark">
            <img src={app.logo} alt="" width={40} height={40} />
          </span>
          <span className="brand-text">
            <strong>{name}</strong>
            <span>{app.tagline}</span>
          </span>
        </NavLink>
        <nav className="side-nav" aria-label="Main">
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className="side-link" title={n.label}>
              <Icon name={n.icon} />
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="shell-main">
        <div className="topbar">
          <span />
          <UserMenu />
        </div>

        <main id="main" ref={mainRef} tabIndex={-1} className="page">
          {/* A page that throws keeps the shell; navigating away clears it. */}
          <ErrorBoundary key={pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>

      {items.length > 1 && (
        <nav className="bottom-nav" aria-label="Main">
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className="bottom-link">
              <Icon name={n.icon} />
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>
      )}

      <PillRegion messages={pills.messages} onDismiss={pills.dismiss} />
    </div>
  )
}

function UserMenu() {
  const { profile, atLeast, roleLabel, signOut: onSignOut } = useSession()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const name = profile.full_name?.trim() || profile.email || 'Account'

  // Close on navigation. Adjusting state during render avoids an effect.
  const [lastPath, setLastPath] = useState(pathname)
  if (pathname !== lastPath) {
    setLastPath(pathname)
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false)
        rootRef.current?.querySelector<HTMLButtonElement>('.user-trigger')?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function go(to: string) {
    setOpen(false)
    navigate(to)
  }

  function itemClass(to: string) {
    return pathname === to ? 'menu-item active' : 'menu-item'
  }

  return (
    <div className="user-menu" ref={rootRef}>
      <button
        type="button"
        className="user-trigger"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(!open)}
      >
        <span className="avatar avatar-sm avatar-plain" aria-hidden="true">
          {initialsFromName(profile.full_name || profile.email)}
        </span>
        <span className="user-trigger-text">
          <span className="user-name">{name}</span>
          <span className="user-role">{roleLabel(profile.role)}</span>
        </span>
        <Icon name="chevronDown" size={16} />
      </button>

      {open && (
        <div className="menu" role="group" aria-label="Account">
          <div className="menu-head">
            <strong>{name}</strong>
            <span className="muted small">{profile.email}</span>
            <Chip tone={profile.role}>{roleLabel(profile.role)}</Chip>
          </div>
          <button type="button" className={itemClass('/settings')} onClick={() => go('/settings')}>
            <Icon name="settings" size={18} />
            Account settings
          </button>
          {atLeast('admin') && (
            <>
              <div className="menu-section" role="presentation">
                Admin
              </div>
              <button type="button" className={itemClass('/accounts')} onClick={() => go('/accounts')}>
                <Icon name="key" size={18} />
                Accounts
              </button>
            </>
          )}
          <hr />
          <button type="button" className="menu-item" onClick={() => void onSignOut()}>
            <Icon name="logout" size={18} />
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}
