/**
 * Progress sources and snapshots: what a continuation is waiting on, and what
 * the model is told when the wait returns.
 *
 * Sources are structural and defensive - the job registry is read through the
 * small surface this module needs, so a host without `ctx.jobs` (or with a
 * different implementation) degrades to wall-clock waiting instead of failing.
 *
 * @module dsh-bettercontinuation/watch
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { formatDuration } from './time.ts'

/** Completion criterion. `auto` accepts whichever source proves completion first. */
export type SuccessKind = 'auto' | 'job' | 'file' | 'match' | 'manual'

/** One declarative thing to watch. All fields are JSON-serializable (they persist). */
export interface WatchSpec {
  /** Explicit job ids; empty means every non-terminal job owned by the session. */
  readonly jobs: readonly string[]
  /** File whose growth is the progress metric. */
  readonly file?: string
  /** Byte size that counts as complete. */
  readonly targetBytes?: number
  /** Regular expression whose first match in the file tail counts as complete. */
  readonly match?: string
  /** Completion criterion. */
  readonly success: SuccessKind
}

/** The registry surface this plugin depends on. */
export interface JobViewLike {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: string
  readonly progress?: string
  readonly detail?: string
  readonly startedAt: number
  readonly finishedAt?: number
  readonly output?: { readonly total: number }
}

/** The output-read surface this plugin depends on. */
export interface JobOutputReadLike {
  readonly chunks: readonly { readonly at: number; readonly text: string; readonly channel?: string }[]
}

/** A job registry as exposed at `ctx.jobs`. */
export interface JobRegistryLike {
  list(caller?: string): JobViewLike[]
  readAt(id: string, from: number, caller?: string): JobOutputReadLike
}

/** One job as reported to the model. */
export interface JobSnapshot {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: string
  readonly progress?: string
  readonly detail?: string
  readonly outputBytes: number
  readonly elapsedMs: number
  readonly tail?: string
}

/** The watched file as reported to the model. */
export interface FileSnapshot {
  readonly path: string
  readonly bytes: number
  readonly targetBytes?: number
  readonly ratio?: number
  readonly matched?: boolean
  readonly tail?: string
  readonly error?: string
}

/** The progress metric, with the movement since the previous reading. */
export interface MetricSnapshot {
  readonly value: number
  readonly target?: number
  readonly ratio?: number
  readonly delta?: number
  readonly ratePerMinute?: number
  /** Extrapolated completion time from the observed rate, when both exist. */
  readonly etaAt?: number
}

/** Overall reading of one watch. */
export type Verdict = 'done' | 'failed' | 'running' | 'stalled' | 'unknown'

/** A point-in-time reading used to detect stalls and estimate rates. */
export interface Reading {
  readonly value: number
  readonly at: number
}

/** One complete observation of a watch. */
export interface Snapshot {
  readonly at: number
  readonly verdict: Verdict
  readonly reason: string
  readonly jobs: readonly JobSnapshot[]
  readonly file?: FileSnapshot
  readonly metric: MetricSnapshot
  readonly notes: readonly string[]
}

/** Tunables the collector needs. */
export interface WatchOptions {
  /** A metric that has not moved for this long marks the watch stalled. */
  readonly stallMs: number
  /** Bytes of output tail retained per job and per file. */
  readonly tailBytes: number
}

const LIVE = new Set(['running', 'stopping'])
const BAD = new Set(['failed', 'killed'])

/** Read the last printable line of a text blob. */
function lastLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '')
  return lines.length === 0 ? undefined : lines[lines.length - 1]!.trim()
}

/** Read the tail of a file, tolerating disappearance and decode damage. */
function readTail(path: string, bytes: number): string {
  try {
    const size = statSync(path).size
    const start = Math.max(0, size - bytes)
    const buffer = Buffer.alloc(Math.max(0, size - start))
    const fd = openSync(path, 'r')
    try {
      readSync(fd, buffer, 0, buffer.length, start)
    } finally {
      closeSync(fd)
    }
    return buffer.toString('utf8')
  } catch {
    return ''
  }
}

/** Compile a caller regex once, returning undefined for invalid patterns. */
export function compileMatch(pattern: string | undefined): RegExp | undefined {
  if (pattern === undefined || pattern.trim() === '') return undefined
  try {
    return new RegExp(pattern, 'm')
  } catch {
    return undefined
  }
}

/** Number of bytes a job has produced so far. */
function jobBytes(job: JobViewLike): number {
  return job.output?.total ?? 0
}

/**
 * Collect job snapshots for a watch.
 * @param registry - live job registry, when the host composes one.
 * @param sessionId - owning session used for the access fence.
 * @param ids - explicit ids; empty selects every job of the session.
 * @param options - tail budget.
 * @returns reported jobs, live jobs first, in registration order.
 */
export function collectJobs(
  registry: JobRegistryLike | undefined,
  sessionId: string,
  ids: readonly string[],
  options: WatchOptions,
): JobSnapshot[] {
  if (registry === undefined) return []
  let views: JobViewLike[]
  try {
    views = registry.list(sessionId)
  } catch {
    return []
  }
  const selected = ids.length === 0 ? views : views.filter(view => ids.includes(view.id))
  const ordered = [...selected].sort((left, right) => {
    const live = Number(LIVE.has(right.status)) - Number(LIVE.has(left.status))
    return live !== 0 ? live : left.startedAt - right.startedAt
  })
  return ordered.map((view) => {
    let tail: string | undefined
    if (LIVE.has(view.status) || view.status === 'completed') {
      try {
        const total = jobBytes(view)
        const read = registry.readAt(view.id, Math.max(0, total - options.tailBytes), sessionId)
        tail = lastLine(read.chunks.map(chunk => chunk.text).join(''))
      } catch {
        tail = undefined
      }
    }
    return {
      id: view.id,
      kind: view.kind,
      label: view.label,
      status: view.status,
      ...(view.progress === undefined ? {} : { progress: view.progress }),
      ...(view.detail === undefined ? {} : { detail: view.detail }),
      outputBytes: jobBytes(view),
      elapsedMs: (view.finishedAt ?? Date.now()) - view.startedAt,
      ...(tail === undefined ? {} : { tail }),
    }
  })
}

/**
 * Observe a file watch.
 * @param spec - watch declaration.
 * @param options - tail budget.
 * @returns the file snapshot, or undefined when no file is watched.
 */
export function collectFile(spec: WatchSpec, options: WatchOptions): FileSnapshot | undefined {
  if (spec.file === undefined) return undefined
  let bytes: number
  try {
    bytes = statSync(spec.file).size
  } catch (error: unknown) {
    return {
      path: spec.file,
      bytes: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  const tail = readTail(spec.file, options.tailBytes)
  const matcher = compileMatch(spec.match)
  const ratio = spec.targetBytes !== undefined && spec.targetBytes > 0
    ? Math.min(1, bytes / spec.targetBytes)
    : undefined
  return {
    path: spec.file,
    bytes,
    ...(spec.targetBytes === undefined ? {} : { targetBytes: spec.targetBytes }),
    ...(ratio === undefined ? {} : { ratio: Number(ratio.toFixed(4)) }),
    ...(matcher === null || matcher === undefined ? {} : { matched: matcher.test(tail) }),
    ...(tail === '' ? {} : { tail: lastLine(tail) }),
  }
}

/**
 * Decide what a watch currently proves.
 * @param snapshot - jobs and file already collected.
 * @param spec - watch declaration.
 * @param refs - the previous reading (rate) and the stall baseline.
 * @param options - stall threshold.
 * @param now - observation time.
 * @returns verdict plus a one-line reason.
 */
export function judge(
  snapshot: { jobs: readonly JobSnapshot[]; file?: FileSnapshot; metric: MetricSnapshot },
  spec: WatchSpec,
  refs: { previous?: Reading; stallBase?: Reading },
  options: WatchOptions,
  now: number,
): { verdict: Verdict; reason: string } {
  const jobs = snapshot.jobs
  const live = jobs.filter(job => LIVE.has(job.status))
  const bad = jobs.filter(job => BAD.has(job.status))
  const file = snapshot.file
  const success = spec.success
  const fileDone = file !== undefined && (
    (file.ratio !== undefined && file.ratio >= 1)
    || file.matched === true
  )

  if (success === 'file' || success === 'match') {
    if (file === undefined) return { verdict: 'unknown', reason: 'no file is watched' }
    if (file.error !== undefined && file.bytes === 0) return { verdict: 'running', reason: `file not readable yet (${file.error})` }
    if (fileDone) return { verdict: 'done', reason: success === 'match' ? 'match pattern found' : 'target size reached' }
    if (file.matched === false && success === 'match' && live.length === 0 && jobs.length > 0) {
      return { verdict: 'failed', reason: 'watched jobs ended without the match pattern' }
    }
    return stalledOrRunning(snapshot.metric, refs, options, now, 'file still growing')
  }

  if (bad.length > 0 && live.length === 0) {
    const first = bad[0]!
    return { verdict: 'failed', reason: `${first.id} ${first.status}${first.detail === undefined ? '' : ` (${first.detail})`}` }
  }
  if (success === 'job') {
    if (jobs.length === 0) return { verdict: 'unknown', reason: 'no job is watched' }
    if (live.length === 0) {
      return bad.length > 0
        ? { verdict: 'failed', reason: `${bad[0]!.id} ${bad[0]!.status}` }
        : { verdict: 'done', reason: 'watched jobs settled' }
    }
    return stalledOrRunning(snapshot.metric, refs, options, now, 'job still running')
  }
  if (success === 'manual') return { verdict: 'unknown', reason: 'manual completion' }

  // auto: whichever source proves completion first
  if (fileDone) return { verdict: 'done', reason: 'watched file reached its completion criterion' }
  if (jobs.length > 0 && live.length === 0) {
    return bad.length > 0
      ? { verdict: 'failed', reason: `${bad[0]!.id} ${bad[0]!.status}` }
      : { verdict: 'done', reason: 'no watched job is still running' }
  }
  if (jobs.length === 0 && file === undefined) return { verdict: 'unknown', reason: 'nothing is watched' }
  return stalledOrRunning(snapshot.metric, refs, options, now, 'still running')
}

/** Shared stall test for the running cases. */
function stalledOrRunning(
  metric: MetricSnapshot,
  refs: { previous?: Reading; stallBase?: Reading },
  options: WatchOptions,
  now: number,
  runningReason: string,
): { verdict: Verdict; reason: string } {
  const previous = refs.stallBase ?? refs.previous
  if (previous !== undefined && now - previous.at >= options.stallMs && metric.value <= previous.value) {
    return {
      verdict: 'stalled',
      reason: `no progress for ${formatDuration(now - previous.at)} (${metric.value} bytes)`,
    }
  }
  return { verdict: 'running', reason: runningReason }
}

/**
 * Build the metric for one watch.
 * @param jobs - collected jobs.
 * @param file - collected file, when watched.
 * @param previous - previous reading.
 * @param now - observation time.
 * @returns the metric with delta, rate, and rate-derived ETA.
 */
export function measure(
  jobs: readonly JobSnapshot[],
  file: FileSnapshot | undefined,
  previous: Reading | undefined,
  now: number,
): MetricSnapshot {
  const value = file !== undefined ? file.bytes : jobs.reduce((sum, job) => sum + job.outputBytes, 0)
  const target = file?.targetBytes
  const ratio = target !== undefined && target > 0 ? Number(Math.min(1, value / target).toFixed(4)) : undefined
  if (previous === undefined || now <= previous.at) {
    return { value, ...(target === undefined ? {} : { target }), ...(ratio === undefined ? {} : { ratio }) }
  }
  const delta = value - previous.value
  const elapsed = now - previous.at
  const ratePerMinute = elapsed > 0 ? Number(((delta / elapsed) * 60_000).toFixed(0)) : 0
  const remaining = target === undefined ? undefined : Math.max(0, target - value)
  const etaAt = remaining !== undefined && ratePerMinute > 0
    ? now + Math.round((remaining / ratePerMinute) * 60_000)
    : undefined
  return {
    value,
    ...(target === undefined ? {} : { target }),
    ...(ratio === undefined ? {} : { ratio }),
    delta,
    ratePerMinute,
    ...(etaAt === undefined ? {} : { etaAt }),
  }
}

/**
 * Observe every source of one watch and judge the result.
 * @param deps - live registry and session identity.
 * @param spec - watch declaration.
 * @param previous - previous reading.
 * @param options - tunables.
 * @param now - observation time.
 * @returns the snapshot handed to the model.
 */
export function observe(
  deps: { registry?: JobRegistryLike; sessionId: string },
  spec: WatchSpec,
  refs: { previous?: Reading; stallBase?: Reading },
  options: WatchOptions,
  now: number,
): Snapshot {
  const jobs = collectJobs(deps.registry, deps.sessionId, spec.jobs, options)
  const file = collectFile(spec, options)
  const metric = measure(jobs, file, refs.previous, now)
  const judged = judge({ jobs, file, metric }, spec, refs, options, now)
  const notes: string[] = []
  if (jobs.length === 0 && spec.jobs.length > 0) notes.push('the watched jobs are no longer registered')
  if (file?.error !== undefined) notes.push(`file is not readable: ${file.error}`)
  return {
    at: now,
    verdict: judged.verdict,
    reason: judged.reason,
    jobs,
    ...(file === undefined ? {} : { file }),
    metric,
    notes,
  }
}

/** Read a file fully, for the small state files of this plugin. */
export function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}
