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
import type { Reading, Verdict, WatchSpec } from './watch.ts';
/** Declared completion criteria shared with `watch.ts`. */
export type { WatchSpec };
/** One registered continuation plan. */
export interface PlanRecord {
    readonly id: string;
    readonly sessionId: string;
    /** What the caller is waiting on, in its own words. */
    note: string;
    /** Coarse family used for ETA calibration (`download`, `build`, `subagent`, `generic`). */
    kind: string;
    readonly createdAt: number;
    /** Estimated completion time the caller declared. */
    readonly etaAt?: number;
    /** Hard stop: the plan never waits past this instant. */
    readonly deadlineAt?: number;
    checks: number;
    maxChecks: number;
    watch: WatchSpec;
    lastReading?: Reading;
    lastVerdict?: Verdict;
    status: 'active' | 'done' | 'failed' | 'expired';
}
/** One armed end-of-turn wake-up. */
export interface GuardRecord {
    readonly id: string;
    readonly sessionId: string;
    note: string;
    dueAt: number;
    checks: number;
    maxChecks: number;
    readonly jobIds: readonly string[];
    readonly createdAt: number;
    lastVerdict?: Verdict;
}
/** One observed estimate-versus-actual pair. */
export interface CalibrationSample {
    readonly at: number;
    readonly kind: string;
    readonly estimatedMs: number;
    readonly actualMs: number;
    /** `actual / estimated`, clamped to a usable range. */
    readonly ratio: number;
}
/** The whole persisted document. */
export interface State {
    version: 1;
    plans: PlanRecord[];
    guards: GuardRecord[];
    samples: CalibrationSample[];
}
/** Bounds that keep the file small no matter how long the harness runs. */
export declare const LIMITS: {
    readonly plans: 32;
    readonly guards: 16;
    readonly samples: 200;
    readonly noteChars: 2000;
};
/** A fresh empty document. */
export declare function emptyState(): State;
/**
 * Resolve the default state file.
 * @returns `<DSH_HOME>/data/dsh-bettercontinuation/state.json`.
 */
export declare function defaultStateFile(): string;
/** Clamp caller text that will be persisted and echoed back to the model. */
export declare function clampNote(note: string): string;
/**
 * Parse a persisted document.
 * @param text - raw file contents, or undefined when the file is absent.
 * @returns the parsed state, always usable.
 */
export declare function parseState(text: string | undefined): State;
/**
 * Read the state file.
 * @param file - absolute path.
 * @returns parsed state; an unreadable file yields empty state.
 */
export declare function loadState(file: string): State;
/**
 * Persist the state atomically.
 * @param file - absolute path.
 * @param state - document to write.
 * @returns a diagnostic message when the write failed, otherwise undefined.
 */
export declare function saveState(file: string, state: State): string | undefined;
/**
 * Median of a numeric list.
 * @param values - numbers; the list is not mutated.
 * @returns the median, or undefined for an empty list.
 */
export declare function median(values: readonly number[]): number | undefined;
