/// <reference path="../pb_data/types.d.ts" />
// CORE FILE (pocketbase-base). Do not edit in an app.
//
// Cutting off existing sessions.
//
// `users.authRule` stops *new* sign-ins for suspended/deleted accounts, but
// PocketBase does not apply it to auth-refresh, and an issued token stays valid
// until it expires. So:
//   * any save that suspends, tombstones or changes the role of a user (admin
//     hook, superuser in the dashboard, anything) rotates its tokenKey,
//     invalidating every token. A role change must force a fresh sign-in
//     because MFA is decided at sign-in: a token issued to a role without MFA
//     must not carry a promotion to a role that requires it (and PocketBase's
//     auth-refresh never asks for MFA);
//   * auth-refresh is refused for a suspended or deleted account regardless.

onRecordUpdate((e) => {
  const before = e.record.original()
  const suspending = e.record.getBool("suspended") && !before.getBool("suspended")
  const deleting = !!e.record.getString("deleted_at") && !before.getString("deleted_at")
  const roleChanged = e.record.getString("role") !== before.getString("role")
  if (suspending || deleting || roleChanged) e.record.refreshTokenKey()
  e.next()
}, "users")

onRecordAuthRefreshRequest((e) => {
  if (e.record.getBool("suspended") || e.record.getString("deleted_at")) {
    throw new UnauthorizedError("This account is not active.")
  }
  e.next()
}, "users")
