/**
 * The continuation engine: blocking waits, the plan registry, ETA calibration,
 * and the end-of-turn safety guard.
 *
 * The whole point of this plugin is that an announced ETA is a promise, not a
 * hope. `continuation_wait` holds the turn open until that instant (or until the
 * watched work finishes), and the guard makes sure a turn that still ends with a
 * live background job is resumed on its own.
 *
 * @module dsh-bettercontinuation/runtime
 */
import type { ContextFormed } from '@deepseek-ai/dsh-llm';
import type { ResolvedConfig } from './config.ts';
import { type State } from './state.ts';
import { type Snapshot, type SuccessKind, type Verdict, type WatchSpec } from './watch.ts';
import type { GateRunner } from './gate.ts';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'bettercontinuation': {
            kind: 'bettercontinuation';
        } & ContextFormed;
    }
}
/** The agent surface this plugin drives. */
export interface AgentLike {
    readonly session: {
        readonly id: string;
        readonly header?: {
            readonly origin?: string;
        };
    };
    readonly status: string;
    readonly inbox?: {
        readonly nextTurn?: readonly unknown[];
        readonly nextStep?: readonly unknown[];
    };
    followup(message: unknown): void;
    inject(message: unknown): void;
}
/** The agent registry surface this plugin drives. */
export interface AgentsLike {
    get(id: string): AgentLike | undefined;
    withoutInitiator?<T>(operation: () => T): T;
    list?(): AgentLike[];
}
/** The session store surface this plugin drives. */
export interface SessionsLike {
    flush(session: unknown): Promise<boolean> | void;
}
/** The host context surface this plugin drives. */
export interface ContextLike {
    get(name: string): unknown;
}
/** Engine dependencies, injected so every branch is testable. */
export interface EngineDeps {
    readonly ctx: ContextLike;
    readonly config: ResolvedConfig;
    readonly state: State;
    readonly persist: (state: State) => void;
    /** Wall clock; tests replace it. */
    readonly now?: () => number;
    /** Blocking gate; tests replace it so no process is spawned. */
    readonly gate?: GateRunner;
    /** Diagnostic sink. */
    readonly log?: (message: string) => void;
}
/** Arguments accepted by both `continuation_wait` and `continuation_check`. */
export interface WatchArgs {
    note: string;
    minutes?: number;
    until?: string;
    job?: string;
    file?: string;
    target_bytes?: number;
    match?: string;
    success?: SuccessKind;
    kind?: string;
}
/** Arguments of one blocking wait. */
export interface WaitArgs extends WatchArgs {
    /** Total budget for this work in minutes; the call never holds the turn longer. */
    max_minutes?: number;
}
/** Arguments of one plan-registry operation. */
export interface PlanArgs extends Partial<WaitArgs> {
    readonly action: 'set' | 'list' | 'cancel' | 'stats';
    readonly id?: string;
}
/** Why a wait returned. */
export type WaitVerdict = Verdict | 'eta-reached' | 'quiet-hours' | 'cancelled';
/** Result of one blocking wait. */
export interface WaitOutcome {
    readonly verdict: WaitVerdict;
    readonly reason: string;
    readonly waitedMs: number;
    readonly plannedEtaAt?: number;
    readonly nextCheckAt?: number;
    readonly resumeAt?: number;
    readonly checks: number;
    readonly maxChecks: number;
    readonly planId: string;
    readonly advice: string;
    readonly snapshot: Snapshot;
}
/** Result of one instantaneous check. */
export interface CheckOutcome {
    readonly planId: string;
    readonly checks: number;
    readonly maxChecks: number;
    readonly advice: string;
    readonly snapshot: Snapshot;
}
/** Result of the plan registry operations. */
export interface PlanOutcome {
    readonly action: 'set' | 'list' | 'cancel' | 'stats';
    readonly plans: readonly PlanView[];
    readonly cancelled: number;
    readonly stats: StatsView;
    readonly message: string;
}
/** One plan as reported to the model. */
export interface PlanView {
    readonly id: string;
    readonly note: string;
    readonly kind: string;
    readonly status: string;
    readonly checks: number;
    readonly maxChecks: number;
    readonly etaAt?: string;
    readonly deadlineAt?: string;
    readonly createdAt: string;
}
/** Calibration summary. */
export interface StatsView {
    readonly samples: number;
    readonly factor?: number;
    readonly byKind: readonly {
        readonly kind: string;
        readonly samples: number;
        readonly factor: number;
    }[];
    readonly advice: string;
}
/** Build the watch declaration of one call. */
export declare function watchFromArgs(args: WatchArgs): WatchSpec;
/** The engine. One instance per plugin fiber. */
export declare class ContinuationEngine {
    private readonly deps;
    private readonly quietWindow;
    private readonly now;
    private timer;
    private disposed;
    private sequence;
    constructor(deps: EngineDeps);
    /** Resolved configuration, for tools that need a default. */
    get config(): ResolvedConfig;
    private log;
    private registry;
    private liveJobs;
    private agents;
    private sessions;
    /** Resolve a live agent, reviving a dormant session when the host can. */ private resolveAgent;
    private findPlan;
    private state;
    private commit;
    private nextId;
    /** Create or refresh the plan backing one call. */
    private ensurePlan;
    private replacePlan;
    /**
     * Block the turn until the ETA, completion, failure, a stall, or the blocking
     * window ends, whichever comes first.
     * @param agent - the calling agent.
     * @param args - declared watch and ETA.
     * @param signal - cancellation of the wait itself.
     * @returns the outcome handed to the model.
     */
    wait(agent: AgentLike, args: WaitArgs, signal?: AbortSignal): Promise<WaitOutcome>;
    /** Instantaneous observation without blocking. */
    check(agent: AgentLike, args: WatchArgs): CheckOutcome;
    /** Create, list, cancel, or summarize plans. */
    plan(agent: AgentLike, incoming: PlanArgs): PlanOutcome;
    /** Plan rows for one session. */
    views(sessionId: string): PlanView[];
    /** ETA calibration summary. */
    stats(): StatsView;
    private recordCalibration;
    /** One line of guidance for the model. */
    private advise;
    /**
     * Safety net: a turn that stops with live background jobs and no armed wake-up
     * gets one, so the session resumes on its own instead of waiting for a
     * notification that may arrive hours later (or never).
     */
    onTurnStopping(agent: AgentLike): void;
    /** Re-arm the timer for the earliest pending guard. */
    schedule(): void;
    /** Fire every guard that is due, then re-arm or drop it. Public so tests can drive the timer. */
    fireDue(): Promise<void>;
    private fireOne;
    /** Enqueue one wake-up message and wait for durable persistence. */
    private deliver;
    /** Restore persisted guards and fire any that are already overdue. */
    restore(): void;
    /** Release the timer. */
    dispose(): void;
}
