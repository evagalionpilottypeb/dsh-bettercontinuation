/**
 * Durable state: active continuation plans, the end-of-turn guard chain, and
 * the ETA-calibration samples.
 *
 * The file lives under the harness home (`$DSH_HOME` or `~/.dsh`), is written
 * atomically, and is read tolerantly: a corrupt or half-valid file never stops
 * the plugin from loading.
 *
 * @module dsh-bettercontinuation/state
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Reading, Verdict, WatchSpec } from './watch.ts'

/** Declared completion criteria shared with `watch.ts`. */
export type { WatchSpec }

/** One registered continuation plan. */
export interface PlanRecord {
  readonly id: string
  readonly sessionId: string
  /** What the caller is waiting on, in its own words. */
  note: string
  /** Coarse family used for ETA calibration (`download`, `build`, `subagent`, `generic`). */
  kind: string
  readonly createdAt: number
  /** Estimated completion time the caller declared. */
  readonly etaAt?: number
  /** Hard stop: the plan never waits past this instant. */
  readonly deadlineAt?: number
  checks: number
  maxChecks: number
  watch: WatchSpec
  lastReading?: Reading
  lastVerdict?: Verdict
  status: 'active' | 'done' | 'failed' | 'expired'
}

/** One armed end-of-turn wake-up. */
export interface GuardRecord {
  readonly id: string
  readonly sessionId: string
  note: string
  dueAt: number
  checks: number
  maxChecks: number
  readonly jobIds: readonly string[]
  readonly createdAt: number
  lastVerdict?: Verdict
}

/** One observed estimate-versus-actual pair. */
export interface CalibrationSample {
  readonly at: number
  readonly kind: string
  readonly estimatedMs: number
  readonly actualMs: number
  /** `actual / estimated`, clamped to a usable range. */
  readonly ratio: number
}

/** The whole persisted document. */
export interface State {
  version: 1
  plans: PlanRecord[]
  guards: GuardRecord[]
  samples: CalibrationSample[]
}

/** Bounds that keep the file small no matter how long the harness runs. */
export const LIMITS = {
  plans: 32,
  guards: 16,
  samples: 200,
  noteChars: 2_000,
} as const

/** A fresh empty document. */
export function emptyState(): State {
  return { version: 1, plans: [], guards: [], samples: [] }
}

/**
 * Resolve the default state file.
 * @returns `<DSH_HOME>/data/dsh-bettercontinuation/state.json`.
 */
export function defaultStateFile(): string {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'data', 'dsh-bettercontinuation', 'state.json')
}

/** Clamp caller text that will be persisted and echoed back to the model. */
export function clampNote(note: string): string {
  const trimmed = note.trim()
  return trimmed.length <= LIMITS.noteChars ? trimmed : `${trimmed.slice(0, LIMITS.noteChars - 1)}…`
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function parseWatch(value: unknown): WatchSpec | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const success = asString(record.success)
  const jobs = Array.isArray(record.jobs) ? record.jobs.filter((job): job is string => typeof job === 'string') : []
  const file = asString(record.file)
  const targetBytes = asNumber(record.targetBytes)
  const match = asString(record.match)
  return {
    jobs,
    ...(file === undefined ? {} : { file }),
    ...(targetBytes === undefined ? {} : { targetBytes }),
    ...(match === undefined ? {} : { match }),
    success: success === 'job' || success === 'file' || success === 'match' || success === 'manual' ? success : 'auto',
  }
}

function parsePlan(value: unknown): PlanRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const id = asString(record.id)
  const sessionId = asString(record.sessionId)
  const note = asString(record.note)
  const createdAt = asNumber(record.createdAt)
  const watch = parseWatch(record.watch)
  if (id === undefined || sessionId === undefined || note === undefined || createdAt === undefined || watch === undefined) {
    return undefined
  }
  const status = asString(record.status)
  const lastReading = typeof record.lastReading === 'object' && record.lastReading !== null
    ? record.lastReading as Record<string, unknown>
    : undefined
  const value2 = lastReading === undefined ? undefined : asNumber(lastReading.value)
  const at = lastReading === undefined ? undefined : asNumber(lastReading.at)
  return {
    id,
    sessionId,
    note,
    kind: asString(record.kind) ?? 'generic',
    createdAt,
    ...(asNumber(record.etaAt) === undefined ? {} : { etaAt: asNumber(record.etaAt)! }),
    ...(asNumber(record.deadlineAt) === undefined ? {} : { deadlineAt: asNumber(record.deadlineAt)! }),
    checks: asNumber(record.checks) ?? 0,
    maxChecks: asNumber(record.maxChecks) ?? 12,
    watch,
    ...(value2 === undefined || at === undefined ? {} : { lastReading: { value: value2, at } }),
    ...(asString(record.lastVerdict) === undefined ? {} : { lastVerdict: asString(record.lastVerdict) as Verdict }),
    status: status === 'done' || status === 'failed' || status === 'expired' ? status : 'active',
  }
}

function parseGuard(value: unknown): GuardRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const id = asString(record.id)
  const sessionId = asString(record.sessionId)
  const note = asString(record.note)
  const dueAt = asNumber(record.dueAt)
  const createdAt = asNumber(record.createdAt)
  if (id === undefined || sessionId === undefined || note === undefined || dueAt === undefined || createdAt === undefined) {
    return undefined
  }
  return {
    id,
    sessionId,
    note,
    dueAt,
    checks: asNumber(record.checks) ?? 0,
    maxChecks: asNumber(record.maxChecks) ?? 6,
    jobIds: Array.isArray(record.jobIds) ? record.jobIds.filter((job): job is string => typeof job === 'string') : [],
    createdAt,
    ...(asString(record.lastVerdict) === undefined ? {} : { lastVerdict: asString(record.lastVerdict) as Verdict }),
  }
}

function parseSample(value: unknown): CalibrationSample | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const at = asNumber(record.at)
  const estimatedMs = asNumber(record.estimatedMs)
  const actualMs = asNumber(record.actualMs)
  if (at === undefined || estimatedMs === undefined || actualMs === undefined || estimatedMs <= 0) return undefined
  return {
    at,
    kind: asString(record.kind) ?? 'generic',
    estimatedMs,
    actualMs,
    ratio: Number((actualMs / estimatedMs).toFixed(3)),
  }
}

/**
 * Parse a persisted document.
 * @param text - raw file contents, or undefined when the file is absent.
 * @returns the parsed state, always usable.
 */
export function parseState(text: string | undefined): State {
  if (text === undefined || text.trim() === '') return emptyState()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return emptyState()
  }
  if (typeof raw !== 'object' || raw === null) return emptyState()
  const record = raw as Record<string, unknown>
  const plans = Array.isArray(record.plans) ? record.plans.map(parsePlan).filter((plan): plan is PlanRecord => plan !== undefined) : []
  const guards = Array.isArray(record.guards) ? record.guards.map(parseGuard).filter((guard): guard is GuardRecord => guard !== undefined) : []
  const samples = Array.isArray(record.samples) ? record.samples.map(parseSample).filter((sample): sample is CalibrationSample => sample !== undefined) : []
  return {
    version: 1,
    plans: plans.slice(-LIMITS.plans),
    guards: guards.slice(-LIMITS.guards),
    samples: samples.slice(-LIMITS.samples),
  }
}

/**
 * Read the state file.
 * @param file - absolute path.
 * @returns parsed state; an unreadable file yields empty state.
 */
export function loadState(file: string): State {
  try {
    return parseState(readFileSync(file, 'utf8'))
  } catch {
    return emptyState()
  }
}

/**
 * Persist the state atomically.
 * @param file - absolute path.
 * @param state - document to write.
 * @returns a diagnostic message when the write failed, otherwise undefined.
 */
export function saveState(file: string, state: State): string | undefined {
  const trimmed: State = {
    version: 1,
    plans: state.plans.slice(-LIMITS.plans),
    guards: state.guards.slice(-LIMITS.guards),
    samples: state.samples.slice(-LIMITS.samples),
  }
  const temporary = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify(trimmed, null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
    return undefined
  } catch (error: unknown) {
    try {
      unlinkSync(temporary)
    } catch {
      // the temporary file may never have been created
    }
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * Median of a numeric list.
 * @param values - numbers; the list is not mutated.
 * @returns the median, or undefined for an empty list.
 */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!
}
