// CORE TEST. No Docker or network required.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { checkCore, isCore } from '../scripts/check-core.mjs'

test('core ownership excludes app logic and shared files', () => {
  for (const path of ['pb_hooks/core_log.js', 'pb_migrations/1700000000_core.js',
    'frontend/src/core/new.ts', 'tests/core.drift.test.mjs', 'scripts/check-core.mjs',
    'frontend/src/vite-env.d.ts']) assert.equal(isCore(path), true, path)
  for (const path of ['pb_hooks/app_config.js', 'pb_migrations/1710000000_app.js',
    'frontend/src/app/config.ts', 'tests/app.example.test.mjs', 'Dockerfile',
    'docs/gatemate/spec.md', 'scripts/test.sh']) assert.equal(isCore(path), false, path)
})

test('drift detects staged and unstaged edits, deletions and extra core files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pbb-drift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  const put = (path, contents) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), contents)
  }
  git('init', '-q')
  git('config', 'user.name', 'PBB test')
  git('config', 'user.email', 'test@example.invalid')
  put('pb_hooks/core_version.js', 'module.exports = { version: "0.1.0" }')
  put('pb_hooks/core_a.js', 'a')
  put('pb_hooks/core_b.js', 'b')
  put('frontend/src/core/a.ts', 'a')
  git('add', '.')
  git('commit', '-qm', 'base')
  git('tag', 'v0.1.0')
  assert.deepEqual(checkCore(root).changed, [])
  put('pb_hooks/app_config.js', 'app')
  assert.deepEqual(checkCore(root).extra, [])
  put('pb_hooks/core_a.js', 'changed')
  git('add', 'pb_hooks/core_a.js')
  put('pb_hooks/core_a.js', 'a') // staged drift remains even if the worktree matches
  put('frontend/src/core/a.ts', 'modified')
  git('rm', '-q', 'pb_hooks/core_b.js')
  put('pb_hooks/core_extra.js', 'extra')
  put('frontend/src/core/extra.ts', 'extra')
  git('add', 'frontend/src/core/extra.ts')
  const result = checkCore(root)
  assert.deepEqual(result.changed, ['frontend/src/core/a.ts', 'pb_hooks/core_a.js'])
  assert.deepEqual(result.missing, ['pb_hooks/core_b.js'])
  assert.deepEqual(result.extra, ['frontend/src/core/extra.ts', 'pb_hooks/core_extra.js'])
  assert.throws(() => checkCore(root, 'no-such-ref'))
  put('pb_hooks/core_version.js', 'module.exports = { version: "0.2.0" }')
  assert.throws(() => checkCore(root, 'v0.1.0'), /does not match/)
})
