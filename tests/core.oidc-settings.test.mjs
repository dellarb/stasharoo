// CORE TEST (pocketbase-base). OIDC settings and boot: admin-only, trust
// settings environment-only, invalid env refuses to start, an unreachable
// provider never stops boot or local sign-in.
// PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/core.oidc-settings.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startPocketBase, testEnv, coreOnlyDirs, freePort, SKIP_PORTABLE } from './harness.mjs'

const path = '/api/app/admin/oidc'
const adminLogin = (pb) => pb.ok(pb.api('POST', '/api/collections/users/auth-with-password', {
  identity: 'admin@example.com', password: 'admin-password-1',
}))

test('OIDC settings: admin-only, trust settings env-only, nothing active without a provider', { skip: SKIP_PORTABLE, timeout: 60000 }, async (t) => {
  const dirs = coreOnlyDirs()
  let pb
  t.after(() => { pb?.stop(); pb?.cleanup(); dirs.cleanup() })
  pb = await startPocketBase({
    hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', OIDC_DISPLAY_NAME: 'Environment IdP' }),
  })
  const token = (await adminLogin(pb)).token
  const publicConfig = await pb.ok(pb.api('GET', '/api/app/config'))
  assert.equal(publicConfig.oidc, undefined)
  assert.equal((await pb.api('GET', path)).status, 401)
  await pb.ok(pb.api('POST', '/api/collections/users/records', {
    email: 'member@example.com', password: 'member-password-1', passwordConfirm: 'member-password-1',
    role: publicConfig.roles[0].value, verified: true,
  }, pb.su))
  const member = (await pb.ok(pb.api('POST', '/api/collections/users/auth-with-password', {
    identity: 'member@example.com', password: 'member-password-1',
  }))).token
  assert.equal((await pb.api('GET', path, undefined, member)).status, 403)
  assert.equal((await pb.api('POST', path, { autoRedirect: true }, member)).status, 403)
  assert.equal((await pb.api('POST', '/api/app/admin/oidc-unlink', { user_id: 'x' }, member)).status, 403)

  const before = await pb.ok(pb.api('GET', path, undefined, token))
  assert.equal(before.values.enabled, false)
  assert.equal(before.values.displayName, 'Environment IdP')
  assert.equal(before.managed.displayName, true)
  assert.equal(before.active, false)
  for (const key of ['issuer', 'clientId', 'clientSecret', 'autoLink', 'trustProviderMfa']) {
    assert.equal(before.managed[key], true, key)
    assert.ok(before.envOnly.includes(key), key)
  }
  // An app admin can never choose the provider or what its assertions may do.
  for (const change of [{ issuer: 'https://evil.example' }, { clientId: 'x' }, { clientSecret: 'x' },
    { autoLink: true }, { trustProviderMfa: true }, { displayName: 'Override' }]) {
    const r = await pb.api('POST', path, change, token)
    assert.equal(r.status, 400, JSON.stringify(change))
  }
  const enable = await pb.api('POST', path, { enabled: true }, token)
  assert.equal(enable.status, 400)
  assert.match(enable.json.error, /OIDC_ISSUER_URL/)
  const saved = await pb.ok(pb.api('POST', path, { autoRedirect: true, sessionMaxMinutes: 30 }, token))
  assert.equal(saved.values.autoRedirect, true)
  assert.equal(saved.values.sessionMaxMinutes, 30)
  assert.equal(saved.active, false)
  const audit = await pb.ok(pb.api('GET', '/api/collections/audit_log/records?filter=' + encodeURIComponent('action = "oidc_config_update"'), undefined, pb.su))
  assert.equal(audit.items.length, 1)

  assert.equal((await pb.api('POST', '/api/app/oidc/start', { challenge: 'a'.repeat(43) })).status, 403)
  assert.equal((await pb.ok(pb.api('GET', '/api/app/config'))).oidc, undefined)
  assert.ok((await pb.api('POST', '/api/collections/users/auth-with-oauth2', { provider: 'oidc', code: 'fake' })).status >= 400)
  assert.ok((await pb.api('POST', '/api/collections/users/auth-refresh', {}, token)).status < 300)
  const settings = await pb.ok(pb.api('GET', '/api/settings', undefined, pb.su))
  assert.ok(settings.rateLimits.rules.some(r => r.label === 'POST /api/app/oidc/start'))

  // An independently configured native provider belongs to the operator,
  // not this opt-in feature. It must survive a restart with PBB OIDC off.
  const collection = await pb.ok(pb.api('GET', '/api/collections/users', undefined, pb.su))
  await pb.ok(pb.api('PATCH', '/api/collections/users', { oauth2: {
    ...collection.oauth2, enabled: true, providers: [{
      name: 'oidc', clientId: 'native-client', clientSecret: 'native-secret',
      authURL: 'https://id.example/authorize', tokenURL: 'https://id.example/token',
      userInfoURL: '', pkce: true, extra: { jwksURL: 'https://id.example/jwks', issuers: ['https://id.example'] },
    }],
  } }, pb.su))
  pb.stop()
  pb = await startPocketBase({ dataDir: pb.dataDir, hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password' }) })
  const native = await pb.ok(pb.api('GET', '/api/collections/users', undefined, pb.su))
  assert.equal(native.oauth2.enabled, true)
  assert.equal(native.oauth2.providers[0].clientId, 'native-client')
  assert.equal((await pb.ok(pb.api('GET', '/api/app/config'))).oidc, undefined)
})

test('OIDC boot: invalid environment refuses to start', { skip: SKIP_PORTABLE, timeout: 60000 }, async (t) => {
  for (const [extra, expect] of [
    [{ OIDC_ENABLED: 'yes' }, /OIDC_ENABLED must be true or false/],
    [{ OIDC_ENABLED: 'true' }, /OIDC_ENABLED=true but .*OIDC_ISSUER_URL/],
  ]) {
    const dirs = coreOnlyDirs()
    t.after(() => dirs.cleanup())
    const r = await startPocketBase({ hooksDir: dirs.hooks, migrationsDir: dirs.migrations, expectFail: true,
      env: testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', ...extra }) })
    assert.notEqual(r.status, 0, r.output)
    assert.match(r.output, expect)
  }
})

test('OIDC boot: an unreachable provider leaves SSO off and local sign-in working', { skip: SKIP_PORTABLE, timeout: 60000 }, async (t) => {
  const dirs = coreOnlyDirs()
  let pb
  t.after(() => { pb?.stop(); pb?.cleanup(); dirs.cleanup() })
  const issuer = 'http://127.0.0.1:' + await freePort()
  pb = await startPocketBase({
    hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', OIDC_ENABLED: 'true', OIDC_ISSUER_URL: issuer,
      OIDC_CLIENT_ID: 'client', OIDC_CLIENT_SECRET: 'secret' }),
  })
  assert.match(pb.logs(), /oidc=error/)
  const token = (await adminLogin(pb)).token
  assert.equal((await pb.ok(pb.api('GET', '/api/app/config'))).oidc, undefined)
  const view = await pb.ok(pb.api('GET', path, undefined, token))
  assert.equal(view.active, false)
  assert.match(view.lastError, /discovery/)
  assert.ok(!('clientSecret' in view.values))
  assert.equal(view.hasSecret, true)
  assert.equal((await pb.api('POST', '/api/app/oidc/start', { challenge: 'a'.repeat(43) })).status, 403)
})
