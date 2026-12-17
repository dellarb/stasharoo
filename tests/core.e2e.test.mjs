// CORE E2E TESTS (pocketbase-base): auth, account administration, field locks
// (including REST modifier syntax), token rotation (suspend, delete, role
// change, stricter MFA), realtime cut-off, MFA, magic link, session lifetime,
// security headers, boot validation, production mode (superuser MFA opt-in + IP
// allowlist, rate limits, all-user MFA), SMTP precedence (env over /_/),
// trusted-proxy and settings-encryption detection, role-rule sync, last-admin
// protection, bootstrap-once and bootstrap over existing accounts, rerun-safe
// migrations. Run: node --test tests/
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SKIP, coreOnlyDirs, inviteAndAccept as invite, realtime, signIn as login, sleep, startMailpit, startPocketBase, testEnv } from './harness.mjs'

// Core files only, with the fixture ladder member < staff < admin: an app's
// own hooks, migrations and roles cannot affect these tests.

const ADMIN = { email: 'admin@example.com', password: 'admin-password-1' }
let mail, pb, api, ok
const temps = []

let core
function env(extra = {}) {
  return testEnv(mail, { APP_NAME: 'E2E App', ...extra })
}
const boot = (opts) => startPocketBase({ hooksDir: core.hooks, migrationsDir: core.migrations, ...opts })

before(async () => {
  if (SKIP) return
  mail = await startMailpit()
  core = coreOnlyDirs()
  pb = await boot({ env: env() })
  api = pb.api
  ok = pb.ok
})

after(() => {
  pb?.stop()
  pb?.cleanup()
  mail?.stop()
  core?.cleanup()
  for (const d of temps) rmSync(d, { recursive: true, force: true })
})

const now = () => new Date().toISOString()
const signIn = (email, password) => login(pb, mail, email, password)
const inviteAndAccept = (adminToken, email, role, password) => invite(pb, mail, adminToken, email, role, password)

let adminToken, memberId, memberToken, staffId, staffToken

test('config and unknown API paths', { skip: SKIP }, async () => {
  const cfg = await ok(api('GET', '/api/app/config'))
  assert.equal(cfg.appName, 'E2E App')
  assert.deepEqual(cfg.authMethods, ['password', 'otp'])
  assert.deepEqual(cfg.roles.map((r) => r.value), ['member', 'staff', 'admin'])
  assert.equal(cfg.idleMinutes, 0, 'idle sign-out is off unless configured')
  assert.equal(cfg.sessionHours, 8)
  assert.equal(cfg.basePath, '')
  assert.match(cfg.pbbVersion, /^\d+\.\d+\.\d+$/)
  const r = await api('GET', '/api/does/not/exist')
  assert.equal(r.status, 404)
  assert.equal(r.json.message, 'API route not found.')
})

test('bootstrap admin signs in, with role-targeted MFA', { skip: SKIP }, async () => {
  adminToken = await signIn(ADMIN.email, ADMIN.password)
  assert.ok(adminToken)
  const audit = await ok(api('GET', '/api/collections/audit_log/records?filter=' + encodeURIComponent('action="bootstrap_admin"'), undefined, pb.su))
  assert.equal(audit.items.length, 1)
})

test('invite -> set password -> sign in (no MFA below admin)', { skip: SKIP }, async () => {
  memberId = await inviteAndAccept(adminToken, 'member@example.com', 'member')
  staffId = await inviteAndAccept(adminToken, 'staff@example.com', 'staff')
  const first = await api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' })
  assert.equal(first.status, 200, 'member is not subject to AUTH_MFA=admin')
  memberToken = first.json.token
  assert.equal(first.json.record.verified, true, 'accepting the invite verifies the email')
  staffToken = await signIn('staff@example.com', 'user-password-1')
  const dup = await api('POST', '/api/app/admin/invite', { email: 'MEMBER@example.com' }, adminToken)
  assert.equal(dup.status, 409)
  const resend = await api('POST', '/api/app/admin/resend-invite', { user_id: memberId }, adminToken)
  assert.equal(resend.status, 409, 'an accepted invite cannot be re-sent')
})

test('magic link: emailed link carries OTP id and code', { skip: SKIP }, async () => {
  const since = now()
  const { otpId } = await ok(api('POST', '/api/collections/users/request-otp', { email: 'member@example.com' }))
  const m = await mail.latest('member@example.com', /sign-in code/, since)
  const [, id, code] = m.html.match(/#\/auth\/otp\/([a-z0-9]+)\/(\d{6})/)
  assert.equal(id, otpId)
  const r = await ok(api('POST', '/api/collections/users/auth-with-otp', { otpId: id, password: code }))
  assert.equal(r.record.email, 'member@example.com')
  const fake = await ok(api('POST', '/api/collections/users/request-otp', { email: 'nobody@example.com' }))
  assert.ok(fake.otpId, 'unknown emails are not revealed')
})

test('security fields cannot be written over REST, by anyone but the hooks', { skip: SKIP }, async () => {
  // Plain fields, and PocketBase's modifier syntax (field+, +field, field-,
  // :autogenerate), which must not slip past the `:isset = false` locks.
  const bodies = [{ role: 'admin' }, { suspended: true }, { deleted_at: '2020-01-01 00:00:00Z' }, { suspended_reason: 'x' },
    { 'role+': 'admin' }, { '+role': 'admin' }, { 'role-': 'member' }, { 'suspended_reason:autogenerate': '' }]
  for (const body of bodies) {
    const self = await api('PATCH', `/api/collections/users/records/${memberId}`, body, memberToken)
    assert.ok(self.status >= 400, `member set ${Object.keys(body)}: ${self.status}`)
    const asAdmin = await api('PATCH', `/api/collections/users/records/${memberId}`, body, adminToken)
    assert.ok(asAdmin.status >= 400, `admin set ${Object.keys(body)} over REST: ${asAdmin.status}`)
  }
  // Multipart, including the @jsonPayload form.
  for (const [k, v] of [['role', 'admin'], ['@jsonPayload', JSON.stringify({ role: 'admin', suspended: true })]]) {
    const fd = new FormData()
    fd.append(k, v)
    const r = await fetch(`${pb.base}/api/collections/users/records/${memberId}`, { method: 'PATCH', headers: { authorization: memberToken }, body: fd })
    assert.ok(r.status >= 400, `multipart ${k}: ${r.status}`)
  }
  const still = await ok(api('GET', `/api/collections/users/records/${memberId}`, undefined, pb.su))
  assert.equal(still.role, 'member')
  assert.equal(still.suspended, false)
  const create = await api('POST', '/api/collections/users/records',
    { email: 'rest@example.com', password: 'x-password-1', passwordConfirm: 'x-password-1', role: 'member' }, adminToken)
  assert.ok(create.status >= 400, 'no REST account creation')
  const del = await api('DELETE', `/api/collections/users/records/${memberId}`, undefined, adminToken)
  assert.ok(del.status >= 400, 'no REST account deletion')
  // Profile fields stay editable by the owner, and by an admin.
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { full_name: 'Mem Ber', phone: '123' }, memberToken))
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { phone: '456' }, adminToken))
  // Members see only themselves.
  const list = await ok(api('GET', '/api/collections/users/records', undefined, memberToken))
  assert.deepEqual(list.items.map((u) => u.id), [memberId])
  // Audit log: admin read only.
  assert.equal((await ok(api('GET', '/api/collections/audit_log/records', undefined, memberToken))).items.length, 0)
  assert.ok((await ok(api('GET', '/api/collections/audit_log/records', undefined, adminToken))).items.length > 0)
  const forge = await api('POST', '/api/collections/audit_log/records', { target_id: 'x', action: 'x' }, adminToken)
  assert.ok(forge.status >= 400)
})

test('admin routes: role checks and self-protection', { skip: SKIP }, async () => {
  const asMember = await api('POST', '/api/app/admin/set-role', { user_id: memberId, role: 'admin' }, memberToken)
  assert.equal(asMember.status, 403)
  const anon = await api('POST', '/api/app/admin/invite', { email: 'x@example.com' })
  assert.equal(anon.status, 401)
  const accounts = await ok(api('GET', '/api/app/admin/accounts', undefined, adminToken))
  assert.deepEqual(accounts.items.map((u) => u.email).sort(), [ADMIN.email, 'member@example.com', 'staff@example.com'])
  assert.equal((await api('GET', '/api/app/admin/accounts', undefined, memberToken)).status, 403)
  const adminId = accounts.items.find((u) => u.email === ADMIN.email).id
  for (const [route, body] of [['set-role', { role: 'member' }], ['suspend', {}], ['delete', {}]]) {
    const r = await api('POST', `/api/app/admin/${route}`, { user_id: adminId, ...body }, adminToken)
    assert.equal(r.status, 400, `${route} on self`)
  }
  const bad = await api('POST', '/api/app/admin/set-role', { user_id: memberId, role: 'emperor' }, adminToken)
  assert.equal(bad.status, 400)
  const set = await ok(api('POST', '/api/app/admin/set-role', { user_id: staffId, role: 'member' }, adminToken))
  assert.equal(set.role, 'member')
  await ok(api('POST', '/api/app/admin/set-role', { user_id: staffId, role: 'staff' }, adminToken))
})

test('a role change cuts off sessions; a promotion to an MFA role demands MFA', { skip: SKIP }, async () => {
  // memberToken was issued with a password only (members are below AUTH_MFA=admin).
  await ok(api('POST', '/api/app/admin/set-role', { user_id: memberId, role: 'admin' }, adminToken))
  assert.equal((await api('POST', '/api/collections/users/auth-refresh', undefined, memberToken)).status, 401, 'old token cannot refresh')
  assert.equal((await api('GET', '/api/app/admin/accounts', undefined, memberToken)).status, 401, 'old token gets no admin access')
  const pw = await api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' })
  assert.equal(pw.status, 401, 'a password alone no longer signs in')
  assert.ok(pw.json.mfaId, 'MFA challenge')
  const promoted = await signIn('member@example.com', 'user-password-1')
  await ok(api('GET', '/api/app/admin/accounts', undefined, promoted))
  // Demotion cuts off too, and a role change from the dashboard is covered as well.
  await ok(api('POST', '/api/app/admin/set-role', { user_id: memberId, role: 'member' }, adminToken))
  assert.equal((await api('POST', '/api/collections/users/auth-refresh', undefined, promoted)).status, 401)
  memberToken = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { role: 'staff' }, pb.su))
  assert.equal((await api('POST', '/api/collections/users/auth-refresh', undefined, memberToken)).status, 401)
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { role: 'member' }, pb.su))
  memberToken = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
  const audit = await ok(api('GET', '/api/collections/audit_log/records?filter=' + encodeURIComponent(`target_id="${memberId}" && action="role_changed"`), undefined, adminToken))
  assert.deepEqual(audit.items.map((a) => a.detail).sort(), ['admin -> member', 'member -> admin'])
})

test('an unaccepted admin invitation does not count towards last-admin protection', { skip: SKIP }, async () => {
  // Two real admins and a pending (unverified) admin invite. Each real admin
  // tries to demote the other at the same moment: whatever the interleaving,
  // exactly one may succeed, because the invite is not a usable admin.
  const secondId = await inviteAndAccept(adminToken, 'admin2@example.com', 'admin')
  const second = await signIn('admin2@example.com', 'user-password-1')
  const pending = await ok(api('POST', '/api/app/admin/invite', { email: 'pending-admin@example.com', role: 'admin' }, adminToken))
  const firstId = (await ok(api('GET', '/api/app/admin/accounts', undefined, adminToken))).items.find((u) => u.email === ADMIN.email).id
  const results = await Promise.all([
    api('POST', '/api/app/admin/set-role', { user_id: secondId, role: 'member' }, adminToken),
    api('POST', '/api/app/admin/set-role', { user_id: firstId, role: 'member' }, second),
  ])
  assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => [r.status, r.json])))
  const admins = (await ok(api('GET', '/api/collections/users/records?filter=' + encodeURIComponent("role='admin' && verified=true"), undefined, pb.su))).items
  assert.equal(admins.length, 1, 'one usable admin remains')
  // Put things back: the bootstrap admin is admin again, the others are gone.
  if (admins[0].id !== firstId) {
    adminToken = second
    await ok(api('POST', '/api/app/admin/set-role', { user_id: firstId, role: 'admin' }, second))
    adminToken = await signIn(ADMIN.email, ADMIN.password)
  }
  for (const id of [secondId, pending.user_id]) await ok(api('POST', '/api/app/admin/delete', { user_id: id }, adminToken))
})

test('session tokens last AUTH_SESSION_HOURS (default 8)', { skip: SKIP }, async () => {
  const payload = JSON.parse(Buffer.from(memberToken.split('.')[1], 'base64url').toString())
  const hours = (payload.exp * 1000 - Date.now()) / 3600e3
  assert.ok(hours > 7.9 && hours <= 8, `token lifetime ${hours}h`)
})

test('security headers on app and API responses, not on the dashboard', { skip: SKIP }, async () => {
  const r = await fetch(pb.base + '/api/app/config')
  const csp = r.headers.get('content-security-policy')
  assert.match(csp, /script-src 'self';/)
  assert.match(csp, /frame-ancestors 'none'/)
  assert.equal(r.headers.get('x-frame-options'), 'DENY')
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  const dash = await fetch(pb.base + '/_/')
  assert.notEqual(dash.headers.get('content-security-policy'), csp, 'the dashboard keeps its own')
})

test('suspend cuts off existing tokens, not only new sign-ins; restore re-enables', { skip: SKIP }, async () => {
  const before = await api('GET', `/api/collections/users/records/${memberId}`, undefined, memberToken)
  assert.equal(before.status, 200)
  await ok(api('POST', '/api/app/admin/suspend', { user_id: memberId, reason: 'test' }, adminToken))
  const refresh = await api('POST', '/api/collections/users/auth-refresh', undefined, memberToken)
  assert.equal(refresh.status, 401, 'old token cannot refresh')
  const view = await api('GET', `/api/collections/users/records/${memberId}`, undefined, memberToken)
  assert.ok(view.status === 401 || view.status === 404, `old token cannot read: ${view.status}`)
  const login = await api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' })
  assert.ok(login.status >= 400, 'suspended cannot sign in')
  const otp = await ok(api('POST', '/api/collections/users/request-otp', { email: 'member@example.com' }))
  assert.ok(otp.otpId) // indistinguishable, but…
  await ok(api('POST', '/api/app/admin/restore', { user_id: memberId }, adminToken))
  memberToken = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
})

test('an open realtime subscription stops receiving once the account is suspended', { skip: SKIP }, async () => {
  const rt = await realtime(pb, memberToken, [`users/${memberId}`])
  try {
    const seen = async (phone) => {
      for (let i = 0; i < 20; i++) {
        if (rt.events.some((e) => e.data?.record?.phone === phone)) return true
        await sleep(100)
      }
      return false
    }
    await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { phone: 'rt-1' }, adminToken))
    assert.ok(await seen('rt-1'), 'live account receives its own record updates')
    await ok(api('POST', '/api/app/admin/suspend', { user_id: memberId, reason: 'rt' }, adminToken))
    await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { phone: 'rt-2' }, adminToken))
    assert.equal(await seen('rt-2'), false, 'suspended account receives nothing more')
  } finally {
    rt.close()
  }
  await ok(api('POST', '/api/app/admin/restore', { user_id: memberId }, adminToken))
  memberToken = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
})

test('a suspension made outside the hooks (superuser dashboard) still rotates tokens', { skip: SKIP }, async () => {
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { suspended: true }, pb.su))
  const r = await api('POST', '/api/collections/users/auth-refresh', undefined, memberToken)
  assert.equal(r.status, 401)
  await ok(api('PATCH', `/api/collections/users/records/${memberId}`, { suspended: false }, pb.su))
  memberToken = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
})

test('delete tombstones (token dead, email freed), purge removes, audit survives', { skip: SKIP }, async () => {
  const doomed = await inviteAndAccept(adminToken, 'doomed@example.com', 'member')
  const t = (await ok(api('POST', '/api/collections/users/auth-with-password', { identity: 'doomed@example.com', password: 'user-password-1' }))).token
  await ok(api('POST', '/api/app/admin/delete', { user_id: doomed }, adminToken))
  assert.equal((await api('POST', '/api/collections/users/auth-refresh', undefined, t)).status, 401)
  const login = await api('POST', '/api/collections/users/auth-with-password', { identity: 'doomed@example.com', password: 'user-password-1' })
  assert.ok(login.status >= 400)
  const again = await api('POST', '/api/app/admin/delete', { user_id: doomed }, adminToken)
  assert.equal(again.status, 404)
  // The address can be invited again while the tombstone exists.
  await ok(api('POST', '/api/app/admin/invite', { email: 'doomed@example.com' }, adminToken))
  const tomb = await ok(api('GET', '/api/app/admin/accounts?deleted=1', undefined, adminToken))
  assert.ok(tomb.items.some((u) => u.id === doomed))
  const livePurge = await api('POST', '/api/app/admin/purge', { user_id: memberId }, adminToken)
  assert.equal(livePurge.status, 409, 'only tombstones can be purged')
  await ok(api('POST', '/api/app/admin/purge', { user_id: doomed }, adminToken))
  const gone = await api('GET', `/api/collections/users/records/${doomed}`, undefined, pb.su)
  assert.equal(gone.status, 404)
  const trail = await ok(api('GET', '/api/collections/audit_log/records?filter=' + encodeURIComponent(`target_id="${doomed}"`) + '&sort=created', undefined, adminToken))
  assert.deepEqual(trail.items.map((a) => a.action), ['invite_created', 'deleted', 'purged'])
  assert.equal(trail.items[1].target_email, 'doomed@example.com', 'real address kept on the audit row')
})

test('boot refuses bad configuration', { skip: SKIP }, async () => {
  const cases = [
    [{ AUTH_MFA: 'bogus' }, /AUTH_MFA must be/],
    [{ AUTH_METHODS: 'password', AUTH_MFA: 'all' }, /AUTH_MFA needs both factors/],
    [{ AUTH_METHODS: 'password,carrier-pigeon' }, /unknown method/],
    [{ PB_PUBLIC_URL: 'not a url' }, /PB_PUBLIC_URL/],
    [{ SMTP_HOST: '', SMTP_REQUIRED: '1' }, /SMTP is not configured and SMTP_REQUIRED=1/],
    [{ SMTP_REQUIRED: 'yes' }, /SMTP_REQUIRED must be 0 or 1/],
    [{ BOOTSTRAP_ADMIN_PASSWORD: '' }, /must be set together/],
    [{ APP_ENV: '' }, /APP_ENV must be production or development/],
    [{ SMTP_HOST: '', SUPERUSER_MFA: 'on' }, /SUPERUSER_MFA=on needs working SMTP/],
    [{ TRUSTED_PROXY_HEADERS: 'X Forwarded' }, /TRUSTED_PROXY_HEADERS: not a header name/],
    [{ AUTH_SESSION_HOURS: '0' }, /AUTH_SESSION_HOURS must be/],
    [{ SUPERUSER_IPS: 'everyone' }, /SUPERUSER_IPS: not an IP/],
    [{ SUPERUSER_MFA: 'maybe' }, /SUPERUSER_MFA must be off or on/],
    // Production refuses every development shortcut at once.
    [{ APP_ENV: 'production', PB_PUBLIC_URL: 'http://app.example.com', PB_ENCRYPTION_KEY: '', AUTH_METHODS: 'password',
      AUTH_MFA: 'off', RATE_LIMITS: 'off', DEV_SUPERUSER_SYNC: '1' },
    /https in production[\s\S]*settings encryption is required in production[\s\S]*SUPERUSER_MFA must be set in production[\s\S]*RATE_LIMITS=off is not allowed[\s\S]*SUPERUSER_IPS is required[\s\S]*DEV_SUPERUSER_SYNC=1 is not allowed/],
  ]
  for (const [extra, pattern] of cases) {
    const r = await boot({ env: env(extra), expectFail: true })
    temps.push(r.dataDir)
    assert.notEqual(r.status, 0, `should refuse ${JSON.stringify(extra)}`)
    assert.match(r.output, pattern)
  }
})

test('restart: bootstrap runs once, rate limits default on, ladder is enforced', { skip: SKIP }, async () => {
  pb.stop()
  // A changed bootstrap password must NOT be applied once the marker exists.
  const again = await boot({ dataDir: pb.dataDir, env: env({ BOOTSTRAP_ADMIN_PASSWORD: 'a-different-password', RATE_LIMITS: '' }) })
  pb = again
  api = again.api
  ok = again.ok
  const old = await api('POST', '/api/collections/users/auth-with-password', { identity: ADMIN.email, password: ADMIN.password })
  assert.equal(old.status, 401, 'original password still valid (MFA challenge, not a rejection)')
  assert.ok(old.json.mfaId)
  const changed = await api('POST', '/api/collections/users/auth-with-password', { identity: ADMIN.email, password: 'a-different-password' })
  assert.equal(changed.status, 400)
  const settings = await ok(api('GET', '/api/settings', undefined, again.su))
  assert.equal(settings.rateLimits.enabled, true)
  assert.ok(settings.rateLimits.rules.some((r) => r.label === '*:requestOTP'))
  assert.equal(settings.meta.appURL, again.base)
  assert.equal(settings.smtp.enabled, true)
  pb.stop()

  // Removing a role that users still hold must stop the boot.
  const hooks = mkdtempSync(join(tmpdir(), 'pbb-hooks-'))
  temps.push(hooks)
  cpSync(core.hooks, hooks, { recursive: true })
  const cfg = readFileSync(join(hooks, 'app_config.js'), 'utf8').replace(/\s*\{ value: "staff".*\n/, '\n')
  writeFileSync(join(hooks, 'app_config.js'), cfg)
  const r = await boot({ dataDir: pb.dataDir, hooksDir: hooks, env: env(), expectFail: true })
  assert.notEqual(r.status, 0)
  assert.match(r.output, /roles missing from app_config\.js: staff@example\.com=staff/)

  // A renamed ladder entry is synced into the select field on boot.
  writeFileSync(join(hooks, 'app_config.js'), readFileSync(join(core.hooks, 'app_config.js'), 'utf8')
    .replace('{ value: "staff", label: "Staff" },', '{ value: "staff", label: "Staff" },\n    { value: "manager", label: "Manager" },'))
  pb = await boot({ dataDir: pb.dataDir, hooksDir: hooks, env: env() })
  api = pb.api
  ok = pb.ok
  const users = await ok(api('GET', '/api/collections/users', undefined, pb.su))
  assert.deepEqual(users.fields.find((f) => f.name === 'role').values, ['member', 'staff', 'manager', 'admin'])
})

test('core migration is rerun-safe over existing data', { skip: SKIP }, async () => {
  const before = await ok(api('GET', '/api/collections/users/records?perPage=200', undefined, pb.su))
  const audit = await ok(api('GET', '/api/collections/audit_log/records', undefined, pb.su))
  pb.stop()
  // Re-apply the core migration under a new name, as an upgrade would.
  const migs = mkdtempSync(join(tmpdir(), 'pbb-migs-'))
  temps.push(migs)
  cpSync(core.migrations, migs, { recursive: true })
  copyFileSync(join(core.migrations, '1700000000_core_base.js'), join(migs, '1700000001_core_base_again.js'))
  pb = await boot({ dataDir: pb.dataDir, migrationsDir: migs, env: env() })
  const after = await pb.ok(pb.api('GET', '/api/collections/users/records?perPage=200', undefined, pb.su))
  assert.deepEqual(after.items.map((u) => [u.id, u.email, u.role, u.full_name]), before.items.map((u) => [u.id, u.email, u.role, u.full_name]))
  const auditAfter = await pb.ok(pb.api('GET', '/api/collections/audit_log/records', undefined, pb.su))
  assert.equal(auditAfter.totalItems, audit.totalItems)
})

test('bootstrap never takes over an existing account unless BOOTSTRAP_RECOVERY=1', { skip: SKIP }, async () => {
  // An existing database with no bootstrap marker (e.g. an app adopting the base).
  const plain = await boot({ env: env({ BOOTSTRAP_ADMIN_EMAIL: '', BOOTSTRAP_ADMIN_PASSWORD: '' }) })
  temps.push(plain.dataDir)
  await plain.ok(plain.api('POST', '/api/collections/users/records',
    { email: 'existing@example.com', password: 'existing-pass-1', passwordConfirm: 'existing-pass-1', role: 'member' }, plain.su))
  plain.stop()
  const boots = (extra) => boot({ dataDir: plain.dataDir, env: env({ BOOTSTRAP_ADMIN_EMAIL: 'existing@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'taken-over-pass', ...extra }), expectFail: !extra.BOOTSTRAP_RECOVERY })
  const refused = await boots({})
  assert.notEqual(refused.status, 0)
  assert.match(refused.output, /already has an account[\s\S]*BOOTSTRAP_RECOVERY=1/)
  const recovered = await boots({ BOOTSTRAP_RECOVERY: '1' })
  try {
    const old = await recovered.api('POST', '/api/collections/users/auth-with-password', { identity: 'existing@example.com', password: 'existing-pass-1' })
    assert.equal(old.status, 400, 'old password replaced')
    const now = await recovered.api('POST', '/api/collections/users/auth-with-password', { identity: 'existing@example.com', password: 'taken-over-pass' })
    assert.ok(now.json.mfaId, 'promoted to admin (MFA challenge)')
  } finally {
    recovered.stop()
  }
})

test('production: superuser IP allowlist (no MFA by default), all-user MFA, rate limits enforced', { skip: SKIP }, async () => {
  const prodEnv = (extra = {}) => env({
    APP_ENV: 'production', PB_PUBLIC_URL: 'https://app.example.com', AUTH_MFA: 'all', RATE_LIMITS: 'on',
    SUPERUSER_MFA: 'off',
    SUPERUSER_IPS: '127.0.0.1/32,::1', TRUSTED_PROXY_HEADERS: 'X-Forwarded-For', AUTH_SESSION_HOURS: '2', ...extra,
  })
  let prod = await boot({ env: prodEnv() })
  temps.push(prod.dataDir)
  try {
    // SUPERUSER_MFA=off: the password is the whole superuser factor. The
    // allowlist is what protects it.
    assert.ok(prod.su, 'a superuser password alone signs in when SUPERUSER_MFA=off')
    const settings = await prod.ok(prod.api('GET', '/api/settings', undefined, prod.su))
    assert.deepEqual(settings.superuserIPs, ['127.0.0.1/32', '::1'])
    assert.deepEqual(settings.trustedProxy.headers, ['X-Forwarded-For'])
    assert.equal(settings.rateLimits.enabled, true)
    const users = await prod.ok(prod.api('GET', '/api/collections/users', undefined, prod.su))
    assert.equal(users.authToken.duration, 7200)
    assert.equal(users.mfa.enabled, true)
    assert.equal(users.mfa.rule, '', 'AUTH_MFA=all: everyone')
    const supers = await prod.ok(prod.api('GET', '/api/collections/_superusers', undefined, prod.su))
    assert.equal(supers.mfa.enabled, false, 'SUPERUSER_MFA=off: no second factor')
    assert.equal(supers.otp.enabled, false)
    await sleep(3100)

    // AUTH_MFA=all: an ordinary account needs the second factor too.
    const admin = await login(prod, mail, ADMIN.email, ADMIN.password)
    await sleep(3100)
    await invite(prod, mail, admin, 'plain@example.com', 'member')
    const pw = await prod.api('POST', '/api/collections/users/auth-with-password', { identity: 'plain@example.com', password: 'user-password-1' })
    assert.equal(pw.status, 401)
    assert.ok(pw.json.mfaId, 'member is challenged under AUTH_MFA=all')

    // Rate limits are enforced, not just configured: 3 per minute on mail endpoints.
    const statuses = []
    for (let i = 0; i < 4; i++) {
      statuses.push((await prod.api('POST', '/api/collections/users/request-password-reset', { email: 'plain@example.com' })).status)
    }
    assert.deepEqual(statuses, [204, 204, 204, 429])

    // Off the allowlist, even a valid superuser token is refused.
    prod.stop()
    prod = await boot({ dataDir: prod.dataDir, env: prodEnv({ SUPERUSER_IPS: '10.0.0.0/8' }) })
    const blocked = await prod.api('GET', '/api/settings', undefined, prod.su)
    assert.ok(blocked.status === 401 || blocked.status === 403, `superuser from a non-allowed IP: ${blocked.status}`)
  } finally {
    prod.stop()
  }
})

test('production: SUPERUSER_MFA=on still asks for an emailed code', { skip: SKIP }, async () => {
  const prod = await boot({ env: env({
    APP_ENV: 'production', PB_PUBLIC_URL: 'https://app.example.com', AUTH_MFA: 'all', RATE_LIMITS: 'on',
    SUPERUSER_MFA: 'on', SUPERUSER_IPS: '127.0.0.1/32,::1', AUTH_SESSION_HOURS: '2',
  }) })
  temps.push(prod.dataDir)
  try {
    assert.equal(prod.su, null, 'password alone is not enough with SUPERUSER_MFA=on')
    const su = await login(prod, mail, 'su@example.com', 'su-password-123', '_superusers')
    const supers = await prod.ok(prod.api('GET', '/api/collections/_superusers', undefined, su))
    assert.equal(supers.mfa.enabled, true)
    assert.equal(supers.otp.enabled, true)
  } finally {
    prod.stop()
  }
})

test('SMTP: env wins over /_/, and an untouched UI config survives a restart', { skip: SKIP }, async () => {
  // Its own instance: this test restarts three times and must not depend on
  // whatever state the shared `pb` is in.
  const clean = env({ SMTP_HOST: '', SMTP_PORT: '', SMTP_USERNAME: '', SMTP_PASSWORD: '', SMTP_TLS: '',
    SMTP_SENDER_ADDRESS: '', SMTP_SENDER_NAME: '' })
  const dataDir = mkdtempSync(join(tmpdir(), 'pbb-smtp-e2e-'))
  temps.push(dataDir)

  // 1. Env seeds the settings when the dashboard has none.
  let inst = await boot({ dataDir, env: env() })
  try {
    assert.equal((await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))).smtp.host, '127.0.0.1')
  } finally {
    inst.stop()
  }

  // 2. A dashboard edit wins when the env says nothing about SMTP.
  inst = await boot({ dataDir, env: clean })
  try {
    const current = await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))
    await inst.ok(inst.api('PATCH', '/api/settings', {
      smtp: { ...current.smtp, enabled: true, host: 'smtp.ui.example', port: 2525, username: 'ui', password: 'ui-pass', tls: true },
      meta: { ...current.meta, senderAddress: 'ui@example.com', senderName: 'UI Sender' },
    }, inst.su))
    assert.equal((await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))).smtp.host, 'smtp.ui.example')
  } finally {
    inst.stop()
  }

  // 3. Restart with the same clean env: the UI values are untouched, not reverted.
  inst = await boot({ dataDir, env: clean })
  try {
    const s = await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))
    assert.equal(s.smtp.host, 'smtp.ui.example')
    assert.equal(s.smtp.port, 2525)
    assert.equal(s.meta.senderAddress, 'ui@example.com')
    assert.equal(s.meta.senderName, 'UI Sender')
  } finally {
    inst.stop()
  }

  // 4. Env (when set) wins over the stored config on the next boot.
  inst = await boot({ dataDir, env: env() })
  try {
    const s = await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))
    assert.equal(s.smtp.host, '127.0.0.1')
    assert.equal(s.smtp.port, mail.smtp)
    assert.equal(s.meta.senderAddress, 'noreply@example.com')
  } finally {
    inst.stop()
  }
})

test('a stricter MFA policy ends sessions that never passed MFA; an unchanged one does not', { skip: SKIP }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pbb-mfa-e2e-'))
  temps.push(dataDir)
  const pw = (inst, email, password) => inst.api('POST', '/api/collections/users/auth-with-password', { identity: email, password })
  // 1. No MFA at all: everyone signs in with a password only.
  let inst = await boot({ dataDir, env: env({ AUTH_MFA: 'off' }) })
  let staff, member, su
  try {
    const admin = (await inst.ok(pw(inst, ADMIN.email, ADMIN.password))).token
    await invite(inst, mail, admin, 'mfa-staff@example.com', 'staff')
    await invite(inst, mail, admin, 'mfa-member@example.com', 'member')
    staff = (await inst.ok(pw(inst, 'mfa-staff@example.com', 'user-password-1'))).token
    member = (await inst.ok(pw(inst, 'mfa-member@example.com', 'user-password-1'))).token
    su = inst.su
  } finally {
    inst.stop()
  }
  // 2. MFA for staff and above: staff sessions issued without it are ended,
  // members (still not covered) keep theirs; turning SUPERUSER_MFA on ends
  // superuser sessions too.
  inst = await boot({ dataDir, env: env({ AUTH_MFA: 'staff', SUPERUSER_MFA: 'on' }) })
  try {
    assert.equal((await inst.api('POST', '/api/collections/users/auth-refresh', undefined, staff)).status, 401, 'staff token ended')
    assert.equal((await inst.api('POST', '/api/collections/users/auth-refresh', undefined, member)).status, 200, 'member token kept')
    assert.equal((await inst.api('GET', '/api/settings', undefined, su)).status, 401, 'superuser token ended')
    assert.match(inst.logs(), /MFA policy changed; ended 2 user session/)
    staff = await login(inst, mail, 'mfa-staff@example.com', 'user-password-1')
  } finally {
    inst.stop()
  }
  // 3. Same policy again: nothing is ended.
  inst = await boot({ dataDir, env: env({ AUTH_MFA: 'staff', SUPERUSER_MFA: 'on' }) })
  try {
    assert.equal((await inst.api('POST', '/api/collections/users/auth-refresh', undefined, staff)).status, 200)
    assert.doesNotMatch(inst.logs(), /MFA policy changed/)
  } finally {
    inst.stop()
  }
})

test('app_config defaults: session length, idle sign-out and superuser MFA (env wins)', { skip: SKIP }, async () => {
  // No AUTH_SESSION_HOURS / AUTH_IDLE_MINUTES / SUPERUSER_MFA env anywhere in
  // the first and third boots: the values must come from app_config.js.
  const hooks = mkdtempSync(join(tmpdir(), 'pbb-hooks-'))
  temps.push(hooks)
  cpSync(core.hooks, hooks, { recursive: true })
  const write = (extra) => writeFileSync(join(hooks, 'app_config.js'),
    `module.exports = { appName: "Core Test", roles: [{ value: "member", label: "Member" }, { value: "staff", label: "Staff" }, { value: "admin", label: "Admin" }], defaultRole: "member", ${extra} }`)
  write('sessionHours: 24, idleMinutes: 30, superuserMfa: "on"')
  let inst = await boot({ hooksDir: hooks, env: env() })
  temps.push(inst.dataDir)
  try {
    const cfg = await inst.ok(inst.api('GET', '/api/app/config'))
    assert.equal(cfg.sessionHours, 24, 'sessionHours from app_config')
    assert.equal(cfg.idleMinutes, 30, 'idleMinutes from app_config')
    assert.equal(inst.su, null, 'superuserMfa "on" from app_config demands the emailed code')
    const su = await login(inst, mail, 'su@example.com', 'su-password-123', '_superusers')
    const supers = await inst.ok(inst.api('GET', '/api/collections/_superusers', undefined, su))
    assert.equal(supers.mfa.enabled, true)
    assert.equal(supers.otp.enabled, true)
    assert.equal(supers.authToken.duration, 24 * 3600, 'superuser tokens follow the configured session length')
    const users = await inst.ok(inst.api('GET', '/api/collections/users', undefined, su))
    assert.equal(users.authToken.duration, 24 * 3600)
  } finally {
    inst.stop()
  }
  // Env wins over app_config when it says something.
  inst = await boot({ hooksDir: hooks, env: env({ AUTH_SESSION_HOURS: '2', AUTH_IDLE_MINUTES: '5', SUPERUSER_MFA: 'off' }) })
  temps.push(inst.dataDir)
  try {
    const cfg = await inst.ok(inst.api('GET', '/api/app/config'))
    assert.equal(cfg.sessionHours, 2, 'AUTH_SESSION_HOURS wins')
    assert.equal(cfg.idleMinutes, 5, 'AUTH_IDLE_MINUTES wins')
    assert.ok(inst.su, 'SUPERUSER_MFA=off wins over app_config "on"')
  } finally {
    inst.stop()
  }
  // Stated in app_config, a production boot needs no SUPERUSER_MFA env.
  write('sessionHours: 24, idleMinutes: 30, superuserMfa: "off"')
  inst = await boot({ hooksDir: hooks, env: env({
    APP_ENV: 'production', PB_PUBLIC_URL: 'https://app.example.com', RATE_LIMITS: 'on', SUPERUSER_IPS: 'any',
  }) })
  temps.push(inst.dataDir)
  try {
    assert.ok(inst.su, 'production boots on the superuserMfa stated in app_config')
    assert.match(inst.logs(), /superuserMfa=off/)
  } finally {
    inst.stop()
  }
  // Invalid values in app_config refuse the boot, naming the key.
  for (const [extra, pattern] of [
    ['sessionHours: 0', /app_config\.sessionHours must be a whole number from 1 to 720/],
    ['idleMinutes: -1', /app_config\.idleMinutes must be a whole number from 0 to 1440/],
    ['superuserMfa: "maybe"', /app_config\.superuserMfa must be off or on/],
  ]) {
    write(extra)
    const r = await boot({ hooksDir: hooks, env: env(), expectFail: true })
    temps.push(r.dataDir)
    assert.notEqual(r.status, 0, `should refuse app_config ${extra}`)
    assert.match(r.output, pattern)
  }
})

test('superuser MFA does not depend on the app sign-in methods', { skip: SKIP }, async () => {
  const inst = await boot({ env: env({ AUTH_METHODS: 'password', AUTH_MFA: 'off', SUPERUSER_MFA: 'on' }) })
  temps.push(inst.dataDir)
  try {
    assert.equal(inst.su, null, 'superuser password alone is not enough')
    const su = await login(inst, mail, 'su@example.com', 'su-password-123', '_superusers')
    const users = await inst.ok(inst.api('GET', '/api/collections/users', undefined, su))
    assert.equal(users.otp.enabled, false, 'users stay password-only')
    assert.equal(users.authAlert.enabled, true, 'new-location alert follows password sign-in')
  } finally {
    inst.stop()
  }
})

test('role rules follow ladder changes; a rule whose minimum role vanished stops the boot', { skip: SKIP }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pbb-rules-e2e-'))
  temps.push(dataDir)
  const LIVE = '(@request.auth.collectionName = "users" && @request.auth.suspended = false && @request.auth.deleted_at = "")'
  const atLeast = (...r) => `(${LIVE} && (${r.map((x) => `@request.auth.role = "${x}"`).join(' || ')}))`
  let inst = await boot({ dataDir, env: env() })
  try {
    await inst.ok(inst.api('POST', '/api/collections', {
      name: 'docs', type: 'base', fields: [{ name: 'title', type: 'text' }],
      listRule: atLeast('staff', 'admin'), createRule: `${atLeast('staff', 'admin')} && @request.body.title != ""`,
    }, inst.su))
  } finally {
    inst.stop()
  }
  // Insert "manager" above staff: "at least staff" must now include it.
  const hooks = mkdtempSync(join(tmpdir(), 'pbb-hooks-'))
  temps.push(hooks)
  cpSync(core.hooks, hooks, { recursive: true })
  const ladder = (roles) => writeFileSync(join(hooks, 'app_config.js'),
    `module.exports = { appName: "Core Test", roles: ${JSON.stringify(roles.map((v) => ({ value: v, label: v })))}, defaultRole: "member" }`)
  ladder(['member', 'staff', 'manager', 'admin'])
  inst = await boot({ dataDir, hooksDir: hooks, env: env() })
  try {
    const docs = await inst.ok(inst.api('GET', '/api/collections/docs', undefined, inst.su))
    assert.equal(docs.listRule, atLeast('staff', 'manager', 'admin'))
    assert.equal(docs.createRule, `${atLeast('staff', 'manager', 'admin')} && @request.body.title != ""`, 'the rest of the rule is untouched')
    assert.match(inst.logs(), /re-applied role rules to the current ladder: docs\.listRule, docs\.createRule/)
    // Reorder: staff moves below member. "At least staff" now covers member too,
    // instead of silently keeping the old set.
  } finally {
    inst.stop()
  }
  ladder(['staff', 'member', 'manager', 'admin'])
  inst = await boot({ dataDir, hooksDir: hooks, env: env() })
  try {
    const docs = await inst.ok(inst.api('GET', '/api/collections/docs', undefined, inst.su))
    assert.equal(docs.listRule, atLeast('staff', 'member', 'manager', 'admin'))
  } finally {
    inst.stop()
  }
  // Drop staff entirely (nobody holds it): the rule's minimum is gone.
  ladder(['member', 'manager', 'admin'])
  const r = await boot({ dataDir, hooksDir: hooks, env: env(), expectFail: true })
  assert.notEqual(r.status, 0)
  assert.match(r.output, /docs\.listRule grants "at least staff", a role no longer in app_config\.js/)
})

test('trusted proxy headers: unset leaves a host-managed setting alone; "none" clears it', { skip: SKIP }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pbb-proxy-e2e-'))
  temps.push(dataDir)
  const headers = async (inst) => (await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))).trustedProxy.headers
  let inst = await boot({ dataDir, env: env() })
  try {
    // What a hosting platform does for its own gateway header.
    const s = await inst.ok(inst.api('GET', '/api/settings', undefined, inst.su))
    await inst.ok(inst.api('PATCH', '/api/settings', { trustedProxy: { ...s.trustedProxy, headers: ['Remote-Address'] } }, inst.su))
  } finally {
    inst.stop()
  }
  inst = await boot({ dataDir, env: env() })
  try {
    assert.deepEqual(await headers(inst), ['Remote-Address'], 'unset: untouched across restarts')
    assert.match(inst.logs(), /proxyHeaders=Remote-Address/)
  } finally {
    inst.stop()
  }
  inst = await boot({ dataDir, env: env({ TRUSTED_PROXY_HEADERS: 'X-Forwarded-For' }) })
  try {
    assert.deepEqual(await headers(inst), ['X-Forwarded-For'], 'set: env wins')
  } finally {
    inst.stop()
  }
  inst = await boot({ dataDir, env: env({ TRUSTED_PROXY_HEADERS: 'none' }) })
  try {
    assert.deepEqual(await headers(inst), [], '"none" clears')
  } finally {
    inst.stop()
  }
})

test('settings encryption is detected from --encryptionEnv, not from a variable name', { skip: SKIP }, async () => {
  const prod = (extra) => env({
    APP_ENV: 'production', PB_PUBLIC_URL: 'https://app.example.com', RATE_LIMITS: 'on', SUPERUSER_MFA: 'off',
    SUPERUSER_IPS: 'any', ...extra,
  })
  // A host that manages its own key under another name: production boots.
  const hosted = await boot({ encryptionEnv: 'HOST_SETTINGS_KEY', env: prod({ PB_ENCRYPTION_KEY: '', HOST_SETTINGS_KEY: 'host-managed-key-0123456789abcde' }) })
  temps.push(hosted.dataDir)
  try {
    assert.match(hosted.logs(), /encryption=on/)
    assert.match(hosted.logs(), /superuserIPs=any/)
    assert.match(hosted.logs(), /SUPERUSER_IPS=any: PocketBase does not restrict the superuser API/)
    const s = await hosted.ok(hosted.api('GET', '/api/settings', undefined, hosted.su))
    assert.deepEqual(s.superuserIPs, [])
  } finally {
    hosted.stop()
  }
  // PB_ENCRYPTION_KEY alone, with PocketBase told to read another variable,
  // encrypts nothing: production refuses.
  const r = await boot({ encryptionEnv: 'HOST_SETTINGS_KEY', env: prod({ HOST_SETTINGS_KEY: '' }), expectFail: true })
  temps.push(r.dataDir)
  assert.notEqual(r.status, 0)
  assert.match(r.output, /settings encryption is required in production/)
})

test('no mail relay: boot warns instead of refusing, so /_/ can be used to set one', { skip: SKIP }, async () => {
  const inst = await boot({ env: env({ SMTP_HOST: '', SMTP_SENDER_ADDRESS: '', AUTH_METHODS: 'otp', AUTH_MFA: 'off' }) })
  temps.push(inst.dataDir)
  try {
    assert.match(inst.logs(), /no mail relay configured/)
    assert.match(inst.logs(), /smtp=off/)
    assert.ok(inst.su, 'the superuser can sign in to configure mail')
  } finally {
    inst.stop()
  }
})
