/**
 * Plugin configuration and its resolved form.
 *
 * @module dsh-bettercontinuation/config
 */
import z from '@deepseek-ai/schemastery';
/** Schema used by the loader to validate and display the configuration. */
export const Config = z.object({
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
});
/**
 * Apply defaults and convert minutes/seconds to milliseconds.
 * @param input - validated configuration, possibly empty.
 * @returns the resolved configuration.
 */
export function resolveConfig(input) {
    const config = input ?? {};
    const stateFile = config.stateFile?.trim();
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
    };
}
