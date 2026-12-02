import { strict as assert } from 'node:assert'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MINUTE } from '../src/time.ts'
import { harness } from './harness.ts'

const RUNNING_JOB = {
  id: 'bash-1',
  kind: 'bash',
  label: 'curl -O big.bin',
  status: 'running',
  tail: 'progress 10%',
}

test('a wait holds the turn until the declared ETA', async () => {
  const subject = harness({ config: { stallMinutes: 120 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'download big.bin',
    minutes: 5,
    job: 'bash-1',
  })

  assert.equal(outcome.verdict, 'eta-reached')
  assert.equal(subject.clock.now - startedAt, 5 * MINUTE)
  assert.equal(outcome.checks, 1)
  assert.equal(outcome.snapshot.jobs[0]?.status, 'running')
  assert.match(outcome.advice, /continuation_wait again/)
  subject.engine.dispose()
})

test('a wait keeps holding past the ETA when the observed rate says it will finish inside the budget', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-runtime-extend-'))
  const file = join(dir, 'growing.bin')
  writeFileSync(file, Buffer.alloc(0))
  const target = 1_000
  const bytesPerSecond = 50
  let startedAt = 0
  const subject = harness({
    config: { stallMinutes: 30, segmentMinutes: 30, maxWaitMinutes: 180 },
    onAdvance: (_ms, clock) => {
      const drawn = Math.min(target, Math.floor(((clock.now - startedAt) / 1_000) * bytesPerSecond))
      writeFileSync(file, Buffer.alloc(Math.max(0, drawn)))
    },
  })
  startedAt = subject.clock.now

  // ETA says 0.2 minutes (12s) but the file needs ~20s at the observed rate.
  const outcome = await subject.engine.wait(subject.agent, {
    note: 'rate-extended download',
    minutes: 0.2,
    file,
    target_bytes: target,
    success: 'file',
  })

  assert.equal(outcome.verdict, 'done')
  assert.ok(outcome.waitedMs > 12_000, `expected the hold to extend past the ETA, waited ${outcome.waitedMs}ms`)
  assert.ok(outcome.waitedMs < 60_000, `expected one call to cover the whole job, waited ${outcome.waitedMs}ms`)
  subject.engine.dispose()
})

test('a wait with neither an ETA nor a completion criterion holds only the short default', async () => {
  const subject = harness({ config: { stallMinutes: 120, defaultEtaMinutes: 10, maxWaitMinutes: 180 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })

  const outcome = await subject.engine.wait(subject.agent, { note: 'vague wait', job: 'bash-1' })

  assert.equal(outcome.verdict, 'running')
  assert.equal(outcome.waitedMs, 10 * MINUTE)
  subject.engine.dispose()
})

test('a watched file that never appears is reported after its grace, not after the budget', async () => {
  const subject = harness({ config: { missingFileMinutes: 2, maxWaitMinutes: 180, segmentMinutes: 1 } })
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'file that never shows up',
    minutes: 60,
    file: join(tmpdir(), 'bc-never-created.bin'),
    target_bytes: 1_000,
    success: 'file',
  })

  assert.equal(outcome.verdict, 'stalled')
  assert.match(outcome.reason, /never appeared/)
  assert.equal(subject.clock.now - startedAt >= 2 * MINUTE, true)
  assert.ok(outcome.waitedMs < 60 * MINUTE, `expected the grace to end the hold, waited ${outcome.waitedMs}ms`)
  subject.engine.dispose()
})

test('a stall is tolerated once, then reported', async () => {
  const subject = harness({ config: { stallMinutes: 1, stallGrace: 1, sliceMinutes: 1, maxWaitMinutes: 180 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'frozen build',
    minutes: 30,
    job: 'bash-1',
  })

  assert.equal(outcome.verdict, 'stalled')
  assert.ok(outcome.waitedMs >= 2 * 60_000, `expected the grace window to be spent, waited ${outcome.waitedMs}ms`)
  assert.ok(outcome.waitedMs < 30 * 60_000, `expected the stall to end the hold early, waited ${outcome.waitedMs}ms`)
  subject.engine.dispose()
})

test('the budget ends the hold even when the work is still running', async () => {
  const subject = harness({ config: { stallMinutes: 120, maxWaitMinutes: 180 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'long build',
    minutes: 5,
    max_minutes: 5,
    job: 'bash-1',
  })

  assert.equal(outcome.verdict, 'eta-reached')
  assert.equal(outcome.waitedMs, 5 * MINUTE)
  assert.equal(subject.state.plans[0]?.status, 'expired')
  subject.engine.dispose()
})

test('a wait returns as soon as the work is done', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-runtime-done-'))
  const file = join(dir, 'target.bin')
  writeFileSync(file, Buffer.alloc(1_000))
  const subject = harness()
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'download target.bin',
    minutes: 30,
    file,
    target_bytes: 1_000,
    success: 'file',
  })

  assert.equal(outcome.verdict, 'done')
  assert.equal(subject.clock.now - startedAt, 0)
  assert.match(outcome.advice, /same turn/) 
  subject.engine.dispose()
})

test('a wait stops early when the watched job settles', async () => {
  const subject = harness({
    config: { stallMinutes: 120 },
    onAdvance: (_ms, clock) => {
      const job = subject.jobs[0]
      if (job !== undefined && clock.now - job.startedAt >= 3 * MINUTE) {
        job.status = 'completed'
        job.finishedAt = clock.now
      }
    },
  })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'build the site',
    minutes: 30,
    job: 'bash-1',
  })

  assert.equal(outcome.verdict, 'done')
  assert.ok(subject.clock.now - startedAt < 30 * MINUTE)
  subject.engine.dispose()
})

test('a wait reports a stall instead of burning the whole ETA', async () => {
  const subject = harness({ config: { stallMinutes: 5, pollSeconds: 1 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'download that hangs',
    minutes: 60,
    job: 'bash-1',
  })

  assert.equal(outcome.verdict, 'stalled')
  assert.ok(subject.clock.now - startedAt < 60 * MINUTE)
  assert.match(outcome.advice, /inspect/)
  subject.engine.dispose()
})

test('quiet hours are reported without blocking', async () => {
  const at2am = new Date(2026, 0, 1, 2, 0, 0).getTime()
  const subject = harness({ start: at2am, config: { quietHours: '23:55-07:30' } })
  const startedAt = subject.clock.now

  const outcome = await subject.engine.wait(subject.agent, { note: 'overnight download', minutes: 30 })

  assert.equal(outcome.verdict, 'quiet-hours')
  assert.equal(subject.clock.now - startedAt, 0)
  assert.ok(outcome.resumeAt !== undefined)
  assert.equal(new Date(outcome.resumeAt).getHours(), 7)
  subject.engine.dispose()
})

test('the end-of-turn guard wakes an idle session and re-arms until the job settles', async () => {
  const subject = harness({ config: { guardMinutes: 10, guardBackoff: 1.4 } })
  subject.jobs.push({ ...RUNNING_JOB, startedAt: subject.clock.now })

  subject.engine.onTurnStopping(subject.agent)
  assert.equal(subject.state.guards.length, 1)
  const guard = subject.state.guards[0]
  assert.ok(guard !== undefined)
  assert.equal(guard.jobIds[0], 'bash-1')

  guard.dueAt = subject.clock.now
  await subject.engine.fireDue()
  assert.equal(subject.deliveries.length, 1)
  assert.match(subject.deliveries[0] ?? '', /scheduled check #1/)
  assert.match(subject.deliveries[0] ?? '', /Still running/)
  assert.equal(subject.state.guards.length, 1)

  const job = subject.jobs[0]
  assert.ok(job !== undefined)
  job.status = 'completed'
  job.finishedAt = subject.clock.now
  const rearmed = subject.state.guards[0]
  assert.ok(rearmed !== undefined)
  rearmed.dueAt = subject.clock.now
  await subject.engine.fireDue()

  assert.equal(subject.deliveries.length, 2)
  assert.match(subject.deliveries[1] ?? '', /finished/)
  assert.equal(subject.state.guards.length, 0)
  subject.engine.dispose()
})

test('the guard stays out of the way when nothing is running', () => {
  const subject = harness()
  subject.engine.onTurnStopping(subject.agent)
  assert.equal(subject.state.guards.length, 0)
  subject.engine.dispose()
})

test('the guard ignores subagent sessions and pending turns', () => {
  const child = harness({ origin: 'subagent' })
  child.jobs.push({ ...RUNNING_JOB, startedAt: child.clock.now })
  child.engine.onTurnStopping(child.agent)
  assert.equal(child.state.guards.length, 0)

  const busy = harness()
  busy.jobs.push({ ...RUNNING_JOB, startedAt: busy.clock.now })
  busy.agent.inbox.nextTurn.push({})
  busy.engine.onTurnStopping(busy.agent)
  assert.equal(busy.state.guards.length, 0)
  child.engine.dispose()
  busy.engine.dispose()
})

test('plans can be registered, listed and cancelled', () => {
  const subject = harness()
  const set = subject.engine.plan(subject.agent, { action: 'set', note: 'download A', minutes: 12, kind: 'download' })
  assert.equal(set.action, 'set')
  assert.equal(set.plans.length, 1)
  assert.match(set.message, /plan plan-/)

  const list = subject.engine.plan(subject.agent, { action: 'list' })
  assert.equal(list.plans.length, 1)
  assert.equal(list.plans[0]?.status, 'active')

  const cancelled = subject.engine.plan(subject.agent, { action: 'cancel', id: 'all' })
  assert.equal(cancelled.cancelled, 1)
  assert.equal(subject.state.plans[0]?.status, 'expired')
  subject.engine.dispose()
})

test('a finished plan feeds the ETA calibration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-calibration-'))
  const file = join(dir, 'target.bin')
  writeFileSync(file, Buffer.alloc(100))
  const subject = harness()

  const outcome = await subject.engine.wait(subject.agent, {
    note: 'download for calibration',
    minutes: 10,
    file,
    target_bytes: 100,
    success: 'file',
    kind: 'download',
  })
  assert.equal(outcome.verdict, 'done')
  // finished immediately against a 10 minute estimate: ratio clamps to 0.1
  assert.equal(subject.state.samples.length, 1)
  assert.equal(subject.state.samples[0]?.ratio, 0.1)
  const stats = subject.engine.plan(subject.agent, { action: 'stats' })
  assert.equal(stats.stats.samples, 1)
  assert.match(stats.stats.advice, /finished early|multiply/)
  subject.engine.dispose()
})
