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

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { ResolvedConfig } from './config.ts'
import { clampNote, median, type CalibrationSample, type GuardRecord, type PlanRecord, type State } from './state.ts'
import {
  MINUTE, formatClock, formatDuration, growDelay, isQuiet, nextAllowedAt, parseEta, parseQuietHours,
} from './time.ts'
import type { QuietWindow } from './time.ts'
import { observe, type JobRegistryLike, type JobViewLike, type Reading, type Snapshot, type SuccessKind, type Verdict, type WatchSpec } from './watch.ts'
import { renderGuardMessage, renderSnapshot, truncate } from './render.ts'
import { runGate } from './gate.ts'
import type { GateMode, GateRunner } from './gate.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'bettercontinuation': { kind: 'bettercontinuation' } & ContextFormed
  }
}

/** The agent surface this plugin drives. */
export interface AgentLike {
  readonly session: { readonly id: string; readonly header?: { readonly origin?: string } }
  readonly status: string
  readonly inbox?: { readonly nextTurn?: readonly unknown[]; readonly nextStep?: readonly unknown[] }
  followup(message: unknown): void
  inject(message: unknown): void
}

/** The agent registry surface this plugin drives. */
export interface AgentsLike {
  get(id: string): AgentLike | undefined
  withoutInitiator?<T>(operation: () => T): T
  list?(): AgentLike[]
}

/** The session store surface this plugin drives. */
export interface SessionsLike {
  flush(session: unknown): Promise<boolean> | void
}

/** The host context surface this plugin drives. */
export interface ContextLike {
  get(name: string): unknown
}

/** Engine dependencies, injected so every branch is testable. */
export interface EngineDeps {
  readonly ctx: ContextLike
  readonly config: ResolvedConfig
  readonly state: State
  readonly persist: (state: State) => void
  /** Wall clock; tests replace it. */
  readonly now?: () => number
  /** Blocking gate; tests replace it so no process is spawned. */
  readonly gate?: GateRunner
  /** Diagnostic sink. */
  readonly log?: (message: string) => void
}

/** Arguments accepted by both `continuation_wait` and `continuation_check`. */
export interface WatchArgs {
  note: string
  minutes?: number
  until?: string
  job?: string
  file?: string
  target_bytes?: number
  match?: string
  success?: SuccessKind
  kind?: string
}

/** Arguments of one blocking wait. */
export interface WaitArgs extends WatchArgs {
  /** Total budget for this work in minutes; the call never holds the turn longer. */
  max_minutes?: number
}

/** Arguments of one plan-registry operation. */
export interface PlanArgs extends Partial<WaitArgs> {
  readonly action: 'set' | 'list' | 'cancel' | 'stats'
  readonly id?: string
}

/** Why a wait returned. */
export type WaitVerdict = Verdict | 'eta-reached' | 'quiet-hours' | 'cancelled'

/** Result of one blocking wait. */
export interface WaitOutcome {
  readonly verdict: WaitVerdict
  readonly reason: string
  readonly waitedMs: number
  readonly plannedEtaAt?: number
  readonly nextCheckAt?: number
  readonly resumeAt?: number
  readonly checks: number
  readonly maxChecks: number
  readonly planId: string
  readonly advice: string
  readonly snapshot: Snapshot
}

/** Result of one instantaneous check. */
export interface CheckOutcome {
  readonly planId: string
  readonly checks: number
  readonly maxChecks: number
  readonly advice: string
  readonly snapshot: Snapshot
}

/** Result of the plan registry operations. */
export interface PlanOutcome {
  readonly action: 'set' | 'list' | 'cancel' | 'stats'
  readonly plans: readonly PlanView[]
  readonly cancelled: number
  readonly stats: StatsView
  readonly message: string
}

/** One plan as reported to the model. */
export interface PlanView {
  readonly id: string
  readonly note: string
  readonly kind: string
  readonly status: string
  readonly checks: number
  readonly maxChecks: number
  readonly etaAt?: string
  readonly deadlineAt?: string
  readonly createdAt: string
}

/** Calibration summary. */
export interface StatsView {
  readonly samples: number
  readonly factor?: number
  readonly byKind: readonly { readonly kind: string; readonly samples: number; readonly factor: number }[]
  readonly advice: string
}

/** Split a comma-separated job list. */
function splitJobs(job: string | undefined): string[] {
  if (job === undefined) return []
  return job.split(',').map(part => part.trim()).filter(part => part !== '')
}

/** Build the watch declaration of one call. */
export function watchFromArgs(args: WatchArgs): WatchSpec {
  const file = args.file?.trim()
  const match = args.match?.trim()
  const targetBytes = args.target_bytes
  const inferred: SuccessKind = args.success
    ?? (match !== undefined && match !== '' ? 'match' : targetBytes !== undefined ? 'file' : 'auto')
  return {
    jobs: splitJobs(args.job),
    ...(file === undefined || file === '' ? {} : { file }),
    ...(targetBytes === undefined ? {} : { targetBytes }),
    ...(match === undefined || match === '' ? {} : { match }),
    success: inferred,
  }
}

/** The engine. One instance per plugin fiber. */
export class ContinuationEngine {
  private readonly deps: EngineDeps
  private readonly quietWindow: QuietWindow | undefined
  private readonly now: () => number
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private sequence = 0

  constructor(deps: EngineDeps) {
    this.deps = deps
    this.quietWindow = parseQuietHours(deps.config.quietHours)
    this.now = deps.now ?? (() => Date.now())
  }

  /** Resolved configuration, for tools that need a default. */
  get config(): ResolvedConfig {
    return this.deps.config
  }

  private log(message: string): void {
    if (this.deps.config.verbose) this.deps.log?.(message)
  }

  private registry(): JobRegistryLike | undefined {
    return this.deps.ctx.get('jobs') as JobRegistryLike | undefined
  }

  private liveJobs(sessionId: string): JobViewLike[] {
    const registry = this.registry()
    if (registry === undefined) return []
    try {
      return registry.list(sessionId).filter(job => job.status === 'running' || job.status === 'stopping')
    } catch {
      return []
    }
  }

  private agents(): AgentsLike | undefined {
    return this.deps.ctx.get('agents') as AgentsLike | undefined
  }

  private sessions(): SessionsLike | undefined {
    return this.deps.ctx.get('sessions') as SessionsLike | undefined
  }

  /** Resolve a live agent, reviving a dormant session when the host can. */  private async resolveAgent(sessionId: string): Promise<AgentLike | undefined> {
    const live = this.agents()?.get(sessionId)
    if (live !== undefined) return live
    const controller = this.deps.ctx.get('sessionController') as
      | { resolveAgent?(id: string): Promise<{ agent?: AgentLike; error?: unknown }> }
      | undefined
    if (controller?.resolveAgent === undefined) return undefined
    try {
      const resolved = await controller.resolveAgent(sessionId)
      return resolved.agent
    } catch (error: unknown) {
      this.log(`could not resolve session ${sessionId}: ${String(error)}`)
      return undefined
    }
  }

  private findPlan(sessionId: string, note: string): PlanRecord | undefined {
    return this.state().plans.find(plan => plan.sessionId === sessionId
      && plan.status === 'active'
      && plan.note === note)
  }

  private state(): State {
    return this.deps.state
  }

  private commit(): void {
    this.deps.persist(this.state())
  }

  private nextId(prefix: string): string {
    this.sequence += 1
    return `${prefix}-${Date.now().toString(36)}-${this.sequence}`
  }

  /** Create or refresh the plan backing one call. */
  private ensurePlan(
    sessionId: string,
    args: WaitArgs,
    spec: WatchSpec,
    etaAt: number | undefined,
  ): PlanRecord {
    const note = clampNote(args.note)
    const existing = this.findPlan(sessionId, note)
    const deadlineAt = args.max_minutes === undefined
      ? undefined
      : this.now() + Math.max(1, args.max_minutes) * MINUTE
    if (existing !== undefined) {
      const refreshed: PlanRecord = {
        ...existing,
        watch: spec,
        kind: args.kind ?? existing.kind,
        ...(etaAt === undefined ? {} : { etaAt }),
        ...(deadlineAt === undefined ? {} : { deadlineAt }),
      }
      this.replacePlan(refreshed)
      return refreshed
    }
    const plan: PlanRecord = {
      id: this.nextId('plan'),
      sessionId,
      note,
      kind: args.kind ?? 'generic',
      createdAt: this.now(),
      ...(etaAt === undefined ? {} : { etaAt }),
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
      checks: 0,
      maxChecks: this.deps.config.maxChecks,
      watch: spec,
      status: 'active',
    }
    this.state().plans.push(plan)
    this.commit()
    return plan
  }

  private replacePlan(plan: PlanRecord): void {
    const plans = this.state().plans
    const index = plans.findIndex(candidate => candidate.id === plan.id)
    if (index >= 0) plans[index] = plan
    else plans.push(plan)
    this.commit()
  }

  /**
   * Block the turn until the ETA, completion, failure, a stall, or the blocking
   * window ends, whichever comes first.
   * @param agent - the calling agent.
   * @param args - declared watch and ETA.
   * @param signal - cancellation of the wait itself.
   * @returns the outcome handed to the model.
   */
  async wait(agent: AgentLike, args: WaitArgs, signal?: AbortSignal): Promise<WaitOutcome> {
    const sessionId = agent.session.id
    const spec = watchFromArgs(args)
    const startedAt = this.now()
    const etaAt = parseEta({ ...(args.minutes === undefined ? {} : { minutes: args.minutes }), ...(args.until === undefined ? {} : { until: args.until }) }, startedAt)
    const plan = this.ensurePlan(sessionId, args, spec, etaAt)
    const registry = this.registry()
    const deps = { ...(registry === undefined ? {} : { registry }), sessionId }
    const options = { stallMs: this.deps.config.stallMs, tailBytes: 4_096 }

    if (isQuiet(startedAt, this.quietWindow)) {
      const resumeAt = nextAllowedAt(startedAt, this.quietWindow)
      const snapshot = observe(deps, spec, {}, options, startedAt)
      plan.checks += 1
      plan.lastVerdict = snapshot.verdict
      plan.lastReading = { value: snapshot.metric.value, at: startedAt }
      this.commit()
      return {
        verdict: 'quiet-hours',
        reason: `quiet hours until ${formatClock(resumeAt)}`,
        waitedMs: 0,
        ...(etaAt === undefined ? {} : { plannedEtaAt: etaAt }),
        resumeAt,
        checks: plan.checks,
        maxChecks: plan.maxChecks,
        planId: plan.id,
        advice: `Wake-ups are suppressed until ${formatClock(resumeAt)} local; nothing can progress before then. `
          + 'End the turn or continue with unrelated local work, and state the new time explicitly to the user.',
        snapshot,
      }
    }

    const budgetEnd = plan.deadlineAt ?? startedAt + this.deps.config.maxWaitMs
    let target = Math.min(etaAt ?? budgetEnd, budgetEnd)
    // A wait that declares neither an ETA nor a completion criterion would
    // otherwise block for the whole budget; hold one short default instead so the
    // model has to say something concrete.
    if (etaAt === undefined && spec.targetBytes === undefined && spec.match === undefined) {
      target = Math.min(budgetEnd, startedAt + this.deps.config.defaultEtaMs)
    }
    let previous: Reading | undefined = plan.lastReading
    let stallBase: Reading | undefined = plan.lastReading
    let snapshot: Snapshot | undefined
    let aborted = false
    let gateFailure: string | undefined

    const gate = this.deps.gate ?? runGate
    const mode: GateMode = spec.file === undefined
      ? 'time'
      : spec.success === 'match'
        ? 'match'
        : 'file'
    const segmentMs = Math.max(MINUTE, this.deps.config.segmentMs)
    const sliceMs = Math.max(MINUTE, this.deps.config.sliceMs)
    const grace = Math.max(0, this.deps.config.stallGrace)
    let stallCount = 0
    let stallValue: number | undefined
    let stallOut = false
    let missingFileOut = false
    let extended = false

    for (;;) {
      const at = this.now()
      const observed = observe(deps, spec, { ...(previous === undefined ? {} : { previous }), ...(stallBase === undefined ? {} : { stallBase }) }, options, at)
      snapshot = observed
      const reading: Reading = { value: observed.metric.value, at }
      previous = reading
      stallBase ??= reading

      if (observed.verdict === 'done' || observed.verdict === 'failed') break
      // A watched file that never appears cannot be polled into completion: it
      // usually means the writer chose another path or the job died early. Report
      // it instead of spending the whole budget on a missing path.
      if (spec.file !== undefined
        && observed.file?.error !== undefined
        && this.deps.config.missingFileMs > 0
        && at - startedAt >= this.deps.config.missingFileMs) {
        missingFileOut = true
        break
      }
      if (observed.verdict === 'stalled') {
        // Do not hand the turn back on the first frozen window: a quiet build or a
        // slow network hand-off is not a decision point yet. Re-baseline and give
        // the work another window, up to `stallGrace`.
        stallCount += 1
        stallValue = observed.metric.value
        stallBase = reading
        if (stallCount > grace) {
          stallOut = true
          break
        }
        this.log(`stall #${stallCount} tolerated; waiting another ${formatDuration(this.deps.config.stallMs)}`)
        target = Math.max(target, at + this.deps.config.stallMs)
        continue
      }
      // Only real movement clears the stall streak; re-baselining alone does not.
      if (stallValue === undefined || observed.metric.value !== stallValue) stallCount = 0
      if (at >= budgetEnd) break

      if (at >= target) {
        // Past the declared ETA the call keeps holding only when the observed rate
        // proves the work is still advancing and will finish inside the budget —
        // that saves a whole model turn. A job-only watch has no rate to trust, so
        // its ETA stays the point where the model is told.
        const rateEta = observed.metric.etaAt
        if (!extended && rateEta !== undefined && rateEta <= budgetEnd) {
          target = Math.min(budgetEnd, Math.max(target, rateEta + 30_000))
          extended = true
          this.log(`extending the hold to ${new Date(target).toISOString()} from the observed rate`)
        } else {
          break
        }
      }

      const segmentEnd = Math.min(
        target,
        budgetEnd,
        at + (mode === 'time' ? sliceMs : segmentMs),
      )
      const gated = await gate({
        deadline: segmentEnd,
        mode,
        ...(spec.file === undefined ? {} : { file: spec.file }),
        ...(spec.targetBytes === undefined ? {} : { targetBytes: spec.targetBytes }),
        ...(spec.match === undefined ? {} : { match: spec.match }),
        stallMs: mode === 'time' ? 0 : this.deps.config.stallMs,
      }, signal)
      if (gated.reason === 'cancelled') {
        if (signal?.aborted === true) {
          aborted = true
          break
        }
        continue
      }
      if (gated.reason === 'error') {
        gateFailure = gated.output === undefined ? 'the blocking script could not run' : gated.output
        this.log(`gate failed after ${gated.durationMs}ms: ${gateFailure}`)
        break
      }
      this.log(`gate ${mode} returned ${gated.reason} via ${gated.via} after ${gated.durationMs}ms`)
    }

    const finishedAt = this.now()
    // Always re-observe after the gate: the last snapshot was taken before the
    // sleep, and the point of the wait is what is true at the deadline.
    const finalSnapshot = observe(
      deps,
      spec,
      { ...(previous === undefined ? {} : { previous }), ...(stallBase === undefined ? {} : { stallBase }) },
      options,
      finishedAt,
    )
    plan.checks += 1
    plan.lastVerdict = finalSnapshot.verdict
    plan.lastReading = { value: finalSnapshot.metric.value, at: finishedAt }

    if (aborted) {
      this.commit()
      return {
        verdict: 'cancelled',
        reason: 'the wait was cancelled',
        waitedMs: finishedAt - startedAt,
        ...(etaAt === undefined ? {} : { plannedEtaAt: etaAt }),
        checks: plan.checks,
        maxChecks: plan.maxChecks,
        planId: plan.id,
        advice: 'The wait was interrupted. Re-issue continuation_wait if the deadline has not passed yet.',
        snapshot: finalSnapshot,
      }
    }

    const verdict: Verdict = stallOut || missingFileOut ? 'stalled' : finalSnapshot.verdict
    const reason = missingFileOut
      ? `the watched file never appeared (${finalSnapshot.file?.error ?? 'missing'})`
      : stallOut
        ? `no progress for ${formatDuration(this.deps.config.stallMs)} (${finalSnapshot.metric.value} bytes)`
        : gateFailure === undefined ? finalSnapshot.reason : `${finalSnapshot.reason}; ${gateFailure}`
    if (verdict === 'done') {
      plan.status = 'done'
      this.recordCalibration(plan, finishedAt)
    } else if (verdict === 'failed') {
      plan.status = 'failed'
      this.recordCalibration(plan, finishedAt)
    } else if (plan.checks >= plan.maxChecks || finishedAt >= budgetEnd) {
      plan.status = 'expired'
    }
    this.commit()

    const nextCheckAt = verdict === 'running' && plan.status === 'active'
      ? nextAllowedAt(Math.max(finishedAt + this.deps.config.pollMs, etaAt ?? finishedAt + this.deps.config.pollMs), this.quietWindow)
      : undefined
    const waitVerdict: WaitVerdict = verdict === 'running' && finishedAt >= (etaAt ?? Number.POSITIVE_INFINITY)
      ? 'eta-reached'
      : verdict

    return {
      verdict: waitVerdict,
      reason,
      waitedMs: finishedAt - startedAt,
      ...(etaAt === undefined ? {} : { plannedEtaAt: etaAt }),
      ...(nextCheckAt === undefined ? {} : { nextCheckAt }),
      checks: plan.checks,
      maxChecks: plan.maxChecks,
      planId: plan.id,
      advice: this.advise(waitVerdict, plan, finalSnapshot, etaAt, finishedAt),
      snapshot: finalSnapshot,
    }
  }

  /** Instantaneous observation without blocking. */
  check(agent: AgentLike, args: WatchArgs): CheckOutcome {
    const spec = watchFromArgs(args)
    const etaAt = parseEta({ ...(args.minutes === undefined ? {} : { minutes: args.minutes }), ...(args.until === undefined ? {} : { until: args.until }) }, this.now())
    const plan = this.ensurePlan(agent.session.id, args, spec, etaAt)
    const registry = this.registry()
    const snapshot = observe(
      { ...(registry === undefined ? {} : { registry }), sessionId: agent.session.id },
      spec,
      plan.lastReading === undefined ? {} : { previous: plan.lastReading, stallBase: plan.lastReading },
      { stallMs: this.deps.config.stallMs, tailBytes: 4_096 },
      this.now(),
    )
    plan.checks += 1
    plan.lastVerdict = snapshot.verdict
    plan.lastReading = { value: snapshot.metric.value, at: snapshot.at }
    if (snapshot.verdict === 'done') plan.status = 'done'
    else if (snapshot.verdict === 'failed') plan.status = 'failed'
    else if (plan.checks >= plan.maxChecks) plan.status = 'expired'
    this.commit()
    return {
      planId: plan.id,
      checks: plan.checks,
      maxChecks: plan.maxChecks,
      advice: this.advise(snapshot.verdict, plan, snapshot, plan.etaAt, this.now()),
      snapshot,
    }
  }

  /** Create, list, cancel, or summarize plans. */
  plan(agent: AgentLike, incoming: PlanArgs): PlanOutcome {
    const action = incoming.action
    const args: WaitArgs = { ...incoming, note: incoming.note?.trim() ? incoming.note : 'unnamed continuation' }
    if (action === 'set') {
      const spec = watchFromArgs(args)
      const etaAt = parseEta({ ...(args.minutes === undefined ? {} : { minutes: args.minutes }), ...(args.until === undefined ? {} : { until: args.until }) }, this.now())
      const plan = this.ensurePlan(agent.session.id, args, spec, etaAt)
      const registry = this.registry()
      const snapshot = observe(
        { ...(registry === undefined ? {} : { registry }), sessionId: agent.session.id },
        spec,
        {},
        { stallMs: this.deps.config.stallMs, tailBytes: 4_096 },
        this.now(),
      )
      return {
        action,
        plans: this.views(agent.session.id),
        cancelled: 0,
        stats: this.stats(),
        message: [
          `plan ${plan.id} armed for "${truncate(plan.note, 120)}"`,
          etaAt === undefined ? 'no ETA declared' : `ETA ${formatClock(etaAt)} local`,
          plan.deadlineAt === undefined ? 'no total budget' : `hard stop in ${formatDuration(plan.deadlineAt - this.now())}`,
          `next: call continuation_wait with the same note to hold the turn until then`,
          '',
          renderSnapshot(snapshot),
        ].join('\n'),
      }
    }
    if (action === 'cancel') {
      const target = incoming.id?.trim()
      const plans = this.state().plans
      let cancelled = 0
      for (const plan of plans) {
        if (plan.sessionId !== agent.session.id || plan.status !== 'active') continue
        if (target !== undefined && target !== '' && target !== 'all' && plan.id !== target) continue
        plan.status = 'expired'
        cancelled += 1
      }
      for (const guard of this.state().guards) {
        if (guard.sessionId !== agent.session.id) continue
        if (target !== undefined && target !== '' && target !== 'all' && guard.id !== target) continue
        guard.dueAt = Number.POSITIVE_INFINITY
      }
      this.state().guards = this.state().guards.filter(guard => Number.isFinite(guard.dueAt))
      this.commit()
      this.schedule()
      return {
        action,
        plans: this.views(agent.session.id),
        cancelled,
        stats: this.stats(),
        message: cancelled === 0 ? 'no active continuation matched' : `cancelled ${cancelled} continuation(s)`,
      }
    }
    if (action === 'stats') {
      const stats = this.stats()
      return {
        action,
        plans: this.views(agent.session.id),
        cancelled: 0,
        stats,
        message: stats.advice,
      }
    }
    return {
      action,
      plans: this.views(agent.session.id),
      cancelled: 0,
      stats: this.stats(),
      message: this.views(agent.session.id).length === 0 ? 'no active continuation' : '',
    }
  }

  /** Plan rows for one session. */
  views(sessionId: string): PlanView[] {
    return this.state().plans
      .filter(plan => plan.sessionId === sessionId)
      .slice(-8)
      .reverse()
      .map(plan => ({
        id: plan.id,
        note: plan.note,
        kind: plan.kind,
        status: plan.status,
        checks: plan.checks,
        maxChecks: plan.maxChecks,
        ...(plan.etaAt === undefined ? {} : { etaAt: new Date(plan.etaAt).toISOString() }),
        ...(plan.deadlineAt === undefined ? {} : { deadlineAt: new Date(plan.deadlineAt).toISOString() }),
        createdAt: new Date(plan.createdAt).toISOString(),
      }))
  }

  /** ETA calibration summary. */
  stats(): StatsView {
    const samples = this.state().samples
    const ratios = samples.map(sample => sample.ratio)
    const overall = median(ratios)
    const kinds = new Map<string, number[]>()
    for (const sample of samples) {
      const list = kinds.get(sample.kind) ?? []
      list.push(sample.ratio)
      kinds.set(sample.kind, list)
    }
    const byKind = [...kinds.entries()]
      .map(([kind, values]) => ({ kind, samples: values.length, factor: Number((median(values) ?? 1).toFixed(2)) }))
      .sort((left, right) => right.samples - left.samples)
    const factor = overall === undefined ? undefined : Number(overall.toFixed(2))
    const advice = factor === undefined
      ? 'No completed estimate yet. The first finished plan starts the calibration.'
      : factor >= 1
        ? `Your ETAs have recently run x${factor.toFixed(2)} longer than declared; multiply the next estimate by about ${factor.toFixed(2)} and say the new time out loud.`
        : `Your ETAs have recently finished early (x${factor.toFixed(2)}); tighten the next estimate by about ${(1 / factor).toFixed(2)}.`
    return {
      samples: samples.length,
      ...(factor === undefined ? {} : { factor }),
      byKind,
      advice,
    }
  }

  private recordCalibration(plan: PlanRecord, finishedAt: number): void {
    if (!this.deps.config.calibration || plan.etaAt === undefined) return
    const estimated = plan.etaAt - plan.createdAt
    if (estimated <= 0) return
    const actual = finishedAt - plan.createdAt
    const sample: CalibrationSample = {
      at: finishedAt,
      kind: plan.kind,
      estimatedMs: estimated,
      actualMs: actual,
      ratio: Number(Math.min(10, Math.max(0.1, actual / estimated)).toFixed(3)),
    }
    this.state().samples.push(sample)
    this.log(`calibration sample ${sample.kind} x${sample.ratio}`)
  }

  /** One line of guidance for the model. */
  private advise(
    verdict: WaitVerdict,
    plan: PlanRecord,
    snapshot: Snapshot,
    etaAt: number | undefined,
    now: number,
  ): string {
    const parts: string[] = []
    switch (verdict) {
      case 'done':
        parts.push('The work finished inside this turn. Keep working: do the next step of the task now, in this same turn — do not end the turn to announce completion and do not wait again.')
        break
      case 'failed':
        parts.push('The work ended badly. Read the job output, fix or retry it now in this same turn, and tell the user what happened only once you know the outcome.')
        break
      case 'stalled':
        parts.push('Progress stopped moving even after a grace window. Do not keep waiting: inspect the process and its output, then restart it, raise the ETA explicitly, or ask the user.')
        break
      case 'quiet-hours':
        parts.push('Wake-ups are suppressed until the quiet window ends; nothing can progress before then.')
        break
      case 'cancelled':
        parts.push('The wait was interrupted before the deadline.')
        break
      default: {
        const rateEta = snapshot.metric.etaAt
        if (etaAt !== undefined && now > etaAt) {
          parts.push(`Your ETA ${formatClock(etaAt)} passed ${formatDuration(now - etaAt)} ago without completion — say the new time out loud, do not let it drift.`)
        }
        if (rateEta !== undefined) parts.push(`Observed rate puts completion at ~${formatClock(rateEta)}.`)
        if (plan.checks >= plan.maxChecks) {
          parts.push('This plan reached its check budget; report the situation instead of waiting again.')
        } else {
          const suggestion = rateEta === undefined
            ? Math.max(1, Math.round(((etaAt ?? now) - now) / MINUTE))
            : Math.max(1, Math.round((rateEta - now) / MINUTE))
          parts.push(`Call continuation_wait again with minutes=${suggestion} to keep holding the turn, or end the turn and state the new time to the user.`)
        }
        break
      }
    }
    return parts.join(' ')
  }

  /**
   * Safety net: a turn that stops with live background jobs and no armed wake-up
   * gets one, so the session resumes on its own instead of waiting for a
   * notification that may arrive hours later (or never).
   */
  onTurnStopping(agent: AgentLike): void {
    if (this.disposed || !this.deps.config.autoGuard) return
    if (agent.session.header?.origin === 'subagent') return
    if ((agent.inbox?.nextTurn?.length ?? 0) > 0) return
    const sessionId = agent.session.id
    const jobs = this.liveJobs(sessionId)
    if (jobs.length === 0) return
    if (this.state().guards.some(guard => guard.sessionId === sessionId)) return
    const dueAt = nextAllowedAt(this.now() + this.deps.config.guardDelayMs, this.quietWindow)
    const guard: GuardRecord = {
      id: this.nextId('guard'),
      sessionId,
      note: jobs.map(job => `${job.kind}: ${truncate(job.label, 80)}`).join('; '),
      dueAt,
      checks: 0,
      maxChecks: this.deps.config.maxGuardChecks,
      jobIds: jobs.map(job => job.id),
      createdAt: this.now(),
    }
    this.state().guards.push(guard)
    this.commit()
    this.schedule()
    this.log(`guard armed for ${sessionId} at ${new Date(dueAt).toISOString()}`)
  }

  /** Re-arm the timer for the earliest pending guard. */
  schedule(): void {
    if (this.disposed) return
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const pending = this.state().guards.filter(guard => guard.dueAt <= Number.MAX_SAFE_INTEGER)
    if (pending.length === 0) return
    const due = Math.min(...pending.map(guard => guard.dueAt))
    const delay = Math.max(0, due - this.now())
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.fireDue()
    }, Math.min(delay, 2_147_483_647))
    this.timer.unref?.()
  }

  /** Fire every guard that is due, then re-arm or drop it. Public so tests can drive the timer. */
  async fireDue(): Promise<void> {
    if (this.disposed) return
    const at = this.now()
    const due = this.state().guards.filter(guard => guard.dueAt <= at)
    if (due.length === 0) {
      this.schedule()
      return
    }
    for (const guard of due) {
      await this.fireOne(guard)
    }
    this.commit()
    this.schedule()
  }

  private async fireOne(guard: GuardRecord): Promise<void> {
    const index = this.state().guards.findIndex(candidate => candidate.id === guard.id)
    if (index < 0) return
    const agent = await this.resolveAgent(guard.sessionId)
    if (agent === undefined) {
      this.state().guards.splice(index, 1)
      this.log(`guard ${guard.id} dropped: session ${guard.sessionId} is not resolvable`)
      return
    }
    const spec: WatchSpec = { jobs: guard.jobIds, success: 'auto' }
    const registry = this.registry()
    const snapshot = observe(
      { ...(registry === undefined ? {} : { registry }), sessionId: guard.sessionId },
      spec,
      {},
      { stallMs: this.deps.config.stallMs, tailBytes: 4_096 },
      this.now(),
    )
    const overdue = this.now() - guard.dueAt > this.deps.config.pollMs * 3
    const header = `scheduled check #${guard.checks + 1}${overdue ? ' (fired late)' : ''} at ${formatClock(this.now())} local`
    const instruction = snapshot.verdict === 'done'
      ? 'The background work finished. Continue the task now; no further wait is needed.'
      : snapshot.verdict === 'failed'
        ? 'The background work ended badly. Read its output, then decide whether to retry and tell the user.'
        : snapshot.verdict === 'stalled'
          ? 'No progress since the last check. Inspect the process; if it is stuck, restart it or ask the user.'
          : `Still running. Call continuation_wait with this same note to hold the turn until the new ETA, or tell the user the work needs more time.`
    const message = renderGuardMessage(header, guard.note, snapshot, instruction)
    const delivered = await this.deliver(agent, message, `continuation check: ${truncate(guard.note, 80)}`)

    guard.checks += 1
    guard.lastVerdict = snapshot.verdict
    const finished = snapshot.verdict === 'done' || snapshot.verdict === 'failed'
    if (finished || guard.checks >= guard.maxChecks) {
      this.state().guards.splice(index, 1)
      this.log(`guard ${guard.id} retired (${snapshot.verdict}, ${guard.checks} checks, ${delivered})`)
      return
    }
    const next = nextAllowedAt(this.now() + growDelay(this.deps.config.guardDelayMs, this.deps.config.guardBackoff, 60 * MINUTE), this.quietWindow)
    guard.dueAt = next
    this.log(`guard ${guard.id} re-armed for ${new Date(next).toISOString()} (${delivered})`)
  }

  /** Enqueue one wake-up message and wait for durable persistence. */
  private async deliver(agent: AgentLike, text: string, summary: string): Promise<'woken' | 'injected' | 'failed'> {
    const idle = agent.status === 'idle'
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'bettercontinuation', form: 'notice', summary: truncate(summary, 110) },
    })
    try {
      const run = (): void => {
        if (idle) agent.followup(message)
        else agent.inject(message)
      }
      const agents = this.agents()
      if (agents !== undefined && typeof agents.withoutInitiator === 'function') agents.withoutInitiator(run)
      else run()
      const flushed = await Promise.resolve(this.sessions()?.flush(agent.session))
      if (flushed === false) this.log(`wake-up for ${agent.session.id} was not acknowledged by persistence`)
      return idle ? 'woken' : 'injected'
    } catch (error: unknown) {
      this.log(`wake-up for ${agent.session.id} failed: ${String(error)}`)
      return 'failed'
    }
  }

  /** Restore persisted guards and fire any that are already overdue. */
  restore(): void {
    const now = this.now()
    for (const guard of this.state().guards) {
      if (guard.dueAt < now) guard.dueAt = now
    }
    this.commit()
    this.schedule()
  }

  /** Release the timer. */
  dispose(): void {
    this.disposed = true
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}
