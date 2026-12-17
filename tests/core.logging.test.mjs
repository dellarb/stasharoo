// CORE TEST. Exercise the structured log contract without a live server.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { log } = createRequire(import.meta.url)('../pb_hooks/core_log.js')

test('native logger receives severity, event, component and safe scalar attributes', () => {
  const calls = []
  const app = { logger: () => ({ info: (...args) => calls.push(args) }) }
  log(app, 'info', 'worker', 'job.finished', {
    count: 3, ok: true, status: 'done', token: 'secret', email: 'private',
    payload: { secret: true }, component: 'override',
  })
  assert.deepEqual(calls, [['job.finished', 'component', 'worker', 'event', 'job.finished',
    'count', 3, 'ok', true, 'status', 'done']])
  assert.throws(() => log(app, 'fatal', 'worker', 'job.finished'), /invalid log level/)
  assert.throws(() => log(app, 'info', 'worker', 'raw message!'), /invalid log component/)
})
