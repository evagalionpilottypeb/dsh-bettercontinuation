/**
 * Plugin configuration and its resolved form.
 *
 * @module dsh-bettercontinuation/config
 */

import z from '@deepseek-ai/schemastery'

/** Author-facing configuration; every field is optional. */
export interface Config {
  /**
   * Total time one `continuation_wait` call may hold the turn, in minutes.
   * Default 180 (three hours): the sleeping script costs no tokens, so a single
   * call is meant to cover a whole work session.
   */
  maxWaitMinutes?: number
  /** Longest single sleep the gate hands to the script before re-observing, in minutes. Default 30. */
  segmentMinutes?: number
  /** Hold used when a wait declares neither an ETA nor a completion criterion, in minutes. Default 10. */
  defaultEtaMinutes?: number
  /** Poll cadence of the script and the host, in seconds. Default 2. */
  pollSeconds?: number
  /** A watched metric that does not move for this long is a stall, in minutes. Default 5. */
  stallMinutes?: number
  /** Consecutive stall segments tolerated before the wait reports a stall. Default 1. */
  stallGrace?: number
  /** A watched file that still does not exist after this long ends the wait. Default 2; 0 disables. */
  missingFileMinutes?: number
  /** How often a job-only wait re-reads the registry, in minutes. Default 5. */
  sliceMinutes?: number
  /** Arm an end-of-turn wake-up when a turn stops with live background jobs. Default true. */
  autoGuard?: boolean
  /** First delay of that wake-up chain, in minutes. Default 10. */
  guardMinutes?: number
  /** Wake-ups one guard chain may perform before it gives up. Default 6. */
  maxGuardChecks?: number
  /** Local-time window without wake-ups, `HH:MM-HH:MM`. Default off. */
  quietHours?: string
  /** Maximum recorded checks per plan. Default 200. */
  maxChecks?: number
  /** Growth factor between auto re-checks. Default 1.4. */
  guardBackoff?: number
  /** Keep ETA-calibration samples. Default true. */
  calibration?: boolean
  /** State file override; defaults to `<DSH_HOME>/data/dsh-bettercontinuation/state.json`. */
  stateFile?: string
  /** Emit one diagnostic line per gate and wake-up. Default false. */
  verbose?: boolean
}

/** Schema used by the loader to validate and display the configuration. */
export const Config: z<Config> = z.object({
  maxWaitMinutes: z.number().min(1).max(1_440).default(180),
  segmentMinutes: z.number().min(1).max(180).default(30),
  defaultEtaMinutes: z.number().min(1).max(180).default(10),
  pollSeconds: z.number().min(0.5).max(60).default(2),
  stallMinutes: z.number().min(1).max(720).default(5),
  stallGrace: z.number().min(0).max(10).default(1),
  missingFileMinutes: z.number().min(0).max(720).default(2),
  sliceMinutes: z.number().min(1).max(120).default(5),
  autoGuard: z.boolean().default(true),
  guardMinutes: z.number().min(1).max(720).default(10),
  maxGuardChecks: z.number().min(1).max(100).default(6),
  quietHours: z.string().default(''),
  maxChecks: z.number().min(1).max(200).default(200),
  guardBackoff: z.number().min(1).max(10).default(1.4),
  calibration: z.boolean().default(true),
  stateFile: z.string().default(''),
  verbose: z.boolean().default(false),
})

/** Configuration with every default applied and units normalized to milliseconds. */
export interface ResolvedConfig {
  readonly maxWaitMs: number
  readonly segmentMs: number
  readonly defaultEtaMs: number
  readonly pollMs: number
  readonly stallMs: number
  readonly stallGrace: number
  readonly missingFileMs: number
  readonly sliceMs: number
  readonly autoGuard: boolean
  readonly guardDelayMs: number
  readonly maxGuardChecks: number
  readonly quietHours: string
  readonly maxChecks: number
  readonly guardBackoff: number
  readonly calibration: boolean
  readonly stateFile?: string
  readonly verbose: boolean
}

/**
 * Apply defaults and convert minutes/seconds to milliseconds.
 * @param input - validated configuration, possibly empty.
 * @returns the resolved configuration.
 */
export function resolveConfig(input: Config | undefined): ResolvedConfig {
  const config = input ?? {}
  const stateFile = config.stateFile?.trim()
  return {
    maxWaitMs: Math.round((config.maxWaitMinutes ?? 180) * 60_000),
    segmentMs: Math.round((config.segmentMinutes ?? 30) * 60_000),
    defaultEtaMs: Math.round((config.defaultEtaMinutes ?? 10) * 60_000),
    pollMs: Math.round((config.pollSeconds ?? 2) * 1_000),
    stallMs: Math.round((config.stallMinutes ?? 5) * 60_000),
    stallGrace: config.stallGrace ?? 1,
    missingFileMs: Math.round((config.missingFileMinutes ?? 2) * 60_000),
    sliceMs: Math.round((config.sliceMinutes ?? 5) * 60_000),
    autoGuard: config.autoGuard ?? true,
    guardDelayMs: Math.round((config.guardMinutes ?? 10) * 60_000),
    maxGuardChecks: config.maxGuardChecks ?? 6,
    quietHours: config.quietHours ?? '',
    maxChecks: config.maxChecks ?? 200,
    guardBackoff: config.guardBackoff ?? 1.4,
    calibration: config.calibration ?? true,
    ...(stateFile === undefined || stateFile === '' ? {} : { stateFile }),
    verbose: config.verbose ?? false,
  }
}
