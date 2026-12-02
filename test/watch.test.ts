import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { judge, measure, observe, type JobRegistryLike, type JobSnapshot, type WatchSpec } from '../src/watch.ts'

const OPTIONS = { stallMs: 5 * 60_000, tailBytes: 2_048 }
const NOW = new Date(2026, 0, 1, 12, 0, 0).getTime()

function job(overrides: Partial<JobSnapshot> & { id: string; status: string; outputBytes: number }): JobSnapshot {
  return {
    kind: 'bash',
    label: 'curl -O big.bin',
    elapsedMs: 60_000,
    ...overrides,
  }
}

const AUTO: WatchSpec = { jobs: [], success: 'auto' }

test('a watched job that settled completes an auto watch', () => {
  const jobs = [job({ id: 'bash-1', status: 'completed', outputBytes: 1_024 })]
  const metric = measure(jobs, undefined, undefined, NOW)
  const verdict = judge({ jobs, metric }, AUTO, {}, OPTIONS, NOW)
  assert.equal(verdict.verdict, 'done')
})

test('a killed job fails the watch before any file criterion applies', () => {
  const jobs = [job({ id: 'bash-1', status: 'killed', outputBytes: 12, detail: 'cancelled by user' })]
  const metric = measure(jobs, undefined, undefined, NOW)
  const verdict = judge({ jobs, metric }, AUTO, {}, OPTIONS, NOW)
  assert.equal(verdict.verdict, 'failed')
  assert.match(verdict.reason, /killed/)
})

test('a live job keeps the watch running and reports its tail', () => {
  const registry: JobRegistryLike = {
    list: () => [{
      id: 'bash-1', kind: 'bash', label: 'curl -O big.bin', status: 'running',
      startedAt: NOW - 60_000, output: { total: 2_048 },
    }],
    readAt: () => ({ chunks: [{ at: 0, text: 'progress 12%\nprogress 13%' }] }),
  }
  const snapshot = observe({ registry, sessionId: 's' }, { jobs: ['bash-1'], success: 'auto' }, {}, OPTIONS, NOW)
  assert.equal(snapshot.verdict, 'running')
  assert.equal(snapshot.jobs.length, 1)
  assert.equal(snapshot.jobs[0]?.tail, 'progress 13%')
})

test('a file target completes a file watch and computes its ratio', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-watch-'))
  const file = join(dir, 'target.bin')
  writeFileSync(file, Buffer.alloc(500))
  const spec: WatchSpec = { jobs: [], file, targetBytes: 500, success: 'file' }
  const snapshot = observe({ sessionId: 's' }, spec, {}, OPTIONS, NOW)
  assert.equal(snapshot.verdict, 'done')
  assert.equal(snapshot.file?.ratio, 1)
})

test('a missing file is running rather than failed', () => {
  const spec: WatchSpec = { jobs: [], file: join(tmpdir(), 'definitely-missing-bc.bin'), targetBytes: 10, success: 'file' }
  const snapshot = observe({ sessionId: 's' }, spec, {}, OPTIONS, NOW)
  assert.equal(snapshot.verdict, 'running')
  assert.equal(snapshot.file?.bytes, 0)
})

test('a match pattern in the file tail completes a match watch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-match-'))
  const file = join(dir, 'download.log')
  writeFileSync(file, 'connecting\nDownload complete\n')
  const spec: WatchSpec = { jobs: [], file, match: 'Download complete', success: 'match' }
  const snapshot = observe({ sessionId: 's' }, spec, {}, OPTIONS, NOW)
  assert.equal(snapshot.verdict, 'done')
  assert.equal(snapshot.file?.matched, true)
})

test('an unmoving metric turns into a stall after the threshold', () => {
  const jobs = [job({ id: 'bash-1', status: 'running', outputBytes: 4_096 })]
  const stallBase = { value: 4_096, at: NOW - 6 * 60_000 }
  const metric = measure(jobs, undefined, stallBase, NOW)
  const verdict = judge({ jobs, metric }, { jobs: ['bash-1'], success: 'auto' }, { stallBase }, OPTIONS, NOW)
  assert.equal(verdict.verdict, 'stalled')
  assert.match(verdict.reason, /no progress/)
})

test('measure extrapolates a completion time from the observed rate', () => {
  const jobs = [job({ id: 'bash-1', status: 'running', outputBytes: 2_000 })]
  const previous = { value: 1_000, at: NOW - 60_000 }
  const metric = measure(jobs, undefined, previous, NOW)
  assert.equal(metric.delta, 1_000)
  assert.equal(metric.ratePerMinute, 1_000)
  // no target: no extrapolated ETA
  assert.equal(metric.etaAt, undefined)
})

test('nothing being watched is unknown, not done', () => {
  const snapshot = observe({ sessionId: 's' }, AUTO, {}, OPTIONS, NOW)
  assert.equal(snapshot.verdict, 'unknown')
})
