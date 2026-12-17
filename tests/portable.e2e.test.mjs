// PORTABLE TEST (pocketbase-base): a stock, unmodified PocketBase binary with
// only pb_hooks/, pb_migrations/ and a built pb_public/ (passed by flag), on an empty
// data dir. No Docker, no mail server. Needs a binary:
//   PB_BIN=$(scripts/fetch-pocketbase.sh) node --test tests/portable.e2e.test.mjs
// RELEASE_DIR=<dir from scripts/package.sh> reuses a built release; otherwise the
// test builds one (npm build, slower).
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PB_BIN, REPO, SKIP_PORTABLE, configuredAppName, freePort, sleep } from './harness.mjs'

const SKIP = SKIP_PORTABLE
const temps = []
let app, bin, release, child, out, base, port, token

const env = () => ({
  PATH: process.env.PATH, HOME: app,
  APP_ENV: 'development', PB_PUBLIC_URL: base, PB_ENCRYPTION_KEY: 'portable-key-0123456789abcdefghi',
  AUTH_METHODS: 'password', SMTP_REQUIRED: '0', RATE_LIMITS: 'off',
  BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'admin-password-1',
})
// Directories are always passed explicitly (never rely on defaults), and the cwd is
// unrelated, so nothing is found by accident.
const cwd = () => tmpdir()
const dirs = (data = join(app, 'pb_data')) => [`--dir=${data}`, `--hooksDir=${join(app, 'pb_hooks')}`,
  `--migrationsDir=${join(app, 'pb_migrations')}`, `--publicDir=${join(app, 'pb_public')}`, '--encryptionEnv=PB_ENCRYPTION_KEY']
const cli = (...args) => spawnSync(bin, [...args, ...dirs()], { env: env(), cwd: cwd(), encoding: 'utf8', timeout: 30000 })

async function serve() {
  out = ''
  child = spawn(bin, ['serve', `--http=127.0.0.1:${port}`, ...dirs()], { env: env(), cwd: cwd() })
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) return } catch { /* not up */ }
    await sleep(250)
  }
  throw new Error('stock binary did not start:\n' + out)
}
async function stop() {
  if (!child || child.exitCode !== null) return
  const done = new Promise((r) => child.once('exit', r))
  child.kill('SIGTERM')
  await done
}
async function api(method, path, body, tok) {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: tok } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers, text }
}

before(async () => {
  if (SKIP) return
  release = process.env.RELEASE_DIR
  if (!release) {
    release = mkdtempSync(join(tmpdir(), 'pbb-release-'))
    temps.push(release)
    const r = spawnSync(join(REPO, 'scripts/package.sh'), [join(release, 'out')], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    release = join(release, 'out')
  }
  // The app dir: binary + the release tree. No pb_data: the binary creates it.
  app = mkdtempSync(join(tmpdir(), 'pbb-portable-'))
  temps.push(app)
  bin = join(app, 'pocketbase')
  copyFileSync(PB_BIN, bin)
  for (const d of ['pb_hooks', 'pb_migrations', 'pb_public']) cpSync(join(release, d), join(app, d), { recursive: true })
  port = await freePort()
  base = `http://127.0.0.1:${port}`
})

after(async () => {
  await stop()
  for (const d of temps) rmSync(d, { recursive: true, force: true })
})

test('the release is exactly hooks, migrations and a built frontend', { skip: SKIP }, () => {
  assert.deepEqual(readdirSync(release).sort(), ['pb_hooks', 'pb_migrations', 'pb_public'])
  assert.ok(existsSync(join(release, 'pb_public', 'index.html')))
  assert.ok(existsSync(join(release, 'pb_public', 'version.json')))
})

test('an empty data dir boots from env alone and creates its own pb_data', { skip: SKIP }, async () => {
  assert.equal(existsSync(join(app, 'pb_data')), false)
  const su = cli('superuser', 'upsert', 'su@example.com', 'su-password-123')
  assert.equal(su.status, 0, su.stderr)
  await serve()
  assert.ok(existsSync(join(app, 'pb_data', 'data.db')))
  assert.match(out, /bootstrap admin ready: admin@example.com/)
})

test('serves the app, SPA fallback, build id, config, JSON 404, security headers', { skip: SKIP }, async () => {
  const page = await api('GET', '/')
  assert.match(page.text, /<div id="root">/)
  assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/)
  assert.equal((await api('GET', '/notes/some-id')).status, 200)
  const version = (await api('GET', '/version.json')).json
  assert.ok(version.build)
  assert.ok(version.appVersion)
  assert.match(version.pocketbaseTarget, /^\d+\.\d+\.\d+$/)
  // The app's configured name (pb_hooks/app_config.js, shipped in the
  // release; no APP_NAME is set here), not a hard-coded one: an app with
  // its own name must pass this.
  assert.equal((await api('GET', '/api/app/config')).json.appName, configuredAppName())
  const miss = await api('GET', '/api/does/not/exist')
  assert.equal(miss.status, 404)
  assert.equal(miss.json.message, 'API route not found.')
  assert.equal((await api('GET', '/_/')).status, 200)
})

test('superuser and the bootstrap admin sign in; admin routes work', { skip: SKIP }, async () => {
  const su = await api('POST', '/api/collections/_superusers/auth-with-password', { identity: 'su@example.com', password: 'su-password-123' })
  assert.equal(su.status, 200)
  const adm = await api('POST', '/api/collections/users/auth-with-password', { identity: 'admin@example.com', password: 'admin-password-1' })
  assert.equal(adm.status, 200)
  token = adm.json.token
  const list = await api('GET', '/api/app/admin/accounts', undefined, token)
  assert.equal(list.status, 200)
  assert.ok(list.json.items.some((u) => u.email === 'admin@example.com' && u.role === 'admin'))
  assert.equal((await api('GET', '/api/app/admin/accounts')).status, 401, 'anonymous is refused')
})

test('restart on the same data dir: bootstrap is not repeated, sign-in still works', { skip: SKIP }, async () => {
  await stop()
  await serve()
  assert.match(out, /bootstrap admin already done/)
  const again = await api('POST', '/api/collections/users/auth-with-password', { identity: 'admin@example.com', password: 'admin-password-1' })
  assert.equal(again.status, 200)
})

test('bad configuration exits non-zero with a reason', { skip: SKIP }, async () => {
  await stop()
  const fresh = mkdtempSync(join(tmpdir(), 'pbb-portable-bad-'))
  temps.push(fresh)
  const r = spawnSync(bin, ['serve', `--http=127.0.0.1:${await freePort()}`, ...dirs(fresh)],
    { env: { ...env(), PB_PUBLIC_URL: 'nope' }, cwd: cwd(), encoding: 'utf8', timeout: 30000 })
  assert.notEqual(r.status, 0)
  assert.match(r.stdout + r.stderr, /refusing to start/)
})
