import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  MINUTE, formatDuration, growDelay, isQuiet, nextAllowedAt, parseDuration, parseEta, parseQuietHours,
} from '../src/time.ts'

const NOON = new Date(2026, 0, 1, 12, 0, 0).getTime()

test('parseDuration understands the documented shorthands', () => {
  assert.equal(parseDuration('90s'), 90_000)
  assert.equal(parseDuration('15m'), 15 * MINUTE)
  assert.equal(parseDuration('2h'), 120 * MINUTE)
  assert.equal(parseDuration('1h30m'), 90 * MINUTE)
  assert.equal(parseDuration('1.5h'), 90 * MINUTE)
  assert.equal(parseDuration('15'), 15 * MINUTE)
  assert.equal(parseDuration('0m'), 0)
})

test('parseDuration rejects text that is not a duration', () => {
  assert.equal(parseDuration(''), undefined)
  assert.equal(parseDuration('soon'), undefined)
  assert.equal(parseDuration('15x'), undefined)
  assert.equal(parseDuration('m15'), undefined)
})

test('parseEta resolves minutes, offsets, clock times and timestamps', () => {
  assert.equal(parseEta({ minutes: 10 }, NOON), NOON + 10 * MINUTE)
  assert.equal(parseEta({ minutes: 0 }, NOON), NOON)
  assert.equal(parseEta({ until: '+90m' }, NOON), NOON + 90 * MINUTE)
  assert.equal(parseEta({ until: '12:30' }, NOON), NOON + 30 * MINUTE)
  // a clock time that just passed is an overdue deadline, not tomorrow's
  assert.equal(parseEta({ until: '11:00' }, NOON), NOON)
  // a distant clock time means the next occurrence
  assert.equal(parseEta({ until: '02:00' }, NOON), NOON + 14 * 60 * MINUTE)
  const iso = new Date(2026, 0, 1, 18, 0, 0).toISOString()
  assert.equal(parseEta({ until: iso }, NOON), new Date(iso).getTime())
  assert.equal(parseEta({}, NOON), undefined)
  assert.equal(parseEta({ minutes: Number.NaN }, NOON), undefined)
})

test('quiet windows wrap midnight and defer to their end', () => {
  const window = parseQuietHours('23:55-07:30')
  assert.ok(window !== undefined)
  const at2am = new Date(2026, 0, 1, 2, 0, 0).getTime()
  const atNoon = NOON
  assert.equal(isQuiet(at2am, window), true)
  assert.equal(isQuiet(atNoon, window), false)
  const resume = nextAllowedAt(at2am, window)
  assert.equal(new Date(resume).getHours(), 7)
  assert.equal(new Date(resume).getMinutes(), 30)
  assert.equal(nextAllowedAt(atNoon, window), atNoon)
  assert.equal(parseQuietHours(''), undefined)
  assert.equal(parseQuietHours('25:00-07:00'), undefined)
  assert.equal(parseQuietHours('07:00-07:00'), undefined)
})

test('formatDuration stays compact and ordered', () => {
  assert.equal(formatDuration(820), '820ms')
  assert.equal(formatDuration(12_000), '12s')
  assert.equal(formatDuration(63_000), '1m 03s')
  assert.equal(formatDuration(3_840_000), '1h 04m')
})

test('growDelay backs off without exceeding the cap', () => {
  assert.equal(growDelay(10 * MINUTE, 1.4, 60 * MINUTE), 14 * MINUTE)
  assert.equal(growDelay(50 * MINUTE, 1.4, 60 * MINUTE), 60 * MINUTE)
  assert.equal(growDelay(10 * MINUTE, 1, 60 * MINUTE), 10 * MINUTE)
})
