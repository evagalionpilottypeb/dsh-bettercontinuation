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
/** Completion criterion. `auto` accepts whichever source proves completion first. */
export type SuccessKind = 'auto' | 'job' | 'file' | 'match' | 'manual';
/** One declarative thing to watch. All fields are JSON-serializable (they persist). */
export interface WatchSpec {
    /** Explicit job ids; empty means every non-terminal job owned by the session. */
    readonly jobs: readonly string[];
    /** File whose growth is the progress metric. */
    readonly file?: string;
    /** Byte size that counts as complete. */
    readonly targetBytes?: number;
    /** Regular expression whose first match in the file tail counts as complete. */
    readonly match?: string;
    /** Completion criterion. */
    readonly success: SuccessKind;
}
/** The registry surface this plugin depends on. */
export interface JobViewLike {
    readonly id: string;
    readonly kind: string;
    readonly label: string;
    readonly status: string;
    readonly progress?: string;
    readonly detail?: string;
    readonly startedAt: number;
    readonly finishedAt?: number;
    readonly output?: {
        readonly total: number;
    };
}
/** The output-read surface this plugin depends on. */
export interface JobOutputReadLike {
    readonly chunks: readonly {
        readonly at: number;
        readonly text: string;
        readonly channel?: string;
    }[];
}
/** A job registry as exposed at `ctx.jobs`. */
export interface JobRegistryLike {
    list(caller?: string): JobViewLike[];
    readAt(id: string, from: number, caller?: string): JobOutputReadLike;
}
/** One job as reported to the model. */
export interface JobSnapshot {
    readonly id: string;
    readonly kind: string;
    readonly label: string;
    readonly status: string;
    readonly progress?: string;
    readonly detail?: string;
    readonly outputBytes: number;
    readonly elapsedMs: number;
    readonly tail?: string;
}
/** The watched file as reported to the model. */
export interface FileSnapshot {
    readonly path: string;
    readonly bytes: number;
    readonly targetBytes?: number;
    readonly ratio?: number;
    readonly matched?: boolean;
    readonly tail?: string;
    readonly error?: string;
}
/** The progress metric, with the movement since the previous reading. */
export interface MetricSnapshot {
    readonly value: number;
    readonly target?: number;
    readonly ratio?: number;
    readonly delta?: number;
    readonly ratePerMinute?: number;
    /** Extrapolated completion time from the observed rate, when both exist. */
    readonly etaAt?: number;
}
/** Overall reading of one watch. */
export type Verdict = 'done' | 'failed' | 'running' | 'stalled' | 'unknown';
/** A point-in-time reading used to detect stalls and estimate rates. */
export interface Reading {
    readonly value: number;
    readonly at: number;
}
/** One complete observation of a watch. */
export interface Snapshot {
    readonly at: number;
    readonly verdict: Verdict;
    readonly reason: string;
    readonly jobs: readonly JobSnapshot[];
    readonly file?: FileSnapshot;
    readonly metric: MetricSnapshot;
    readonly notes: readonly string[];
}
/** Tunables the collector needs. */
export interface WatchOptions {
    /** A metric that has not moved for this long marks the watch stalled. */
    readonly stallMs: number;
    /** Bytes of output tail retained per job and per file. */
    readonly tailBytes: number;
}
/** Compile a caller regex once, returning undefined for invalid patterns. */
export declare function compileMatch(pattern: string | undefined): RegExp | undefined;
/**
 * Collect job snapshots for a watch.
 * @param registry - live job registry, when the host composes one.
 * @param sessionId - owning session used for the access fence.
 * @param ids - explicit ids; empty selects every job of the session.
 * @param options - tail budget.
 * @returns reported jobs, live jobs first, in registration order.
 */
export declare function collectJobs(registry: JobRegistryLike | undefined, sessionId: string, ids: readonly string[], options: WatchOptions): JobSnapshot[];
/**
 * Observe a file watch.
 * @param spec - watch declaration.
 * @param options - tail budget.
 * @returns the file snapshot, or undefined when no file is watched.
 */
export declare function collectFile(spec: WatchSpec, options: WatchOptions): FileSnapshot | undefined;
/**
 * Decide what a watch currently proves.
 * @param snapshot - jobs and file already collected.
 * @param spec - watch declaration.
 * @param refs - the previous reading (rate) and the stall baseline.
 * @param options - stall threshold.
 * @param now - observation time.
 * @returns verdict plus a one-line reason.
 */
export declare function judge(snapshot: {
    jobs: readonly JobSnapshot[];
    file?: FileSnapshot;
    metric: MetricSnapshot;
}, spec: WatchSpec, refs: {
    previous?: Reading;
    stallBase?: Reading;
}, options: WatchOptions, now: number): {
    verdict: Verdict;
    reason: string;
};
/**
 * Build the metric for one watch.
 * @param jobs - collected jobs.
 * @param file - collected file, when watched.
 * @param previous - previous reading.
 * @param now - observation time.
 * @returns the metric with delta, rate, and rate-derived ETA.
 */
export declare function measure(jobs: readonly JobSnapshot[], file: FileSnapshot | undefined, previous: Reading | undefined, now: number): MetricSnapshot;
/**
 * Observe every source of one watch and judge the result.
 * @param deps - live registry and session identity.
 * @param spec - watch declaration.
 * @param previous - previous reading.
 * @param options - tunables.
 * @param now - observation time.
 * @returns the snapshot handed to the model.
 */
export declare function observe(deps: {
    registry?: JobRegistryLike;
    sessionId: string;
}, spec: WatchSpec, refs: {
    previous?: Reading;
    stallBase?: Reading;
}, options: WatchOptions, now: number): Snapshot;
/** Read a file fully, for the small state files of this plugin. */
export declare function readTextFile(path: string): string | undefined;
