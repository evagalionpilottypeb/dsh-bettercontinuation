/**
 * ETA parsing, clock formatting, quiet-window math, and backoff helpers.
 *
 * Everything here is pure: the runtime passes `now` in and gets numbers out,
 * so the whole planner can be tested without a clock or a host.
 *
 * @module dsh-bettercontinuation/time
 */

/** One minute in milliseconds. */
export const MINUTE = 60_000

/** A local-time window of day minutes in which no wake-up may fire. */
export interface QuietWindow {
  /** First minute of day inside the window (inclusive). */
  readonly start: number
  /** First minute of day outside the window (exclusive). */
  readonly end: number
}

const CLOCK = /^\d{1,2}:\d{2}(?::\d{2})?$/
const DURATION_PART = /(\d+(?:\.\d+)?)\s*([hms])/g

/**
 * Parse a compact duration such as `90s`, `15m`, `2h`, `1h30m`, or a bare
 * number of minutes.
 * @param text - caller text; surrounding whitespace is ignored.
 * @returns milliseconds, or undefined when the text is not a duration.
 */
export function parseDuration(text: string): number | undefined {
  const trimmed = text.trim().toLowerCase()
  if (trimmed === '') return undefined
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed) * MINUTE
  let total = 0
  let matched = 0
  DURATION_PART.lastIndex = 0
  for (let match = DURATION_PART.exec(trimmed); match !== null; match = DURATION_PART.exec(trimmed)) {
    const value = Number(match[1])
    const unit = match[2]
    if (!Number.isFinite(value)) return undefined
    total += unit === 'h' ? value * 60 * MINUTE : unit === 'm' ? value * MINUTE : value * 1_000
    matched += match[0].length
  }
  const compact = trimmed.replace(/[\s,]/g, '')
  if (matchLettersOnly(compact) !== true) return undefined
  if (matched === 0) return undefined
  return total
}

/** Whether a duration string consists only of duration tokens (rejects `15x`). */
function matchLettersOnly(compact: string): boolean {
  return /^(?:\d+(?:\.\d+)?[hms])+$/.test(compact)
}

/**
 * Resolve the optional ETA inputs of one call into an absolute timestamp.
 *
 * `until` accepts a local clock time (`22:40`, `22:40:30`), an offset
 * (`+90m`), an ISO timestamp, or a local date-time (`2026-12-02 22:40`).
 * A clock time at or before `now` means the next occurrence, tomorrow.
 * @param input - the caller-provided fields.
 * @param now - the current wall-clock timestamp.
 * @returns an absolute timestamp, or undefined when neither field is usable.
 */
export function parseEta(input: { minutes?: number; until?: string }, now: number): number | undefined {
  if (input.minutes !== undefined) {
    const minutes = input.minutes
    if (!Number.isFinite(minutes) || minutes < 0) return undefined
    return now + Math.round(minutes * MINUTE)
  }
  const until = input.until?.trim()
  if (until === undefined || until === '') return undefined
  if (until.startsWith('+')) {
    const delta = parseDuration(until.slice(1))
    return delta === undefined ? undefined : now + delta
  }
  if (CLOCK.test(until)) {
    const [hours, minutes, seconds] = until.split(':').map(part => Number(part))
    if (hours > 23 || minutes > 59 || (seconds ?? 0) > 59) return undefined
    const at = new Date(now)
    at.setHours(hours, minutes, seconds ?? 0, 0)
    const candidate = at.getTime()
    if (candidate > now + 1_000) return candidate
    // A clock time that just passed is an overdue deadline for the work at hand,
    // not tomorrow's deadline; only a distant one means the next occurrence.
    return now - candidate <= 6 * 60 * MINUTE ? now : candidate + 24 * 60 * MINUTE
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(until) ? until.replace(' ', 'T') : until
  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? undefined : parsed
}

/** Local minute of day, 0 through 1439. */
export function minuteOfDay(timestamp: number): number {
  const date = new Date(timestamp)
  return date.getHours() * 60 + date.getMinutes()
}

/**
 * Parse a quiet-hours spec.
 * @param spec - `HH:MM-HH:MM`, empty, or undefined.
 * @returns the window, or undefined when quiet hours are off or malformed.
 */
export function parseQuietHours(spec: string | undefined): QuietWindow | undefined {
  if (spec === undefined) return undefined
  const trimmed = spec.trim()
  if (trimmed === '') return undefined
  const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(trimmed)
  if (match === null) return undefined
  const start = Number(match[1]) * 60 + Number(match[2])
  const end = Number(match[3]) * 60 + Number(match[4])
  if (start >= 1440 || end >= 1440 || start === end) return undefined
  return { start, end }
}

/** Whether a wall-clock timestamp falls inside a quiet window. */
export function isQuiet(timestamp: number, window: QuietWindow | undefined): boolean {
  if (window === undefined) return false
  const minute = minuteOfDay(timestamp)
  return window.start < window.end
    ? minute >= window.start && minute < window.end
    : minute >= window.start || minute < window.end
}

/**
 * Defer a timestamp out of a quiet window.
 * @param timestamp - candidate wake-up time.
 * @param window - quiet window, when configured.
 * @returns the same timestamp outside the window, or its next window end.
 */
export function nextAllowedAt(timestamp: number, window: QuietWindow | undefined): number {
  if (window === undefined || !isQuiet(timestamp, window)) return timestamp
  const date = new Date(timestamp)
  date.setHours(Math.floor(window.end / 60), window.end % 60, 0, 0)
  const end = date.getTime()
  return end > timestamp ? end : end + 24 * 60 * MINUTE
}

/** Human duration such as `12m 3s`, `1h 04m`, or `820ms`. */
export function formatDuration(milliseconds: number): string {
  const ms = Math.max(0, Math.round(milliseconds))
  if (ms < 1_000) return `${ms}ms`
  const seconds = Math.floor(ms / 1_000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours > 0) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
  if (minutes > 0) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${seconds}s`
}

/** Local `YYYY-MM-DD HH:mm:ss`. */
export function formatLocal(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Local `HH:mm`. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * Grow a retry interval without exceeding a cap.
 * @param previous - the interval that just expired.
 * @param factor - growth factor, 1 for a fixed cadence.
 * @param cap - ceiling in milliseconds.
 */
export function growDelay(previous: number, factor: number, cap: number): number {
  const grown = Math.max(previous, 1_000) * Math.max(1, factor)
  return Math.min(cap, Math.round(grown))
}
