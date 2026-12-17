// CORE TEST (pocketbase-base). OIDC end to end on the pinned stock binary with
// a local signed-ID-token provider. PocketBase itself exchanges the code and
// verifies the ID token. No external services or credentials.
// PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/core.oidc-live.test.mjs
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { coreOnlyDirs, startPocketBase, testEnv, SKIP_PORTABLE } from './harness.mjs'

const secret = 'disposable-mock-secret'
const digest = (v) => createHash('sha256').update(v).digest('base64url')
const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
const claims = (v) => JSON.parse(Buffer.from(v.split('.')[1], 'base64url').toString())

async function mockProvider() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }
  const codes = new Map()
  const trace = { tokenRequests: 0 }
  let origin
  const server = createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.url === '/.well-known/openid-configuration') return json(200, {
      issuer: origin, authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token', jwks_uri: origin + '/jwks',
      code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
      id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'],
    })
    if (req.url === '/jwks') return json(200, { keys: [jwk] })
    if (req.url !== '/token' || req.method !== 'POST') return json(404, { error: 'not_found' })
    trace.tokenRequests++
    let body = ''
    for await (const chunk of req) body += chunk
    const params = new URLSearchParams(body)
    const code = params.get('code')
    const tx = codes.get(code)
    if (!tx) return json(400, { error: 'invalid_grant' })
    const basic = req.headers.authorization === 'Basic ' + Buffer.from(tx.clientId + ':' + secret).toString('base64')
    const posted = params.get('client_id') === tx.clientId && params.get('client_secret') === secret
    if (!basic && !posted) return json(401, { error: 'invalid_client' })
    if (params.get('grant_type') !== 'authorization_code' || params.get('redirect_uri') !== tx.redirect ||
        digest(params.get('code_verifier') || '') !== tx.challenge) return json(400, { error: 'invalid_grant' })
    codes.delete(code)
    const now = Math.floor(Date.now() / 1000)
    const payload = { iss: origin, aud: tx.clientId, sub: 'alice', nonce: tx.nonce,
      iat: now, exp: now + 300, email: 'admin@example.com', email_verified: true, ...tx.overrides }
    const signed = part({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' }) + '.' + part(payload)
    let sig = sign('RSA-SHA256', Buffer.from(signed), privateKey)
    if (tx.badSignature) { sig = Buffer.from(sig); sig[0] ^= 1 }
    return json(200, { access_token: 'mock-access-token-must-not-leak', refresh_token: 'mock-refresh-token-must-not-leak',
      token_type: 'Bearer', expires_in: 300, id_token: signed + '.' + sig.toString('base64url') })
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  origin = 'http://127.0.0.1:' + server.address().port
  return { origin, trace, stop: () => server.close(),
    issue(url, overrides = {}, badSignature = false) {
      const q = new URL(url).searchParams
      assert.equal(q.get('response_type'), 'code')
      assert.equal(q.get('code_challenge_method'), 'S256')
      assert.ok(q.get('nonce'))
      assert.ok(q.get('scope').split(' ').includes('openid'))
      const code = randomBytes(24).toString('hex')
      codes.set(code, { clientId: q.get('client_id'), redirect: q.get('redirect_uri'), challenge: q.get('code_challenge'),
        nonce: q.get('nonce'), overrides, badSignature })
      return code
    },
  }
}

const oidcEnv = (idp, extra = {}) => testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', OIDC_ENABLED: 'true',
  OIDC_ISSUER_URL: idp.origin, OIDC_CLIENT_ID: 'pbb-oidc-test', OIDC_CLIENT_SECRET: secret, OIDC_AUTO_LINK: 'false',
  OIDC_SESSION_MAX_MINUTES: '1', ...extra })

function client(pb, idp) {
  const callback = () => pb.base + '/api/app/oidc/callback'
  const password = (identity, pw, extra = {}) => pb.api('POST', '/api/collections/users/auth-with-password', { identity, password: pw, ...extra })
  async function begin({ token, grant, overrides = {}, badSignature = false } = {}) {
    const verifier = randomBytes(32).toString('base64url')
    const body = grant ? { challenge: digest(verifier), link: true, grant } : { challenge: digest(verifier) }
    const result = await pb.ok(pb.api('POST', '/api/app/oidc/start', body, token))
    assert.equal(new URL(result.authorizationURL).searchParams.get('state'), result.state)
    return { verifier, state: result.state, code: idp.issue(result.authorizationURL, overrides, badSignature) }
  }
  async function exchange(tx, { token, state = tx.state, codeVerifier = tx.verifier, headers } = {}) {
    const response = await fetch(pb.base + '/api/collections/users/auth-with-oauth2', {
      method: 'POST', headers: headers || { 'content-type': 'application/json', 'X-PBB-OIDC-State': state,
        ...(token ? { authorization: token } : {}) },
      body: JSON.stringify({ provider: 'oidc', code: tx.code, codeVerifier, redirectURL: callback() }),
    })
    return { status: response.status, json: await response.json() }
  }
  // A fresh local sign-in that asks for a link grant, then start linking.
  async function link(identity, pw, overrides = {}) {
    const local = await pb.ok(password(identity, pw, { oidcLink: true }))
    assert.match(local.meta?.pbbOidcLinkGrant || '', /^[A-Za-z0-9]{48}$/)
    const tx = await begin({ token: local.token, grant: local.meta.pbbOidcLinkGrant, overrides })
    return { local, tx, result: await exchange(tx, { token: local.token }) }
  }
  const audit = async (action) => (await pb.ok(pb.api('GET', '/api/collections/audit_log/records?perPage=200&filter=' +
    encodeURIComponent(`action = "${action}"`), undefined, pb.su))).items
  const links = async () => (await pb.ok(pb.api('GET', '/api/collections/_externalAuths/records?perPage=200', undefined, pb.su))).items
  return { callback, password, begin, exchange, link, audit, links }
}
const deny = async (promise) => {
  const response = await promise
  assert.ok(response.status >= 400 && response.status < 500, 'expected rejection: ' + JSON.stringify(response))
  return response
}

test('OIDC: transaction, fresh-sign-in linking, bounded session, unlink, tombstone, provider change', { skip: SKIP_PORTABLE, timeout: 120000 }, async (t) => {
  const idp = await mockProvider()
  const dirs = coreOnlyDirs()
  let pb
  t.after(() => { pb?.stop(); pb?.cleanup(); dirs.cleanup(); idp.stop() })
  pb = await startPocketBase({ hooksDir: dirs.hooks, migrationsDir: dirs.migrations, env: oidcEnv(idp) })
  assert.match(pb.logs(), /oidc=on/)
  const c = client(pb, idp)
  const config = await pb.ok(pb.api('GET', '/api/app/config'))
  assert.equal(config.oidc?.enabled, true)
  assert.equal(config.oidc.callbackURL, c.callback())

  // A plain (not fresh) session cannot link; neither can a made-up grant.
  const plain = await pb.ok(c.password('admin@example.com', 'admin-password-1'))
  assert.equal(plain.meta, undefined)
  const challenge = digest(randomBytes(32).toString('base64url'))
  await deny(pb.api('POST', '/api/app/oidc/start', { challenge, link: true }, plain.token))
  await deny(pb.api('POST', '/api/app/oidc/start', { challenge, link: true, grant: 'a'.repeat(48) }, plain.token))
  await deny(pb.api('POST', '/api/app/oidc/start', { challenge, link: true, grant: 'a'.repeat(48) }))

  // No live transaction: refused before PocketBase calls the token endpoint.
  const unsolicited = await c.begin()
  const calls = idp.trace.tokenRequests
  await deny(c.exchange(unsolicited, { headers: { 'content-type': 'application/json' } }))
  await deny(c.exchange(unsolicited, { state: 'x'.repeat(48) }))
  assert.equal(idp.trace.tokenRequests, calls)

  await deny(c.exchange(unsolicited, { codeVerifier: randomBytes(32).toString('base64url') }))
  await deny(c.exchange(await c.begin({ overrides: { nonce: 'wrong' } })))
  await deny(c.exchange(await c.begin({ overrides: { aud: 'wrong' } })))
  await deny(c.exchange(await c.begin({ badSignature: true })))
  await deny(c.exchange(await c.begin())) // verified email alone cannot link with auto-link off
  await deny(c.exchange(await c.begin({ overrides: { sub: 'uninvited', email: 'uninvited@example.com' } })))

  // Link after a fresh local sign-in; the grant works once.
  const callbackResponse = await fetch(c.callback() + '?state=' + 'a'.repeat(48) + '&code=x', { redirect: 'manual' })
  assert.equal(callbackResponse.status, 303)
  assert.match(callbackResponse.headers.get('location'), /#\/oidc-callback\?state=/)
  const first = await c.link('admin@example.com', 'admin-password-1')
  assert.equal(first.result.status, 200, JSON.stringify(first.result.json))
  assert.equal(first.result.json.record.id, first.local.record.id)
  assert.equal(first.result.json.meta?.pbbOidc, true)
  assert.equal(claims(first.result.json.token).refreshable, false)
  assert.ok(claims(first.result.json.token).exp <= Math.floor(Date.now() / 1000) + 62)
  assert.ok(!JSON.stringify(first.result.json).includes('must-not-leak'))
  assert.equal((await c.audit('oidc_link')).length, 1)
  await deny(pb.api('POST', '/api/app/oidc/start', { challenge, link: true, grant: first.local.meta.pbbOidcLinkGrant }, first.local.token))
  await deny(c.exchange(first.tx, { token: first.local.token }))

  // Repeat sign-in: bounded, refresh cannot extend it, local refresh unaffected.
  const next = await c.exchange(await c.begin())
  assert.equal(next.status, 200, JSON.stringify(next.json))
  assert.equal(next.json.record.id, first.local.record.id)
  assert.equal((await c.audit('oidc_login')).length, 2)
  const refreshed = await pb.ok(pb.api('POST', '/api/collections/users/auth-refresh', {}, next.json.token))
  assert.equal(claims(refreshed.token).refreshable, false)
  assert.ok(claims(refreshed.token).exp <= claims(next.json.token).exp)
  assert.equal(claims((await pb.ok(pb.api('POST', '/api/collections/users/auth-refresh', {}, first.local.token))).token).refreshable, true)
  assert.equal((await pb.ok(pb.api('GET', '/api/app/oidc/me', undefined, next.json.token))).linked, true)

  // A second identity cannot be linked to an account that already has one.
  assert.equal((await c.link('admin@example.com', 'admin-password-1', { sub: 'different-subject' })).result.status, 403)

  // Admin settings apply at once, without a restart.
  const admin = (await pb.ok(c.password('admin@example.com', 'admin-password-1'))).token
  const saved = await pb.ok(pb.api('POST', '/api/app/admin/oidc', { displayName: 'Renamed' }, admin))
  assert.equal(saved.active, true)
  assert.equal((await pb.ok(pb.api('GET', '/api/app/config'))).oidc.displayName, 'Renamed')
  assert.equal((await c.exchange(await c.begin())).status, 200)

  // Local suspension blocks SSO.
  const adminId = first.local.record.id
  await pb.ok(pb.api('PATCH', '/api/collections/users/records/' + adminId, { suspended: true }, pb.su))
  await deny(c.exchange(await c.begin()))
  await pb.ok(pb.api('PATCH', '/api/collections/users/records/' + adminId, { suspended: false }, pb.su))

  // Native deletion must not bypass the session-revoking unlink route.
  const nativeLink = (await c.links()).find(link => link.recordRef === adminId)
  assert.ok(nativeLink)
  const linkedUser = (await pb.ok(c.password('admin@example.com', 'admin-password-1'))).token
  assert.equal((await pb.api('DELETE', '/api/collections/_externalAuths/records/' + nativeLink.id, undefined, linkedUser)).status, 403)
  assert.equal((await c.links()).length, 1)

  // Self-unlink removes the identity and ends every session.
  const mine = (await pb.ok(c.password('admin@example.com', 'admin-password-1'))).token
  await pb.ok(pb.api('POST', '/api/app/oidc/unlink', {}, mine))
  assert.equal((await pb.api('GET', '/api/app/oidc/me', undefined, mine)).status, 401)
  assert.equal((await c.audit('oidc_unlink')).length, 1)
  await deny(c.exchange(await c.begin()))

  // A member links; an admin unlinks them; a tombstone drops a link.
  const role = config.roles[0].value
  for (const [email, sub] of [['member@example.com', 'bob'], ['gone@example.com', 'carol']]) {
    await pb.ok(pb.api('POST', '/api/collections/users/records', { email, password: 'member-password-1',
      passwordConfirm: 'member-password-1', role, verified: true }, pb.su))
    assert.equal((await c.link(email, 'member-password-1', { sub, email })).result.status, 200)
  }
  const admin2 = (await pb.ok(c.password('admin@example.com', 'admin-password-1'))).token
  const accounts = (await pb.ok(pb.api('GET', '/api/app/admin/accounts', undefined, admin2))).items
  const member = accounts.find(a => a.email === 'member@example.com')
  const gone = accounts.find(a => a.email === 'gone@example.com')
  assert.equal(member.oidc_linked, true)
  assert.equal(accounts.find(a => a.email === 'admin@example.com').oidc_linked, false)
  await pb.ok(pb.api('POST', '/api/app/admin/oidc-unlink', { user_id: member.id }, admin2))
  assert.equal((await c.audit('oidc_unlink')).length, 2)
  await deny(pb.api('POST', '/api/app/admin/oidc-unlink', { user_id: member.id }, admin2))
  await pb.ok(pb.api('POST', '/api/app/admin/delete', { user_id: gone.id }, admin2))
  assert.deepEqual((await c.links()).map(l => l.recordRef), [])

  // Re-link the member, then change the provider's client: old links go.
  const beforeReset = await c.link('member@example.com', 'member-password-1', { sub: 'bob', email: 'member@example.com' })
  assert.equal(beforeReset.result.status, 200)
  assert.equal((await c.links()).length, 1)
  pb.stop()
  const dataDir = pb.dataDir
  pb = await startPocketBase({ dataDir, hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: oidcEnv(idp, { OIDC_CLIENT_ID: 'pbb-oidc-test-2' }) })
  const c2 = client(pb, idp)
  assert.equal((await c2.links()).length, 0)
  assert.equal((await c2.audit('oidc_links_reset')).length, 1)
  assert.equal((await pb.api('GET', '/api/app/oidc/me', undefined, beforeReset.result.json.token)).status, 401)
  assert.equal((await pb.api('POST', '/api/collections/users/auth-refresh', {}, beforeReset.local.token)).status, 401)
  await deny(c2.exchange(await c2.begin({ overrides: { sub: 'bob', email: 'member@example.com' } })))
})

test('OIDC with MFA: the link is audited even when the second factor is pending; provider MFA trust is opt-in', { skip: SKIP_PORTABLE, timeout: 120000 }, async (t) => {
  const idp = await mockProvider()
  const dirs = coreOnlyDirs()
  let pb
  t.after(() => { pb?.stop(); pb?.cleanup(); dirs.cleanup(); idp.stop() })
  const mfa = { AUTH_MFA: 'all', AUTH_METHODS: 'password,otp', OIDC_AUTO_LINK: 'true' }
  pb = await startPocketBase({ hooksDir: dirs.hooks, migrationsDir: dirs.migrations, env: oidcEnv(idp, mfa) })
  let c = client(pb, idp)
  const challenged = await c.exchange(await c.begin())
  assert.equal(challenged.status, 401, JSON.stringify(challenged.json))
  assert.ok(challenged.json.mfaId)
  assert.equal((await c.audit('oidc_link')).length, 1)
  assert.equal((await c.audit('oidc_login')).length, 0)
  const done = await pb.ok(c.password('admin@example.com', 'admin-password-1', { mfaId: challenged.json.mfaId }))
  assert.equal(done.meta?.pbbOidc, true)
  assert.equal(claims(done.token).refreshable, false)
  assert.equal((await c.audit('oidc_login')).length, 1)

  const pending = await c.exchange(await c.begin())
  assert.equal(pending.status, 401)
  assert.ok(pending.json.mfaId)

  pb.stop()
  pb = await startPocketBase({ dataDir: pb.dataDir, hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: oidcEnv(idp, { ...mfa, OIDC_ENABLED: 'false' }) })
  c = client(pb, idp)
  // The previous provider's first factor must not turn into a renewable
  // password session when OIDC is disabled.
  await deny(c.password('admin@example.com', 'admin-password-1', { mfaId: pending.json.mfaId }))
  assert.equal((await pb.ok(pb.api('GET', '/api/app/config'))).oidc, undefined)
  pb.stop()
  pb = await startPocketBase({ dataDir: pb.dataDir, hooksDir: dirs.hooks, migrationsDir: dirs.migrations,
    env: oidcEnv(idp, { ...mfa, OIDC_TRUST_PROVIDER_MFA: 'true' }) })
  c = client(pb, idp)
  await deny(c.password('admin@example.com', 'admin-password-1', { mfaId: pending.json.mfaId }))
  const trusted = await c.exchange(await c.begin())
  assert.equal(trusted.status, 200, JSON.stringify(trusted.json))
  assert.equal(trusted.json.meta?.pbbOidc, true)
})
