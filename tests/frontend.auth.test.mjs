// CORE TEST (pocketbase-base): FRONTEND SESSION GUARDS. The decisions behind
// centralised session invalidation and sliding renewal live in
// frontend/src/core/lib/authGuard.ts — pure, so Node imports the TypeScript
// directly (type stripping) and these cases are the contract the core client
// (and any app-owned client) is wired to: only a 401 carried by the
// still-current token ends a session; a refresh or file token minted for a
// previous account is discarded, never saved; renewal happens in the second
// half of the token's life, at most once per gap across tabs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  authorizationFrom,
  fetchFileToken,
  FileTokenCache,
  fileTokenOwner,
  isAuthAttemptUrl,
  isAuthRejection,
  isExpiredSession,
  refreshSession,
  renewalDue,
  RENEW_MIN_GAP_MS,
  shouldInvalidateSession,
} from '../frontend/src/core/lib/authGuard.ts'

test('only 401 is an authentication rejection', () => {
  assert.equal(isAuthRejection(401), true)
  for (const status of [400, 403, 404, 408, 429, 500, 0, null, undefined]) {
    assert.equal(isAuthRejection(status), false, `status ${status} must not end a session`)
  }
})

test('session invalidation needs a 401 from the still-current token', () => {
  assert.equal(shouldInvalidateSession(401, 'tok-a', 'tok-a'), true)
  // Signed out while the request was in flight: nothing to clear.
  assert.equal(shouldInvalidateSession(401, 'tok-a', ''), false)
  // A different account signed in meanwhile: never clear their session.
  assert.equal(shouldInvalidateSession(401, 'tok-a', 'tok-b'), false)
  // No credential was sent (signed-out request): nothing to invalidate.
  assert.equal(shouldInvalidateSession(401, null, ''), false)
  assert.equal(shouldInvalidateSession(401, '', ''), false)
  // Wrong role / not yours / rate limited: the session itself is fine.
  for (const status of [403, 404, 429]) {
    assert.equal(shouldInvalidateSession(status, 'tok-a', 'tok-a'), false, `status ${status}`)
  }
})

test('refresh saves its result while the session is still current', async () => {
  let current = 'tok-a'
  const saved = []
  const outcome = await refreshSession({
    snapshotToken: 'tok-a',
    currentToken: () => current,
    request: async () => ({ token: 'tok-a2' }),
    save: (r) => { saved.push(r); current = r.token },
  })
  assert.equal(outcome.applied, true)
  assert.equal(outcome.result.token, 'tok-a2')
  assert.equal(current, 'tok-a2')
  assert.equal(saved.length, 1)
})

test('refresh resolving after manual sign-out is discarded, not saved', async () => {
  let current = 'tok-a'
  let saves = 0
  const outcome = await refreshSession({
    snapshotToken: 'tok-a',
    currentToken: () => current,
    request: async () => { current = ''; return { token: 'tok-a2' } },
    save: () => { saves += 1 },
  })
  assert.equal(outcome.applied, false)
  assert.equal(outcome.result, null)
  assert.equal(saves, 0, 'the refreshed token must not resurrect the signed-out session')
  assert.equal(current, '')
})

test('refresh resolving after an account switch leaves the new session untouched', async () => {
  let current = 'tok-a'
  let saves = 0
  const outcome = await refreshSession({
    snapshotToken: 'tok-a',
    currentToken: () => current,
    request: async () => { current = 'tok-b'; return { token: 'tok-a2' } },
    save: () => { saves += 1 },
  })
  assert.equal(outcome.applied, false)
  assert.equal(saves, 0)
  assert.equal(current, 'tok-b', 'discarding must not clear the session that replaced it')
})

test('a rejected refresh propagates and saves nothing (429 stays transient upstream)', async () => {
  let saves = 0
  await assert.rejects(
    refreshSession({
      snapshotToken: 'tok-a',
      currentToken: () => 'tok-a',
      request: async () => { throw Object.assign(new Error('rate limited'), { status: 429 }) },
      save: () => { saves += 1 },
    }),
    /rate limited/,
  )
  assert.equal(saves, 0)
})

test('an expired-but-present token is an ended session; no token is not', () => {
  assert.equal(isExpiredSession('tok-a', false), true)
  assert.equal(isExpiredSession('tok-a', true), false)
  assert.equal(isExpiredSession('', false), false)
})

test('auth-attempt URLs are excluded from central 401 handling', () => {
  for (const url of [
    'https://x/api/collections/users/auth-with-password',
    'https://x/api/collections/users/auth-with-otp',
    'https://x/api/collections/users/auth-refresh',
  ]) assert.equal(isAuthAttemptUrl(url), true, url)
  for (const url of [
    'https://x/api/files/token',
    'https://x/api/collections/users/records',
    'https://x/api/app/admin/accounts',
  ]) assert.equal(isAuthAttemptUrl(url), false, url)
})

test('authorizationFrom reads the sent token from any header shape', () => {
  assert.equal(authorizationFrom({ Authorization: 'tok' }), 'tok')
  assert.equal(authorizationFrom({ authorization: 'tok' }), 'tok')
  assert.equal(authorizationFrom(new Headers({ Authorization: 'tok' })), 'tok')
  assert.equal(authorizationFrom([['Authorization', 'tok']]), 'tok')
  assert.equal(authorizationFrom({ 'Content-Type': 'application/json' }), null)
  assert.equal(authorizationFrom(null), null)
  assert.equal(authorizationFrom(undefined), null)
})

test('file token cache honours owner and TTL, and clears on demand', () => {
  const cache = new FileTokenCache()
  const a = fileTokenOwner('tok-a', 'user-a')
  const b = fileTokenOwner('tok-b', 'user-b')
  cache.set('file-a', a, 1_000_000)
  assert.equal(cache.get(a, 1_030_000), 'file-a')
  assert.equal(cache.get(b, 1_030_000), null, "another account's token must not be served")
  assert.equal(cache.get(a, 1_061_001), null, 'past the TTL it is re-minted')
  cache.set('file-a2', a, 2_000_000)
  cache.clear()
  assert.equal(cache.get(a, 2_000_000), null)
})

test('fetchFileToken serves the cache for the same owner instead of re-minting', async () => {
  const cache = new FileTokenCache()
  let fetches = 0
  const args = {
    cache,
    owner: () => fileTokenOwner('tok-a', 'user-a'),
    fetchToken: async () => { fetches += 1; return 'file-a' },
    now: () => 5_000,
  }
  assert.equal(await fetchFileToken(args), 'file-a')
  assert.equal(await fetchFileToken(args), 'file-a')
  assert.equal(fetches, 1)
})

test('a file token minted for the previous account mid-flight is discarded', async () => {
  const cache = new FileTokenCache()
  let owner = fileTokenOwner('tok-a', 'user-a')
  let fetches = 0
  const value = await fetchFileToken({
    cache,
    owner: () => owner,
    fetchToken: async () => {
      fetches += 1
      if (fetches === 1) { owner = fileTokenOwner('tok-b', 'user-b'); return 'file-a' }
      return 'file-b'
    },
    now: () => 7_000,
  })
  assert.equal(value, 'file-b')
  assert.equal(cache.get(owner, 7_000), 'file-b')
  assert.equal(cache.get(fileTokenOwner('tok-a', 'user-a'), 7_000), null)
})

test('sign-out mid-mint re-mints signed out and surfaces the rejection, caching nothing', async () => {
  const cache = new FileTokenCache()
  const a = fileTokenOwner('tok-a', 'user-a')
  let owner = a
  let fetches = 0
  await assert.rejects(
    fetchFileToken({
      cache,
      owner: () => owner,
      fetchToken: async () => {
        fetches += 1
        if (fetches === 1) { owner = fileTokenOwner('', null); return 'file-a' }
        throw Object.assign(new Error('unauthorized'), { status: 401 })
      },
      now: () => 9_000,
    }),
    /unauthorized/,
  )
  assert.equal(cache.get(a, 9_000), null)
})

test('file token owners differ across accounts and credentials', () => {
  assert.notEqual(fileTokenOwner('tok', 'user-a'), fileTokenOwner('tok', 'user-b'))
  assert.notEqual(fileTokenOwner('tok-1', 'user-a'), fileTokenOwner('tok-2', 'user-a'))
  assert.equal(fileTokenOwner('tok', 'user-a'), fileTokenOwner('tok', 'user-a'))
})

test('sliding renewal: second half of the lifetime, capped at a day, throttled across tabs', () => {
  const H = 3600_000
  const now = 1_000 * H
  const due = (expIn, sessionHours, lastRefreshAgo = 10 * H) =>
    renewalDue({ exp: now + expIn, now, sessionHours, lastRefresh: now - lastRefreshAgo })
  // 8-hour tokens renew once under 4 hours remain.
  assert.equal(due(5 * H, 8), false)
  assert.equal(due(3.9 * H, 8), true)
  // Week-long tokens renew within the last day, not the last 3.5 days.
  assert.equal(due(48 * H, 168), false)
  assert.equal(due(23 * H, 168), true)
  // Another tab refreshed moments ago: skip.
  assert.equal(due(3 * H, 8, RENEW_MIN_GAP_MS - 1), false)
  assert.equal(due(3 * H, 8, RENEW_MIN_GAP_MS), true)
  // Expired, no expiry claim, or unknown lifetime (config not loaded): never.
  assert.equal(due(-1, 8), false)
  assert.equal(renewalDue({ exp: 0, now, sessionHours: 8, lastRefresh: 0 }), false)
  assert.equal(due(1 * H, 0), false)
})
