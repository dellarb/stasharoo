// CORE TEST (pocketbase-base). The native non-renewable token OIDC sign-in
// issues (newStaticAuthToken): bounded lifetime, refresh cannot extend it,
// expiry and local suspension end it. Run on the pinned stock binary:
// PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/core.oidc-session.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coreOnlyDirs, startPocketBase, testEnv, sleep, SKIP_PORTABLE } from './harness.mjs'

const seconds = 15
const claim = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
const users = '/api/collections/users'

test('OIDC session: static token lifetime, native refresh and local revocation', { skip: SKIP_PORTABLE, timeout: 90000 }, async (t) => {
  const dirs = coreOnlyDirs()
  let pb
  t.after(() => {
    pb?.stop()
    pb?.cleanup()
    dirs.cleanup()
  })
  // A superuser-only mint route, ONLY in a throwaway copy of the core hooks.
  writeFileSync(join(dirs.hooks, 'test_static_auth.pb.js'), [
    'routerAdd("POST", "/api/test/static-auth", (e) => {',
    '  const r = e.app.findAuthRecordByEmail("users", "admin@example.com")',
    '  return e.json(200, { token: r.newStaticAuthToken(' + seconds * 1000000000 + '), id: r.id })',
    '}, $apis.requireSuperuserAuth())',
  ].join('\n'))
  pb = await startPocketBase({
    hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', AUTH_SESSION_HOURS: '8' }),
  })
  assert.ok(pb.su, 'test harness requires independent superuser authentication')
  const local = await pb.ok(pb.api('POST', users + '/auth-with-password', {
    identity: 'admin@example.com', password: 'admin-password-1',
  }))
  assert.ok(claim(local.token).exp * 1000 > Date.now() + seconds * 1000)
  const issue = () => pb.ok(pb.api('POST', '/api/test/static-auth', {}, pb.su))
  assert.ok((await pb.api('POST', '/api/test/static-auth', {}, local.token)).status >= 400,
    'temporary mint route must not be available to app admins')
  const started = Date.now()
  const { token, id } = await issue()
  const deadline = claim(token).exp
  assert.ok(deadline * 1000 <= started + (seconds + 2) * 1000, 'static token duration must be bounded')
  assert.ok(deadline * 1000 > Date.now(), 'fresh token already expired')
  assert.equal(claim(token).refreshable, false, 'fixed grant must be marked nonrenewable')
  const path = users + '/records/' + id
  assert.equal((await pb.api('GET', path, undefined, token)).status, 200)
  const refresh = await pb.api('POST', users + '/auth-refresh', {}, token)
  await t.test('native refresh cannot extend static expiry', () => {
    if (refresh.status < 300) {
      assert.ok(refresh.json?.token, 'successful refresh must return token')
      assert.ok(claim(refresh.json.token).exp <= deadline, 'refresh extends original expiry')
    } else {
      assert.ok(refresh.status >= 400 && refresh.status < 500, 'expected deliberate client rejection, not server error')
    }
  })
  await sleep(Math.max(0, deadline * 1000 - Date.now()) + 1200)
  await t.test('expired static token cannot read or refresh native API', async () => {
    const read = await pb.api('GET', path, undefined, token)
    const renew = await pb.api('POST', users + '/auth-refresh', {}, token)
    assert.ok(read.status >= 400 && read.status < 500, 'expired bearer can read record')
    assert.ok(renew.status >= 400 && renew.status < 500, 'expired bearer can refresh')
    if (refresh.status < 300) {
      const replacement = await pb.api('GET', path, undefined, refresh.json.token)
      assert.ok(replacement.status >= 400 && replacement.status < 500, 'replacement bearer remains valid')
    }
  })
  await t.test('ordinary password session remains renewable', async () => {
    const next = await pb.ok(pb.api('POST', users + '/auth-refresh', {}, local.token))
    assert.ok(claim(next.token).exp > deadline)
  })
  await t.test('local suspension invalidates a fresh static token', async () => {
    const fresh = await issue()
    assert.equal((await pb.api('GET', path, undefined, fresh.token)).status, 200)
    await pb.ok(pb.api('PATCH', path, { suspended: true }, pb.su))
    const denied = await pb.api('GET', path, undefined, fresh.token)
    assert.ok(denied.status >= 400 && denied.status < 500)
  })
})
