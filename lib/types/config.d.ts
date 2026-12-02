/**
 * Plugin configuration and its resolved form.
 *
 * @module dsh-bettercontinuation/config
 */
import z from '@deepseek-ai/schemastery';
/** Author-facing configuration; every field is optional. */
export interface Config {
    /**
     * Total time one `continuation_wait` call may hold the turn, in minutes.
     * Default 180 (three hours): the sleeping script costs no tokens, so a single
     * call is meant to cover a whole work session.
     */
    maxWaitMinutes?: number;
    /** Longest single sleep the gate hands to the script before re-observing, in minutes. Default 30. */
    segmentMinutes?: number;
    /** Hold used when a wait declares neither an ETA nor a completion criterion, in minutes. Default 10. */
    defaultEtaMinutes?: number;
    /** Poll cadence of the script and the host, in seconds. Default 2. */
    pollSeconds?: number;
    /** A watched metric that does not move for this long is a stall, in minutes. Default 5. */
    stallMinutes?: number;
    /** Consecutive stall segments tolerated before the wait reports a stall. Default 1. */
    stallGrace?: number;
    /** A watched file that still does not exist after this long ends the wait. Default 2; 0 disables. */
    missingFileMinutes?: number;
    /** How often a job-only wait re-reads the registry, in minutes. Default 5. */
    sliceMinutes?: number;
    /** Arm an end-of-turn wake-up when a turn stops with live background jobs. Default true. */
    autoGuard?: boolean;
    /** First delay of that wake-up chain, in minutes. Default 10. */
    guardMinutes?: number;
    /** Wake-ups one guard chain may perform before it gives up. Default 6. */
    maxGuardChecks?: number;
    /** Local-time window without wake-ups, `HH:MM-HH:MM`. Default off. */
    quietHours?: string;
    /** Maximum recorded checks per plan. Default 200. */
    maxChecks?: number;
    /** Growth factor between auto re-checks. Default 1.4. */
    guardBackoff?: number;
    /** Keep ETA-calibration samples. Default true. */
    calibration?: boolean;
    /** State file override; defaults to `<DSH_HOME>/data/dsh-bettercontinuation/state.json`. */
    stateFile?: string;
    /** Emit one diagnostic line per gate and wake-up. Default false. */
    verbose?: boolean;
}
/** Schema used by the loader to validate and display the configuration. */
export declare const Config: z<Config>;
/** Configuration with every default applied and units normalized to milliseconds. */
export interface ResolvedConfig {
    readonly maxWaitMs: number;
    readonly segmentMs: number;
    readonly defaultEtaMs: number;
    readonly pollMs: number;
    readonly stallMs: number;
    readonly stallGrace: number;
    readonly missingFileMs: number;
    readonly sliceMs: number;
    readonly autoGuard: boolean;
    readonly guardDelayMs: number;
    readonly maxGuardChecks: number;
    readonly quietHours: string;
    readonly maxChecks: number;
    readonly guardBackoff: number;
    readonly calibration: boolean;
    readonly stateFile?: string;
    readonly verbose: boolean;
}
/**
 * Apply defaults and convert minutes/seconds to milliseconds.
 * @param input - validated configuration, possibly empty.
 * @returns the resolved configuration.
 */
export declare function resolveConfig(input: Config | undefined): ResolvedConfig;
