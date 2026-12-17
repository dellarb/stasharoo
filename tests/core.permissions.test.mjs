// CORE TEST. Real PocketBase via existing harness; no Mailpit required.
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { PB_BIN, PB_IMAGE, coreOnlyDirs, startPocketBase, testEnv } from './harness.mjs'

const SKIP = PB_BIN || spawnSync('docker', ['image', 'inspect', PB_IMAGE], { stdio: 'ignore' }).status === 0
  ? false : 'Requires PB_BIN or the pinned PocketBase Docker image'
const auth = '/api/collections/users/auth-with-password'
const users = '/api/collections/users/records'
const grants = '/api/collections/core_feature_grants/records'
const adminAccounts = '/api/app/admin/accounts'
const setPermission = '/api/app/admin/set-permission'
const items = '/api/collections/feature_test/records'
const audit = '/api/collections/audit_log/records'
const env = testEnv({ AUTH_MFA: 'off', AUTH_METHODS: 'password', SMTP_REQUIRED: '0' })
const config = `module.exports = {
  appName: 'Feature test', defaultRole: 'member',
  permissions: [{key:'orders.manage',label:'Manage orders'}, 'menus.print'],
  roles: [{value:'member'}, {value:'staff',permissions:['menus.print']}, {value:'admin'}]
}`
const migrations = `migrate((app) => {
  const p = require(__hooks + '/core_permissions.js')
  const own = 'owner = @request.auth.id'
  const add = (name, rule) => app.save(new Collection({ type:'base', name,
    fields:[{name:'owner',type:'text',required:true},{name:'value',type:'text'}],
    listRule:rule,viewRule:rule,updateRule:rule+' && @request.body.owner:isset = false' }))
  add('feature_test',p.ruleHasPermission('orders.manage')+' && '+own)
  add('feature_both',p.ruleHasPermission('orders.manage')+' && '+p.ruleHasPermission('menus.print')+' && '+own)
  add('feature_menus',p.ruleHasPermission('menus.print')+' && '+own)
  add('feature_unknown',p.ruleHasPermission('unknown.key')+' && '+own)
}, (app) => { for(const name of ['feature_test','feature_both','feature_menus','feature_unknown']) app.delete(app.findCollectionByNameOrId(name)) })`
const hook = `routerAdd('GET', '/api/test/feature', (e) => {
  const p = require(__hooks + '/core_permissions.js')
  const key = e.request.url.query().get('key')
  const user = p.requirePermission(e,key); if (!user) return
  const id = e.request.url.query().get('id')
  const item = e.app.findRecordById('feature_test',id)
  if(item.getString('owner') !== user.id) return e.json(403,{error:'not owner'})
  return e.json(200,{ok:true})
})`
async function login(pb, email, password) {
  return (await pb.ok(pb.api('POST', auth, { identity: email, password }))).token
}
async function makeUser(pb, email, role) {
  const password = 'permission-test-password-1'
  const user = await pb.ok(pb.api('POST', users, { email, role, verified: true, password, passwordConfirm: password }, pb.su))
  return { id: user.id, email, password, token: await login(pb, email, password) }
}
async function addItem(pb, table, owner) {
  return (await pb.ok(pb.api('POST', '/api/collections/' + table + '/records', { owner, value: 'before' }, pb.su))).id
}
function route(pb, key, item, token) {
  return pb.api('GET', '/api/test/feature?key=' + encodeURIComponent(key) + '&id=' + item, undefined, token)
}
async function decision(pb, user, item, key, collection, allowed) {
  const r = await pb.api('GET', '/api/collections/' + collection + '/records/' + item.native, undefined, user?.token)
  assert.equal(r.status, allowed ? 200 : 404, 'native ' + key + ' ' + JSON.stringify(r))
  const c = await route(pb, key, item.custom, user?.token)
  assert.equal(c.status, allowed ? 200 : user ? 403 : 401, 'route ' + key + ' ' + JSON.stringify(c))
}

test('granular permissions: live native rule, route, admin API and audit', { skip: SKIP, timeout: 120000 }, async () => {
  const dirs = coreOnlyDirs()
  let pb
  try {
    writeFileSync(join(dirs.hooks, 'app_config.js'), config)
    writeFileSync(join(dirs.hooks, 'app_permissions_test.pb.js'), hook)
    writeFileSync(join(dirs.migrations, '1710000000_app_permission_test.js'), migrations)
    pb = await startPocketBase({ env, hooksDir: dirs.hooks, migrationsDir: dirs.migrations })
    const admin = await login(pb, 'admin@example.com', 'admin-password-1')
    const member = await makeUser(pb, 'member@example.com', 'member')
    const staff = await makeUser(pb, 'staff@example.com', 'staff')
    const other = await makeUser(pb, 'other@example.com', 'member')
    const adminUser = await makeUser(pb, 'featureadmin@example.com', 'admin')
    const a = await addItem(pb, 'feature_test', member.id)
    const b = await addItem(pb, 'feature_test', staff.id)
    const c = await addItem(pb, 'feature_test', other.id)
    const d = await addItem(pb, 'feature_test', adminUser.id)
    const m = await addItem(pb, 'feature_menus', member.id)
    const s = await addItem(pb, 'feature_menus', staff.id)
    const ad = await addItem(pb, 'feature_menus', adminUser.id)
    const both = await addItem(pb, 'feature_both', staff.id)
    const u = await addItem(pb, 'feature_unknown', member.id)
    const change = (user, key, granted, token = admin) => pb.api('POST', setPermission, { user_id: user.id, key, granted }, token)
    const order = (user, id, allow) => decision(pb, user, {native:id,custom:id}, 'orders.manage', 'feature_test', allow)
    const menu = (user, native, custom, allow) => decision(pb, user, {native,custom}, 'menus.print', 'feature_menus', allow)
    await order(member, a, false)
    await order(staff, b, false)
    await menu(staff, s, b, true)
    await menu(member, m, a, false)
    await menu(adminUser, ad, d, false)
    await order(adminUser, d, false)
    await order(null, a, false)
    await decision(pb, member, {native:u,custom:a}, 'unknown.key', 'feature_unknown', false)
    assert.equal((await change(member, 'unknown.key', true)).status, 400)
    assert.equal((await change(member, 'orders.manage', 'true')).status, 400)
    assert.equal((await change(member, 'orders.manage', true, member.token)).status, 403)
    assert.equal((await pb.api('POST', grants, { permission_key:'orders.manage',user_id:member.id }, member.token)).status, 403)
    assert.equal((await pb.api('POST', grants, { permission_key:'orders.manage',user_id:member.id }, admin)).status, 403)
    assert.equal((await pb.api('GET', grants, undefined, member.token)).status, 403)
    assert.equal((await pb.api('PATCH', users+'/'+member.id, { role:'admin' }, member.token)).status, 404)
    await pb.ok(change(other, 'orders.manage', true))
    await pb.ok(change(member, 'menus.print', true))
    // Two keys AND-ed in one rule need both: member holds menus.print only.
    const bothMember = await addItem(pb, 'feature_both', member.id)
    assert.equal((await pb.api('GET','/api/collections/feature_both/records/'+bothMember,undefined,member.token)).status,404)
    assert.equal((await pb.api('GET','/api/collections/feature_both/records/'+both,undefined,staff.token)).status,404)
    // Other user has orders; member has a different key. No cross-row leakage.
    await order(member, a, false)
    await order(other, c, true)
    await menu(member, m, a, true)
    await pb.ok(change(member, 'orders.manage', true))
    await order(member, a, true)
    await order(member, c, false)
    assert.equal((await pb.api('GET','/api/collections/feature_both/records/'+bothMember,undefined,member.token)).status,200)
    const list = await pb.ok(pb.api('GET',items,undefined,member.token))
    assert.deepEqual(list.items.map(x=>x.id),[a])
    await pb.ok(pb.api('PATCH',items+'/'+a,{value:'after'},member.token))
    assert.equal((await pb.api('PATCH',items+'/'+c,{value:'denied'},member.token)).status,404)
    await pb.ok(change(staff,'orders.manage',true))
    assert.equal((await pb.api('GET','/api/collections/feature_both/records/'+both,undefined,staff.token)).status,200)
    await pb.ok(change(staff,'menus.print',true))
    await pb.ok(change(staff,'menus.print',false))
    await menu(staff,s,b,true)
    const accounts = await pb.ok(pb.api('GET',adminAccounts,undefined,admin))
    const staffRow = accounts.items.find(x=>x.id===staff.id)
    assert.deepEqual(staffRow.feature_permissions.direct,['orders.manage'])
    assert.deepEqual(staffRow.feature_permissions.role,['menus.print'])
    assert.equal(staffRow.feature_permissions.catalogue.length,2)
    assert.equal((await pb.api('GET',adminAccounts,undefined,member.token)).status,403)
    await pb.ok(change(member,'orders.manage',false))
    await order(member,a,false)
    await menu(member,m,a,true)
    await pb.ok(pb.api('POST','/api/app/admin/set-role',{user_id:staff.id,role:'member'},admin))
    staff.token = await login(pb,staff.email,staff.password)
    await menu(staff,s,b,false)
    await order(staff,b,true)
    assert.equal((await pb.api('GET','/api/collections/feature_both/records/'+both,undefined,staff.token)).status,404)
    const audits = await pb.ok(pb.api('GET',audit+'?perPage=100',undefined,admin))
    const changed = audits.items.filter(x=>x.target_id===member.id && x.detail==='orders.manage')
    assert.ok(changed.some(x=>x.action==='feature_permission_granted' && x.actor_email==='admin@example.com'))
    assert.ok(changed.some(x=>x.action==='feature_permission_revoked' && x.actor_email==='admin@example.com'))
    const ordinary = await pb.ok(pb.api('GET',users+'/'+member.id,undefined,member.token))
    assert.ok(!('feature_permissions' in ordinary))
    await pb.ok(pb.api('PATCH',users+'/'+member.id,{full_name:'Updated'},member.token))
  } finally { pb?.stop(); pb?.cleanup(); dirs.cleanup() }
})

test('without opt-in: existing account/profile behaviour and response shape', { skip: SKIP, timeout: 60000 }, async () => {
  const dirs=coreOnlyDirs()
  let pb
  try {
    pb=await startPocketBase({env,hooksDir:dirs.hooks,migrationsDir:dirs.migrations})
    const admin=await login(pb,'admin@example.com','admin-password-1')
    const user=await makeUser(pb,'ordinary@example.com','member')
    const accounts=await pb.ok(pb.api('GET',adminAccounts,undefined,admin))
    assert.ok(accounts.items.every(x=>!('feature_permissions' in x)))
    assert.equal((await pb.api('POST',setPermission,{user_id:user.id,key:'orders.manage',granted:true},admin)).status,404)
    await pb.ok(pb.api('PATCH',users+'/'+user.id,{full_name:'Still editable'},user.token))
    assert.equal((await pb.api('GET',adminAccounts,undefined,user.token)).status,403)
  } finally {pb?.stop();pb?.cleanup();dirs.cleanup()}
})
