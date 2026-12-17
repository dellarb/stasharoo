import { createContext, useContext } from 'react'
import type { Profile, Role, RoleDef, ServerConfig } from './types'

/**
 * The signed-in session, available to every page (core and app):
 *
 *   const { profile, config, atLeast } = useSession()
 *   if (atLeast('user')) …
 *
 * CORE FILE. `atLeast` reads the server's ladder; it only hides UI. The real
 * boundary is the API rules and hook guards on the server.
 */
export interface Session {
  profile: Profile
  config: ServerConfig
  atLeast: (minRole: Role) => boolean
  roleLabel: (role: Role) => string
  reload: () => Promise<void>
  signOut: () => Promise<void>
}

export const SessionContext = createContext<Session | null>(null)

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession() outside a signed-in page')
  return session
}

/** True when `role` is at or above `minRole` on the ladder. Unknown roles hold nothing. */
export function roleAtLeast(roles: RoleDef[], role: Role, minRole: Role): boolean {
  const values = roles.map((r) => r.value)
  const have = values.indexOf(role)
  const need = values.indexOf(minRole)
  return have !== -1 && need !== -1 && have >= need
}

export function labelFor(roles: RoleDef[], role: Role): string {
  return roles.find((r) => r.value === role)?.label ?? role
}
