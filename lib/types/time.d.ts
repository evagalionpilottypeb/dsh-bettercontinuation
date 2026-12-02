/**
 * ETA parsing, clock formatting, quiet-window math, and backoff helpers.
 *
 * Everything here is pure: the runtime passes `now` in and gets numbers out,
 * so the whole planner can be tested without a clock or a host.
 *
 * @module dsh-bettercontinuation/time
 */
/** One minute in milliseconds. */
export declare const MINUTE = 60000;
/** A local-time window of day minutes in which no wake-up may fire. */
export interface QuietWindow {
    /** First minute of day inside the window (inclusive). */
    readonly start: number;
    /** First minute of day outside the window (exclusive). */
    readonly end: number;
}
/**
 * Parse a compact duration such as `90s`, `15m`, `2h`, `1h30m`, or a bare
 * number of minutes.
 * @param text - caller text; surrounding whitespace is ignored.
 * @returns milliseconds, or undefined when the text is not a duration.
 */
export declare function parseDuration(text: string): number | undefined;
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
export declare function parseEta(input: {
    minutes?: number;
    until?: string;
}, now: number): number | undefined;
/** Local minute of day, 0 through 1439. */
export declare function minuteOfDay(timestamp: number): number;
/**
 * Parse a quiet-hours spec.
 * @param spec - `HH:MM-HH:MM`, empty, or undefined.
 * @returns the window, or undefined when quiet hours are off or malformed.
 */
export declare function parseQuietHours(spec: string | undefined): QuietWindow | undefined;
/** Whether a wall-clock timestamp falls inside a quiet window. */
export declare function isQuiet(timestamp: number, window: QuietWindow | undefined): boolean;
/**
 * Defer a timestamp out of a quiet window.
 * @param timestamp - candidate wake-up time.
 * @param window - quiet window, when configured.
 * @returns the same timestamp outside the window, or its next window end.
 */
export declare function nextAllowedAt(timestamp: number, window: QuietWindow | undefined): number;
/** Human duration such as `12m 3s`, `1h 04m`, or `820ms`. */
export declare function formatDuration(milliseconds: number): string;
/** Local `YYYY-MM-DD HH:mm:ss`. */
export declare function formatLocal(timestamp: number): string;
/** Local `HH:mm`. */
export declare function formatClock(timestamp: number): string;
/**
 * Grow a retry interval without exceeding a cap.
 * @param previous - the interval that just expired.
 * @param factor - growth factor, 1 for a fixed cadence.
 * @param cap - ceiling in milliseconds.
 */
export declare function growDelay(previous: number, factor: number, cap: number): number;
