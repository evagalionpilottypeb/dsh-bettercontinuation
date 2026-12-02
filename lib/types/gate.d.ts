/**
 * The blocking gate.
 *
 * A gate holds the current turn open by running a small Python script that
 * sleeps until the deadline while polling the watched file — the pattern that
 * actually works in practice: a foreground shell `Start-Sleep` is promoted to a
 * background job when it hits its timeout, and then nothing checks it, whereas
 * this script exits on its own with a verdict.
 *
 * The script reports one line on stdout:
 *   BC_DONE:timeout | BC_DONE:size | BC_DONE:match | BC_DONE:stall
 *
 * A long ETA is not a problem for it: the process sleeps quietly for as long as
 * the deadline requires, which costs no tokens and no model turns, and it is
 * killed by the host hard-stop if it ever fails to wake.
 *
 * When no Python interpreter is available the gate degrades to an in-process
 * timer, which still holds the turn but cannot watch the file while sleeping.
 *
 * @module dsh-bettercontinuation/gate
 */
/** What the script watches while it sleeps. */
export type GateMode = 'time' | 'file' | 'match';
/** One blocking request. */
export interface GateRequest {
    /** Wall-clock instant the script must stop waiting at. */
    readonly deadline: number;
    readonly mode: GateMode;
    readonly file?: string;
    readonly targetBytes?: number;
    readonly match?: string;
    /** Stop early when the observed size has not moved for this long; 0 disables. */
    readonly stallMs: number;
}
/** Why the gate returned. */
export type GateReason = 'timeout' | 'size' | 'match' | 'stall' | 'cancelled' | 'error';
/** Gate result. */
export interface GateResult {
    readonly reason: GateReason;
    readonly durationMs: number;
    readonly via: 'python' | 'host';
    readonly output?: string;
}
/** The injectable gate contract, so tests never spawn a process. */
export type GateRunner = (request: GateRequest, signal?: AbortSignal) => Promise<GateResult>;
/**
 * Run one blocking gate.
 *
 * @param request - what to watch and when to stop.
 * @param signal - cancellation of the wait itself; kills the script.
 * @returns the reason the gate returned, and how it ran.
 */
export declare function runGate(request: GateRequest, signal?: AbortSignal): Promise<GateResult>;
/** Remove the generated script (best effort, used by tests). */
export declare function cleanupGateScript(): void;
