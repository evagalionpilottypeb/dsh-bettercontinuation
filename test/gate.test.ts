import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanupGateScript, runGate } from '../src/gate.ts'

/** Whether a Python interpreter the gate would pick is installed. */
function pythonAvailable(): boolean {
  for (const candidate of ['python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys'], { timeout: 5_000, windowsHide: true })
    if (probe.status === 0) return true
  }
  return false
}

const available = pythonAvailable()
const why = 'no Python interpreter on PATH; the gate falls back to an in-process timer'

test('the gate blocks in a python script until the deadline', { skip: available ? false : why }, async () => {
  const startedAt = Date.now()
  const result = await runGate({ deadline: startedAt + 900, mode: 'time', stallMs: 0 })
  const elapsed = Date.now() - startedAt

  assert.equal(result.via, 'python')
  assert.equal(result.reason, 'timeout')
  assert.ok(elapsed >= 750, `expected to block ~900ms, blocked ${elapsed}ms`)
  assert.ok(elapsed < 10_000, `expected a prompt return, took ${elapsed}ms`)
  cleanupGateScript()
})

test('the gate returns early when the watched file reaches its size', { skip: available ? false : why }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bc-gate-size-'))
  const file = join(directory, 'download.bin')
  writeFileSync(file, Buffer.alloc(0))
  const startedAt = Date.now()
  const timer = setTimeout(() => appendFileSync(file, Buffer.alloc(1_024)), 400)

  const result = await runGate({ deadline: startedAt + 30_000, mode: 'file', file, targetBytes: 1_024, stallMs: 0 })
  clearTimeout(timer)

  assert.equal(result.reason, 'size')
  assert.ok(result.durationMs < 15_000, `expected an early exit, took ${result.durationMs}ms`)
  cleanupGateScript()
})

test('the gate returns on a stall when the file stops growing', { skip: available ? false : why }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bc-gate-stall-'))
  const file = join(directory, 'stuck.bin')
  writeFileSync(file, Buffer.alloc(16))
  const startedAt = Date.now()

  const result = await runGate({ deadline: startedAt + 30_000, mode: 'file', file, targetBytes: 1_024, stallMs: 700 })

  assert.equal(result.reason, 'stall')
  assert.ok(result.durationMs < 15_000, `expected a stall exit, took ${result.durationMs}ms`)
  cleanupGateScript()
})

test('aborting the wait kills the script', { skip: available ? false : why }, async () => {
  const controller = new AbortController()
  const startedAt = Date.now()
  setTimeout(() => controller.abort(), 300)

  const result = await runGate({ deadline: startedAt + 30_000, mode: 'time', stallMs: 0 }, controller.signal)

  assert.equal(result.reason, 'cancelled')
  assert.ok(Date.now() - startedAt < 15_000)
  cleanupGateScript()
})

test('a three-hour deadline is accepted and stays cancellable', { skip: available ? false : why }, async () => {
  const controller = new AbortController()
  const startedAt = Date.now()
  // The default hold; the script must sit quietly in it, and the host must still
  // be able to end it at once when the turn is cancelled.
  setTimeout(() => controller.abort(), 400)

  const result = await runGate({ deadline: startedAt + 3 * 60 * 60_000, mode: 'time', stallMs: 0 }, controller.signal)

  assert.equal(result.reason, 'cancelled')
  assert.ok(Date.now() - startedAt < 15_000, 'a long deadline must not delay cancellation')
  cleanupGateScript()
})
