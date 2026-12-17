// CORE TEST (pocketbase-base): upgrading an existing database. The previous
// release's core hooks and migrations build real state (accounts, a suspension,
// audit history, a role-gated collection, open sessions); this checkout then
// boots on the same data dir. Nothing may be lost or loosened.
//
// The previous release is UPGRADE_FROM, else the newest tag, else the last
// commit before the first release. Needs git history (CI: fetch-depth 0);
// skipped when the ref is not available.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REPO, SKIP as NO_IMAGES, coreOnlyDirs, inviteAndAccept, signIn, startMailpit, startPocketBase, testEnv } from './harness.mjs'

const git = (...args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })
const describe = git('describe', '--tags', '--abbrev=0').stdout.trim()
const FROM = process.env.UPGRADE_FROM || describe || 'ef98a63'
const haveRef = git('cat-file', '-e', `${FROM}^{commit}`).status === 0
const SKIP = NO_IMAGES || (haveRef ? false : `git ref ${FROM} not available (shallow clone?)`)

let mail, old, cur
const temps = []

/** The core hooks/migrations of `ref`, with the core test ladder. */
function coreAt(ref) {
  const src = mkdtempSync(join(tmpdir(), 'pbb-old-src-'))
  execSync(`git archive ${ref} pb_hooks pb_migrations | tar -x -C ${src}`, { cwd: REPO })
  const hooks = mkdtempSync(join(tmpdir(), 'pbb-old-hooks-'))
  const migrations = mkdtempSync(join(tmpdir(), 'pbb-old-migs-'))
  for (const f of readdirSync(join(src, 'pb_hooks'))) {
    if (f.startsWith('core_')) copyFileSync(join(src, 'pb_hooks', f), join(hooks, f))
  }
  copyFileSync(join(REPO, 'tests', 'fixtures', 'app_config.js'), join(hooks, 'app_config.js'))
  for (const f of readdirSync(join(src, 'pb_migrations'))) {
    const ts = Number(f.split('_')[0])
    if (ts >= 1700000000 && ts <= 1709999999) copyFileSync(join(src, 'pb_migrations', f), join(migrations, f))
  }
  temps.push(src, hooks, migrations)
  return { hooks, migrations }
}

before(async () => {
  if (SKIP) return
  mail = await startMailpit()
  old = coreAt(FROM)
  cur = coreOnlyDirs()
})

after(() => {
  mail?.stop()
  cur?.cleanup()
  for (const d of temps) rmSync(d, { recursive: true, force: true })
})

test(`upgrade from ${FROM}: accounts, sessions, permissions and audit history survive`, { skip: SKIP }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pbb-upgrade-'))
  mkdirSync(dataDir, { recursive: true })
  temps.push(dataDir)
  const env = testEnv(mail, { AUTH_MFA: 'admin' })
  const LIVE = '(@request.auth.collectionName = "users" && @request.auth.suspended = false && @request.auth.deleted_at = "")'
  const staffRule = `(${LIVE} && (@request.auth.role = "staff" || @request.auth.role = "admin"))`

  // --- the previous release builds state --------------------------------
  let pb = await startPocketBase({ dataDir, hooksDir: old.hooks, migrationsDir: old.migrations, env })
  let before, auditBefore, memberToken, staffToken, adminToken
  try {
    adminToken = await signIn(pb, mail, 'admin@example.com', 'admin-password-1')
    await inviteAndAccept(pb, mail, adminToken, 'member@example.com', 'member')
    const staffId = await inviteAndAccept(pb, mail, adminToken, 'staff@example.com', 'staff')
    const gone = await inviteAndAccept(pb, mail, adminToken, 'gone@example.com', 'member')
    await pb.ok(pb.api('POST', '/api/app/admin/suspend', { user_id: gone, reason: 'left' }, adminToken))
    await pb.ok(pb.api('POST', '/api/collections', {
      name: 'docs', type: 'base', fields: [{ name: 'title', type: 'text' }], listRule: staffRule, createRule: staffRule,
    }, pb.su))
    memberToken = (await pb.ok(pb.api('POST', '/api/collections/users/auth-with-password', { identity: 'member@example.com', password: 'user-password-1' }))).token
    staffToken = (await pb.ok(pb.api('POST', '/api/collections/users/auth-with-password', { identity: 'staff@example.com', password: 'user-password-1' }))).token
    await pb.ok(pb.api('POST', '/api/collections/docs/records', { title: 'kept' }, staffToken))
    before = (await pb.ok(pb.api('GET', '/api/collections/users/records?perPage=200&sort=created', undefined, pb.su))).items
    auditBefore = (await pb.ok(pb.api('GET', '/api/collections/audit_log/records?perPage=500&sort=created', undefined, pb.su))).items
    assert.ok(staffId && auditBefore.length >= 5)
  } finally {
    pb.stop()
  }

  // --- this checkout on the same database --------------------------------
  pb = await startPocketBase({ dataDir, hooksDir: cur.hooks, migrationsDir: cur.migrations, env })
  try {
    const after = (await pb.ok(pb.api('GET', '/api/collections/users/records?perPage=200&sort=created', undefined, pb.su))).items
    const shape = (u) => [u.id, u.email, u.role, u.verified, u.suspended, u.suspended_reason, u.deleted_at, u.full_name]
    assert.deepEqual(after.map(shape), before.map(shape), 'accounts unchanged')
    const auditAfter = (await pb.ok(pb.api('GET', '/api/collections/audit_log/records?perPage=500&sort=created', undefined, pb.su))).items
    assert.deepEqual(auditAfter.map((a) => [a.id, a.action, a.target_id]), auditBefore.map((a) => [a.id, a.action, a.target_id]), 'audit history intact')

    // Sessions: ordinary ones carry on; the admin (covered by AUTH_MFA, and
    // no policy recorded by the old release) signs in again, once.
    assert.equal((await pb.api('POST', '/api/collections/users/auth-refresh', undefined, memberToken)).status, 200)
    assert.equal((await pb.api('POST', '/api/collections/users/auth-refresh', undefined, staffToken)).status, 200)
    assert.equal((await pb.api('POST', '/api/collections/users/auth-refresh', undefined, adminToken)).status, 401)
    adminToken = await signIn(pb, mail, 'admin@example.com', 'admin-password-1')

    // Permissions: the role-gated collection and the admin routes behave as before.
    const docs = await pb.ok(pb.api('GET', '/api/collections/docs', undefined, pb.su))
    assert.equal(docs.listRule, staffRule, 'a rule already matching the ladder is left as is')
    assert.equal((await pb.ok(pb.api('GET', '/api/collections/docs/records', undefined, staffToken))).items.length, 1)
    assert.equal((await pb.ok(pb.api('GET', '/api/collections/docs/records', undefined, memberToken))).items.length, 0)
    assert.equal((await pb.api('GET', '/api/app/admin/accounts', undefined, memberToken)).status, 403)
    const accounts = await pb.ok(pb.api('GET', '/api/app/admin/accounts', undefined, adminToken))
    assert.equal(accounts.items.find((u) => u.email === 'gone@example.com').suspended, true)
    const login = await pb.api('POST', '/api/collections/users/auth-with-password', { identity: 'gone@example.com', password: 'user-password-1' })
    assert.ok(login.status >= 400, 'a suspended account stays locked out')
    assert.doesNotMatch(pb.logs(), /bootstrap admin ready/, 'bootstrap is not repeated')
  } finally {
    pb.stop()
  }
})
