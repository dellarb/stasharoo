// CORE TEST (pocketbase-base): a customised downstream app, using only the
// extension points (no core file edited). Representative of a real app:
//   - the signed-in shell under /admin (app_config.basePath) while the site
//     root serves the app's own public page;
//   - its own ladder (processor < admin) and a collection rule built with
//     ruleAtLeast();
//   - 7-day sliding sessions and a 30-minute idle sign-out, declared in
//     app_config.js (sessionHours/idleMinutes) rather than env;
//   - an app-owned auth collection (`applicants`, emailed code only, 4-hour
//     tokens) configured by the app's own boot hook, which the core must
//     neither reconfigure nor let into core routes.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SKIP, coreOnlyDirs, inviteAndAccept, startMailpit, startPocketBase, testEnv } from './harness.mjs'

const APP_CONFIG = `module.exports = {
  appName: "Downstream",
  roles: [{ value: "processor", label: "Processor" }, { value: "admin", label: "Admin" }],
  defaultRole: "processor",
  basePath: "/admin",
  sessionHours: 168,
  idleMinutes: 30,
}`

const APP_BOOT = `/// <reference path="../pb_data/types.d.ts" />
onBootstrap((e) => {
  e.next()
  if (($os.args || []).indexOf("serve") === -1) return
  e.app.runAllMigrations()
  const c = e.app.findCollectionByNameOrId("applicants")
  c.unmarshalJSON(c.marshalJSON())
  c.passwordAuth.enabled = false
  c.otp.enabled = true
  c.authAlert.enabled = false
  c.authToken.duration = 4 * 3600
  e.app.save(c)
})
`

const APP_MIGRATION = `/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const roles = require(\`\${__hooks}/core_roles.js\`)
  app.save(new Collection({ type: "auth", name: "applicants", fields: [{ name: "full_name", type: "text" }] }))
  const PROCESSOR = roles.ruleAtLeast("processor")
  app.save(new Collection({
    type: "base", name: "requests",
    fields: [{ name: "title", type: "text", required: true }],
    listRule: PROCESSOR, viewRule: PROCESSOR, createRule: PROCESSOR, updateRule: null, deleteRule: null,
  }))
})
`

let mail, pb, core, root
const temps = []

before(async () => {
  if (SKIP) return
  mail = await startMailpit()
  const cfgFile = join(mkdtempSync(join(tmpdir(), 'pbb-ds-cfg-')), 'app_config.js')
  temps.push(join(cfgFile, '..'))
  writeFileSync(cfgFile, APP_CONFIG)
  core = coreOnlyDirs({ appConfig: cfgFile })
  // pb_hooks and pb_public must be siblings, as in the image and a release.
  root = mkdtempSync(join(tmpdir(), 'pbb-ds-'))
  for (const d of ['pb_hooks', 'pb_migrations', 'pb_public/admin']) mkdirSync(join(root, d), { recursive: true })
  cpSync(core.hooks, join(root, 'pb_hooks'), { recursive: true })
  cpSync(core.migrations, join(root, 'pb_migrations'), { recursive: true })
  writeFileSync(join(root, 'pb_hooks', 'app_boot.pb.js'), APP_BOOT)
  writeFileSync(join(root, 'pb_migrations', '1710000000_app_schema.js'), APP_MIGRATION)
  writeFileSync(join(root, 'pb_public', 'index.html'), '<!doctype html><title>public app</title>')
  writeFileSync(join(root, 'pb_public', 'admin', 'index.html'), '<!doctype html><title>staff shell</title>')
  pb = await start()
})

const start = () => startPocketBase({
  dataDir: pb?.dataDir,
  hooksDir: join(root, 'pb_hooks'), migrationsDir: join(root, 'pb_migrations'), publicDir: join(root, 'pb_public'),
  // Mail set in /_/ (as an operator would), not in env. Session length and
  // idle sign-out likewise come from app_config here, not env.
  env: testEnv({ AUTH_MFA: 'off' }), mail,
})

after(() => {
  pb?.stop()
  pb?.cleanup()
  mail?.stop()
  core?.cleanup()
  if (root) rmSync(root, { recursive: true, force: true })
  for (const d of temps) rmSync(d, { recursive: true, force: true })
})

let adminToken, processorToken

test('config reflects the app: base path, ladder, session policy', { skip: SKIP }, async () => {
  const cfg = await pb.ok(pb.api('GET', '/api/app/config'))
  assert.equal(cfg.basePath, '/admin')
  assert.equal(cfg.sessionHours, 168, 'sessionHours from app_config, no env')
  assert.equal(cfg.idleMinutes, 30, 'idleMinutes from app_config, no env')
  assert.deepEqual(cfg.roles.map((r) => r.value), ['processor', 'admin'])
  const users = await pb.ok(pb.api('GET', '/api/collections/users', undefined, pb.su))
  assert.equal(users.authToken.duration, 168 * 3600)
})

test('the shell is served under /admin; the root stays the app\'s own page', { skip: SKIP }, async () => {
  const page = async (path) => (await (await fetch(pb.base + path)).text()).match(/<title>(.*)<\/title>/)?.[1]
  assert.equal(await page('/'), 'public app')
  assert.equal(await page('/some/deep/link'), 'public app')
  assert.equal(await page('/admin/'), 'staff shell')
  assert.equal(await page('/admin/requests/abc123'), 'staff shell')
  const api = await fetch(pb.base + '/api/nope')
  assert.equal(api.status, 404, 'API paths are not swallowed by the shell route')
})

test('emailed links point into the shell under /admin', { skip: SKIP }, async () => {
  adminToken = (await pb.ok(pb.api('POST', '/api/collections/users/auth-with-password',
    { identity: 'admin@example.com', password: 'admin-password-1' }))).token
  const since = new Date().toISOString()
  await inviteAndAccept(pb, mail, adminToken, 'proc@example.com', 'processor')
  const invite = await mail.latest('proc@example.com', /invited/, since)
  assert.match(invite.html, new RegExp(`${pb.base}/admin/#/auth/reset/`))
  await pb.ok(pb.api('POST', '/api/collections/users/request-otp', { email: 'proc@example.com' }))
  const otp = await mail.latest('proc@example.com', /sign-in code/, since)
  assert.match(otp.html, new RegExp(`${pb.base}/admin/#/auth/otp/`))
  processorToken = (await pb.ok(pb.api('POST', '/api/collections/users/auth-with-password',
    { identity: 'proc@example.com', password: 'user-password-1' }))).token
})

test('app rules built from the ladder work for the app\'s roles', { skip: SKIP }, async () => {
  await pb.ok(pb.api('POST', '/api/collections/requests/records', { title: 'first' }, processorToken))
  const list = await pb.ok(pb.api('GET', '/api/collections/requests/records', undefined, adminToken))
  assert.equal(list.items.length, 1)
  assert.equal((await pb.api('POST', '/api/collections/requests/records', { title: 'anon' })).status, 400)
})

test('an app-owned auth collection keeps its own settings and gets nothing from core', { skip: SKIP }, async () => {
  const check = async () => {
    const c = await pb.ok(pb.api('GET', '/api/collections/applicants', undefined, pb.su))
    assert.equal(c.passwordAuth.enabled, false)
    assert.equal(c.otp.enabled, true)
    assert.equal(c.authAlert.enabled, false)
    assert.equal(c.authToken.duration, 4 * 3600)
  }
  await check()
  const a = await pb.ok(pb.api('POST', '/api/collections/applicants/records', { email: 'app@example.com', password: 'x-password-1', passwordConfirm: 'x-password-1' }, pb.su))
  const { token } = await pb.ok(pb.api('POST', `/api/collections/applicants/impersonate/${a.id}`, {}, pb.su))
  assert.equal((await pb.api('GET', '/api/app/admin/accounts', undefined, token)).status, 401, 'not a users account')
  assert.equal((await pb.ok(pb.api('GET', '/api/collections/requests/records', undefined, token))).items.length, 0)
  assert.equal((await pb.ok(pb.api('GET', '/api/collections/users/records', undefined, token))).items.length, 0)
  // A restart re-applies core config; the app's collection is still its own.
  pb.stop()
  pb = await start()
  await check()
})
