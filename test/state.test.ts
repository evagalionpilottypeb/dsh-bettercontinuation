import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LIMITS, emptyState, loadState, median, parseState, saveState } from '../src/state.ts'

test('a corrupt state file degrades to empty state', () => {
  assert.deepEqual(parseState('{not json'), emptyState())
  assert.deepEqual(parseState(''), emptyState())
  assert.deepEqual(parseState(undefined), emptyState())
  assert.deepEqual(parseState('[]'), emptyState())
})

test('invalid entries are dropped instead of failing the load', () => {
  const state = parseState(JSON.stringify({
    version: 1,
    plans: [{ id: 'p1' }, { id: 'p2', sessionId: 's', note: 'n', createdAt: 1, watch: { jobs: [], success: 'auto' } }],
    guards: [{ id: 'g1' }, { id: 'g2', sessionId: 's', note: 'n', dueAt: 5, createdAt: 1, jobIds: ['bash-1'] }],
    samples: [{ at: 1, estimatedMs: 0, actualMs: 4 }, { at: 1, estimatedMs: 10, actualMs: 20 }],
  }))
  assert.equal(state.plans.length, 1)
  assert.equal(state.plans[0]?.id, 'p2')
  assert.equal(state.plans[0]?.maxChecks, 12)
  assert.equal(state.guards.length, 1)
  assert.equal(state.guards[0]?.jobIds[0], 'bash-1')
  assert.equal(state.samples.length, 1)
  assert.equal(state.samples[0]?.ratio, 2)
})

test('state round-trips through the file and keeps the median usable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-state-'))
  const file = join(dir, 'nested', 'state.json')
  const state = emptyState()
  state.samples.push({ at: 1, kind: 'download', estimatedMs: 10, actualMs: 20, ratio: 2 })
  const failure = saveState(file, state)
  assert.equal(failure, undefined)
  const loaded = loadState(file)
  assert.equal(loaded.samples.length, 1)
  assert.equal(loaded.samples[0]?.kind, 'download')
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([4, 1, 3, 2]), 2.5)
  assert.equal(median([]), undefined)
})

test('the file is capped at the documented limits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-cap-'))
  const file = join(dir, 'state.json')
  const state = emptyState()
  for (let index = 0; index < LIMITS.samples + 50; index += 1) {
    state.samples.push({ at: index, kind: 'generic', estimatedMs: 10, actualMs: 10, ratio: 1 })
  }
  saveState(file, state)
  assert.equal(loadState(file).samples.length, LIMITS.samples)
})
