#!/usr/bin/env node
// CORE FILE. Read-only downstream ownership check. No fetch, reset or merge.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const exact = new Set([
  'AGENTS.md', 'LICENSE', 'docs/pocketbase-base.md', 'docs/production.md',
  'frontend/src/main.tsx', 'frontend/src/vite-env.d.ts', 'frontend/vite.config.ts',
  'pocketbase.version', 'tests/harness.mjs', 'tests/frontend.auth.test.mjs',
  'tests/image.e2e.test.mjs', 'tests/portable.e2e.test.mjs',
  'scripts/dev.sh', 'scripts/package.sh', 'scripts/fetch-pocketbase.sh',
  'scripts/check-core.mjs',
])
export function isCore(path) {
  return exact.has(path) ||
    /^(frontend\/src\/core\/|docker\/|dev-app\.example\/|tests\/fixtures\/)/.test(path) ||
    /^pb_hooks\/core_/.test(path) ||
    /^pb_migrations\/170\d{7}_/.test(path) ||
    /^tests\/core\..*\.test\.mjs$/.test(path)
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const paths = (s) => s.split('\0').filter(Boolean)
function versionOf(source) {
  const version = source.match(/version:\s*"([0-9]+\.[0-9]+\.[0-9]+)"/)?.[1]
  if (!version) throw new Error('Cannot read pb_hooks/core_version.js')
  return version
}
export function checkCore(cwd, ref) {
  const root = git(cwd, 'rev-parse', '--show-toplevel').trim()
  const version = versionOf(readFileSync(join(root, 'pb_hooks/core_version.js'), 'utf8'))
  const baseline = ref || 'refs/tags/v' + version
  // Resolve only to a commit, before using it in any other command.
  const sha = git(root, 'rev-parse', '--verify', '--end-of-options', baseline + '^{commit}').trim()
  if (versionOf(git(root, 'show', sha + ':pb_hooks/core_version.js')) !== version) {
    throw new Error('Reference does not match the adopted PBB version ' + version)
  }
  const expected = new Set(paths(git(root, 'ls-tree', '-r', '--name-only', '-z', sha)).filter(isCore))
  const tracked = new Set(paths(git(root, 'ls-files', '-z', '--cached')).filter(isCore))
  const untracked = paths(git(root, 'ls-files', '-z', '--others', '--exclude-standard')).filter(isCore)
  const changed = new Set([
    ...paths(git(root, 'diff', '--name-only', '--no-renames', '-z', sha, '--')),
    ...paths(git(root, 'diff', '--cached', '--name-only', '--no-renames', '-z', sha, '--')),
  ].filter((p) => expected.has(p) && tracked.has(p)))
  return {
    version, sha,
    changed: [...changed].sort(),
    missing: [...expected].filter((p) => !tracked.has(p)).sort(),
    extra: [...new Set([...tracked].filter((p) => !expected.has(p)).concat(untracked))].sort(),
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 3) throw new Error('Usage: node scripts/check-core.mjs [base-ref]')
    const result = checkCore(process.cwd(), process.argv[2])
    console.log('PBB ' + result.version + ' @ ' + result.sha.slice(0, 12))
    let drift = false
    for (const kind of ['changed', 'missing', 'extra']) {
      for (const path of result[kind]) {
        drift = true
        console.error(kind + ': ' + JSON.stringify(path))
      }
    }
    if (drift) {
      console.error('Core drift detected. Review and move app changes to app-owned paths; do not blindly reset.')
      process.exitCode = 1
    } else console.log('Core ownership check passed.')
  } catch (err) {
    console.error('Cannot verify PBB core: ' + err.message)
    console.error('Fetch the trusted upstream release, or supply its explicit commit/ref.')
    process.exitCode = 2
  }
}
