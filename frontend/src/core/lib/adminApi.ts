import { callApi, getApi, pb } from './pb'
import type { Account, AuditEntry, Role } from './types'

/**
 * Account administration (pb_hooks/core_accounts.pb.js). CORE FILE.
 * The hooks re-check the caller is an admin; nothing here is a boundary.
 */
export interface AdminResult {
  ok: boolean
  user_id?: string
  email?: string
  role?: Role
  unchanged?: boolean
  /** Invite routes: the one-time link, returned in case the mail never arrives. */
  invite_url?: string
  mailed?: boolean
}

const call = (action: string, body: Record<string, unknown>) => callApi<AdminResult>('/api/app/admin/' + action, body)

export const adminApi = {
  invite: (email: string, full_name: string, role: Role) => call('invite', { email, full_name, role }),
  resendInvite: (user_id: string) => call('resend-invite', { user_id }),
  setRole: (user_id: string, role: Role) => call('set-role', { user_id, role }),
  setPermission: (user_id: string, key: string, granted: boolean) => call('set-permission', { user_id, key, granted }),
  suspend: (user_id: string, reason: string) => call('suspend', { user_id, reason }),
  restore: (user_id: string) => call('restore', { user_id }),
  remove: (user_id: string) => call('delete', { user_id }),
  purge: (user_id: string) => call('purge', { user_id }),
  unlinkOidc: (user_id: string) => call('oidc-unlink', { user_id }),
}

export async function loadAccounts(deleted: boolean): Promise<Account[]> {
  const { items } = await getApi<{ items: Account[] }>('/api/app/admin/accounts' + (deleted ? '?deleted=1' : ''))
  return items
}

/** Audit trail, newest first (admin-only API rule). */
export async function loadAudit(limit = 50): Promise<AuditEntry[]> {
  const page = await pb.collection('audit_log').getList<AuditEntry>(1, limit, { sort: '-created' })
  return page.items
}
