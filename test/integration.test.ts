/**
 * End-to-end proof of the mechanism the plugin exists for: a growing download
 * file, a real Python sleep gate, and a wait that returns the moment the file is
 * complete — well before the declared ETA.
 *
 * Skipped when no Python interpreter is installed, because the gate then falls
 * back to an in-process timer that cannot watch the file while it sleeps.
 */

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { cleanupGateScript, runGate } from '../src/gate.ts'
import { ContinuationEngine, type AgentLike } from '../src/runtime.ts'
import { emptyState } from '../src/state.ts'

function pythonAvailable(): boolean {
  for (const candidate of ['python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys'], { timeout: 5_000, windowsHide: true })
    if (probe.status === 0) return true
  }
  return false
}

const available = pythonAvailable()

test('a real gate returns a growing download as done before its ETA', { skip: available ? false : 'no Python interpreter on PATH' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bc-integration-'))
  const file = join(directory, 'payload.bin')
  const chunk = Buffer.alloc(32 * 1_024)
  const total = 256 * 1_024
  writeFileSync(file, Buffer.alloc(0))

  const writer = setInterval(() => {
    try {
      if (statSync(file).size < total) appendFileSync(file, chunk)
    } catch {
      // the assertion below reports a vanished file
    }
  }, 80)

  let clock = () => Date.now()
  const state = emptyState()
  const engine = new ContinuationEngine({
    ctx: { get: () => undefined },
    config: resolveConfig({ maxWaitMinutes: 1, stallMinutes: 1, sliceMinutes: 1 }),
    state,
    persist: () => undefined,
    now: () => clock(),
    gate: runGate,
  })
  const agent: AgentLike = {
    session: { id: 'session-integration' },
    status: 'running',
    followup: () => undefined,
    inject: () => undefined,
  }

  const startedAt = Date.now()
  try {
    const outcome = await engine.wait(agent, {
      note: 'integration download',
      minutes: 1,
      file,
      target_bytes: total,
      success: 'file',
      kind: 'download',
    })

    assert.equal(outcome.verdict, 'done')
    assert.ok(Date.now() - startedAt < 60_000, 'the wait must end with the file, not with the ETA')
    assert.equal(statSync(file).size, total)
    assert.match(outcome.advice, /same turn/)
    assert.equal(state.samples.length, 1)
  } finally {
    clearInterval(writer)
    engine.dispose()
    cleanupGateScript()
    clock = () => Date.now()
  }
})

test('a real gate treats a "Download complete" log line as the end', { skip: available ? false : 'no Python interpreter on PATH' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'bc-integration-log-'))
  const log = join(directory, 'yt-dlp.log')
  writeFileSync(log, 'starting\n')

  let ticks = 0
  const writer = setInterval(() => {
    ticks += 1
    try {
      appendFileSync(log, ticks >= 6 ? 'Download complete\n' : `[download] ${String(ticks * 10)}%\n`)
    } catch {
      // the assertion below reports a vanished file
    }
  }, 80)

  const engine = new ContinuationEngine({
    ctx: { get: () => undefined },
    config: resolveConfig({ maxWaitMinutes: 1, stallMinutes: 1, sliceMinutes: 1 }),
    state: emptyState(),
    persist: () => undefined,
    gate: runGate,
  })
  const agent: AgentLike = {
    session: { id: 'session-integration-match' },
    status: 'running',
    followup: () => undefined,
    inject: () => undefined,
  }

  const startedAt = Date.now()
  try {
    const outcome = await engine.wait(agent, {
      note: 'integration log',
      minutes: 1,
      file: log,
      match: 'Download complete',
      success: 'match',
      kind: 'download',
    })

    assert.equal(outcome.verdict, 'done')
    assert.ok(Date.now() - startedAt < 30_000, 'the wait must end with the log line, not with the ETA')
  } finally {
    clearInterval(writer)
    engine.dispose()
    cleanupGateScript()
  }
})
