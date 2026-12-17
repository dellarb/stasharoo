import type { ComponentType } from 'react'
import type { IconName } from '../ui/Icon'

/** CORE FILE. Shared types for core and app code. */

/** A role value from the server's ladder (pb_hooks/app_config.js). */
export type Role = string

export interface RoleDef {
  value: Role
  label: string
}

/** GET /api/app/config — public, loaded before sign-in. */
export interface ServerConfig {
  appName: string
  oidc?: { enabled: boolean; displayName: string; autoRedirect: boolean; callbackURL: string }
  authMethods: Array<'password' | 'otp'>
  /** Lowest first; the last entry is always "admin". */
  roles: RoleDef[]
  /** Token lifetime (AUTH_SESSION_HOURS); the browser renews before it runs out. */
  sessionHours: number
  /** Sign the browser out after this many idle minutes; 0 = never. */
  idleMinutes: number
  /** URL prefix of this shell (app_config.basePath), e.g. "/admin"; "" = site root. */
  basePath: string
  /** Adopted server-side PBB release. */
  pbbVersion?: string
}

/** The signed-in person. */
export interface Profile {
  id: string
  email: string
  full_name: string | null
  phone: string | null
  role: Role
  verified: boolean
  created: string
  updated: string
}

export interface FeaturePermissionAssignments {
  catalogue: Array<{ key: string; label: string }>
  direct: string[]
  role: string[]
}

/** A row of GET /api/app/admin/accounts. */
export interface Account {
  id: string
  email: string
  full_name: string
  phone: string
  role: Role
  verified: boolean
  suspended: boolean
  suspended_reason: string
  /** Present only for apps that opt into feature permissions. */
  feature_permissions?: FeaturePermissionAssignments
  deleted_at: string
  /** An SSO identity is linked (core OIDC). */
  oidc_linked?: boolean
  created: string
  updated: string
}

export interface AuditEntry {
  id: string
  actor_id: string
  actor_email: string
  target_id: string
  target_email: string
  action: string
  detail: string
  created: string
}

/* ------------------------------------------------------------------------- */
/* The app definition (src/app.config.ts)                                     */
/* ------------------------------------------------------------------------- */

export interface AppNavItem {
  to: string
  label: string
  icon: IconName
  /** Lowest role that sees the item. Omit for everyone signed in. */
  minRole?: Role
}

export interface AppRoute {
  /** Relative to "/", e.g. "notes" or "notes/:id". */
  path: string
  component: ComponentType
  /** Lowest role that may open the route; others are sent home. */
  minRole?: Role
}

/** Wording of the main sign-in screen. Every field is optional. */
export interface SignInText {
  /** Heading. Default "Sign in". */
  title?: string
  /** Line under the heading. Default none. */
  lead?: string
  /**
   * Shown under the form. Default: the invitation-only line. A string, a
   * component (for links or a notice), or null for nothing.
   */
  note?: string | ComponentType | null
}

export interface AppDefinition {
  /** Short line under the app name on the sign-in screen and sidebar. */
  tagline: string
  /** Optional sign-in screen wording. */
  signIn?: SignInText
  /** Logo URL, normally under /brand/ (frontend/public/brand/). */
  logo: string
  /** Rendered at "/". */
  home: ComponentType
  nav: AppNavItem[]
  routes: AppRoute[]
}
