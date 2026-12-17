// IMAGE SMOKE TEST (pocketbase-base): the built image through its real
// entrypoint (privilege drop, superuser sync, serve). Build it first:
//   docker build -t pocketbase-base:latest .      (APP_IMAGE overrides the tag)
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { PIN, REPO, configuredAppName, freePort } from './harness.mjs'

const IMAGE = process.env.APP_IMAGE || 'pocketbase-base:latest'
const SKIP = spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0 ? false : `image ${IMAGE} not built`
let id, base, dir

function run(env, detached) {
  const args = ['run', ...(detached ? ['-d'] : ['--rm']), '--network', 'host',
    '-e', `PUID=${process.getuid()}`, '-e', `PGID=${process.getgid()}`,
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    '-v', `${dir}:/pb_data`, IMAGE]
  return detached ? execFileSync('docker', args, { encoding: 'utf8' }).trim() : spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 })
}

before(async () => {
  if (SKIP) return
  dir = mkdtempSync(join(tmpdir(), 'pbb-img-'))
  chmodSync(dir, 0o777)
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  id = run({
    APP_ENV: 'development', PB_PORT: port, PB_PUBLIC_URL: base, PB_ENCRYPTION_KEY: 'img-test-key-0123456789abcdefghi',
    SMTP_REQUIRED: '0', DEV_SUPERUSER_SYNC: '1', DEV_SUPERUSER_EMAIL: 'su@example.com', DEV_SUPERUSER_PASSWORD: 'su-password-123',
  }, true)
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('image did not start:\n' + spawnSync('docker', ['logs', id], { encoding: 'utf8' }).stderr)
})

after(() => {
  if (id) spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' })
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('image serves the app, the API and the build id', { skip: SKIP }, async () => {
  const page = await fetch(base + '/')
  assert.match(await page.text(), /<div id="root">/)
  assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/, 'the app page carries the CSP')
  const deep = await fetch(base + '/notes/some-id')
  assert.equal(deep.status, 200, 'SPA fallback for deep links')
  const version = await (await fetch(base + '/version.json')).json()
  assert.ok(version.build)
  assert.ok(version.appVersion)
  assert.equal(version.pocketbaseTarget, PIN.PB_VERSION)
  const cfg = await (await fetch(base + '/api/app/config')).json()
  // The app's configured name (pb_hooks/app_config.js; no APP_NAME is set
  // here), not a hard-coded one: an app with its own name must pass this.
  assert.equal(cfg.appName, configuredAppName())
  const su = await fetch(base + '/api/collections/_superusers/auth-with-password', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: 'su@example.com', password: 'su-password-123' }),
  })
  assert.equal(su.status, 200, 'DEV_SUPERUSER_SYNC upserted the superuser')
})

test('image exits non-zero on bad configuration', { skip: SKIP }, async () => {
  const keep = dir
  dir = mkdtempSync(join(tmpdir(), 'pbb-img-bad-'))
  chmodSync(dir, 0o777)
  const r = run({ APP_ENV: 'development', PB_PORT: await freePort(), PB_PUBLIC_URL: 'nope', SMTP_REQUIRED: '0' }, false)
  // The entrypoint refuses the dev superuser sync in production before PocketBase runs.
  const sync = run({ APP_ENV: 'production', DEV_SUPERUSER_SYNC: '1', DEV_SUPERUSER_EMAIL: 'su@example.com', DEV_SUPERUSER_PASSWORD: 'su-password-123' }, false)
  rmSync(dir, { recursive: true, force: true })
  dir = keep
  assert.notEqual(r.status, 0)
  assert.match(String(r.stdout) + String(r.stderr) + String(r.error ?? ''), /refusing to start/)
  assert.notEqual(sync.status, 0)
  assert.match(String(sync.stderr), /DEV_SUPERUSER_SYNC=1 is not allowed with APP_ENV=production/)
})

test('Dockerfile pins the same PocketBase as pocketbase.version', () => {
  const df = readFileSync(join(REPO, 'Dockerfile'), 'utf8')
  assert.equal(df.match(/^ARG PB_VERSION=(\S+)/m)?.[1], PIN.PB_VERSION)
  assert.equal(df.match(/^ARG PB_IMAGE_DIGEST=(\S+)/m)?.[1], PIN.PB_IMAGE_DIGEST)
  assert.match(df, new RegExp(`^FROM ${PIN.PB_IMAGE.replace(/[./]/g, '\\$&')}:`, 'm'))
})
