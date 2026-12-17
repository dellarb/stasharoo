// CORE TEST (pocketbase-base). Pure policy only; no crypto/runtime claims.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const p = createRequire(import.meta.url)('../pb_hooks/core_oidc_policy.js')
const c = p.resolve({}, { OIDC_ISSUER_URL: 'https://id.example/tenant', OIDC_CLIENT_ID: 'app', OIDC_CLIENT_SECRET: 'secret' }).values

test('OIDC opt-in defaults and strict per-field environment precedence', () => {
  assert.equal(p.resolve({}, {}).values.enabled, false)
  assert.equal(p.resolve({}, {}).values.sessionMaxMinutes, 60)
  const r = p.resolve({ enabled: true, displayName: 'Saved' }, { OIDC_ENABLED: 'false', OIDC_SESSION_MAX_MINUTES: '10' })
  assert.equal(r.values.enabled, false)
  assert.equal(r.values.displayName, 'Saved')
  assert.equal(r.values.sessionMaxMinutes, 10)
  assert.equal(r.managed.enabled, true)
  assert.equal(r.managed.displayName, false)
  assert.throws(() => p.patch({}, { enabled: true }, r.managed))
  assert.throws(() => p.patch({}, { extra: 'bad' }, {}))
  assert.ok(p.resolve({}, { OIDC_ENABLED: 'yes', OIDC_SESSION_MAX_MINUTES: '0' }).errors.length === 2)
  assert.ok(!('clientSecret' in p.publicView(p.resolve({}, { OIDC_CLIENT_SECRET: 's' })).values))
  assert.equal(p.publicView(p.resolve({}, { OIDC_CLIENT_SECRET: 's' })).hasSecret, true)
})

test('trust settings are environment-only: never read from or written to stored settings', () => {
  const stored = { issuer: 'https://evil.example', clientId: 'x', clientSecret: 'x', autoLink: true, trustProviderMfa: true }
  const r = p.resolve(stored, {})
  for (const key of ['issuer', 'clientId', 'clientSecret']) assert.equal(r.values[key], '')
  assert.equal(r.values.autoLink, false)
  assert.equal(r.values.trustProviderMfa, false)
  for (const key of p.envOnly) {
    assert.equal(r.managed[key], true)
    assert.throws(() => p.patch({}, { [key]: key === 'autoLink' || key === 'trustProviderMfa' ? true : 'https://evil.example' }, {}), /environment/)
  }
  // A legacy stored trust value is dropped on the next save.
  assert.deepEqual(p.patch(stored, { displayName: 'SSO' }, {}), { displayName: 'SSO' })
  assert.equal(p.resolve({}, { OIDC_AUTO_LINK: 'true' }).values.autoLink, true)
})

test('endpoints must be on the issuer origin or an operator-listed origin', () => {
  assert.equal(p.trustedOrigin('https://ID.example/keys', 'https://id.example/tenant', [], false), 'https://id.example')
  assert.throws(() => p.trustedOrigin('https://other.example/keys', 'https://id.example/tenant', [], false))
  assert.equal(p.trustedOrigin('https://other.example/keys', 'https://id.example', [' https://other.example '], false), 'https://other.example')
  assert.throws(() => p.trustedOrigin('http://id.example/keys', 'https://id.example', [], false))
})

test('OIDC configuration rejects insecure URLs, offline access and invalid claims', () => {
  assert.deepEqual(p.validateConfig(c, false), [])
  for (const issuer of ['http://id.example', 'https://user@id.example', 'https://id.example?bad', 'https://id.example\\evil'])
    assert.ok(p.validateConfig({ ...c, issuer }, false).length)
})

test('discovery requires exact issuer, S256, code flow and JWKS', () => {
  const doc = { issuer: c.issuer, code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
    authorization_endpoint: 'https://id.example/auth', token_endpoint: 'https://id.example/token', jwks_uri: 'https://id.example/keys' }
  assert.equal(p.metadata(c, doc, false, []).jwksURL, doc.jwks_uri)
  for (const changes of [{ issuer: 'https://other.example' }, { jwks_uri: '' }, { code_challenge_methods_supported: ['plain'] },
    { response_types_supported: ['token'] }, { token_endpoint: 'https://attacker.example/token' }])
    assert.throws(() => p.metadata(c, { ...doc, ...changes }, false, []))
  assert.equal(p.metadata(c, { ...doc, jwks_uri: 'https://keys.example/jwks' }, false, ['https://keys.example']).jwksURL, 'https://keys.example/jwks')
})

test('verified claims still need exact issuer, nonce, audience, azp and timing', () => {
  const claims = { iss: c.issuer, sub: 'stable', aud: c.clientId, nonce: 'nonce', exp: 300, iat: 100 }
  assert.deepEqual(p.validateClaims(claims, c, 'nonce', 200), { issuer: c.issuer, subject: 'stable' })
  for (const changes of [{ iss: 'https://other.example' }, { sub: '' }, { nonce: 'wrong' }, { aud: 'other' },
    { aud: ['app', 'other'] }, { azp: 'other' }, { exp: 200 }, { iat: 290 }, { nbf: 300 }, { exp: undefined }])
    assert.throws(() => p.validateClaims({ ...claims, ...changes }, c, 'nonce', 200))
})

test('invite-only local account policy and verified email/manual linking', () => {
  const input = { identity: { issuer: c.issuer, subject: 'stable' }, local: { id: 'u', email: 'user@example.com' },
    claims: { email: 'USER@example.com', email_verified: true }, emailClaim: 'email', autoLink: true }
  assert.equal(p.accountDecision(input), 'automatic')
  assert.equal(p.accountDecision({ ...input, autoLink: false }), 'proof_required')
  assert.equal(p.accountDecision({ ...input, autoLink: false, proofUserId: 'u' }), 'manual')
  assert.equal(p.accountDecision({ ...input, autoLink: false, proofUserId: 'other' }), 'deny')
  assert.equal(p.accountDecision({ ...input, claims: { ...input.claims, email_verified: 'true' } }), 'proof_required')
  assert.equal(p.accountDecision({ ...input, local: null }), 'deny')
  assert.equal(p.accountDecision({ ...input, local: { ...input.local, suspended: true } }), 'deny')
  assert.equal(p.accountDecision({ ...input, conflictingLink: true }), 'deny')
  assert.equal(p.accountDecision({ ...input, existingLink: { ...input.identity, userId: 'u' } }), 'existing')
  assert.equal(p.accountDecision({ ...input, existingLink: { ...input.identity, userId: 'other' } }), 'deny')
})

test('manual linking must never switch into another linked local account', () => {
  const identity = { issuer: c.issuer, subject: 's' }
  const local = { id: 'other', email: 'user@example.com' }
  assert.equal(p.accountDecision({ identity, local, proofUserId: 'me',
    existingLink: { ...identity, userId: 'other' } }), 'deny')
})

