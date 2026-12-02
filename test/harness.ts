/**
 * Test harness: a controllable clock, a fake job registry, and a fake agent,
 * so every scheduling branch runs without a host or real timers.
 */

import { emptyState, type State } from '../src/state.ts'
import { resolveConfig, type Config } from '../src/config.ts'
import { ContinuationEngine } from '../src/runtime.ts'
import type { JobRegistryLike, JobViewLike } from '../src/watch.ts'

export interface FakeJob {
  id: string
  kind: string
  label: string
  status: string
  startedAt: number
  finishedAt?: number
  detail?: string
  tail: string
}

export interface Harness {
  readonly engine: ContinuationEngine
  readonly state: State
  readonly clock: { now: number }
  readonly deliveries: string[]
  readonly agent: {
    session: { id: string; header?: { origin?: string } }
    status: string
    inbox: { nextTurn: unknown[] }
    followup(message: unknown): void
    inject(message: unknown): void
  }
  readonly jobs: FakeJob[]
  readonly saves: number
  advance(ms: number): void
}

/** Text of one delivered user message. */
function messageText(message: unknown): string {
  const content = (message as { content?: readonly { type: string; text?: string }[] }).content ?? []
  return content.map(block => block.text ?? '').join('')
}

/**
 * Build a harness.
 * @param options - starting clock, configuration, and initial jobs.
 */
export function harness(options: {
  start?: number
  config?: Config
  jobs?: readonly Omit<FakeJob, 'startedAt'>[]
  sessionId?: string
  origin?: string
  flushResult?: boolean
  onAdvance?: (elapsedMs: number, clock: { now: number }) => void
} = {}): Harness {
  const start = options.start ?? new Date(2026, 0, 1, 12, 0, 0).getTime()
  const clock = { now: start }
  const sessionId = options.sessionId ?? 'session-test'
  const state = emptyState()
  const deliveries: string[] = []
  const saves = { count: 0 }
  const jobs: FakeJob[] = (options.jobs ?? []).map(job => ({ ...job, startedAt: start }))

  const agent = {
    session: { id: sessionId, ...(options.origin === undefined ? {} : { header: { origin: options.origin } }) },
    status: 'idle' as string,
    inbox: { nextTurn: [] as unknown[] },
    followup(message: unknown): void {
      deliveries.push(messageText(message))
    },
    inject(message: unknown): void {
      deliveries.push(messageText(message))
    },
  }

  const registry: JobRegistryLike = {
    list: (): JobViewLike[] => jobs.map(job => ({
      id: job.id,
      kind: job.kind,
      label: job.label,
      status: job.status,
      startedAt: job.startedAt,
      ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
      ...(job.detail === undefined ? {} : { detail: job.detail }),
      output: { total: job.tail.length },
    })),
    readAt: (id: string) => {
      const job = jobs.find(candidate => candidate.id === id)
      return { chunks: job === undefined ? [] : [{ at: 0, text: job.tail }] }
    },
  }

  const ctx = {
    get(name: string): unknown {
      if (name === 'jobs') return registry
      if (name === 'agents') {
        return {
          get: (id: string) => (id === sessionId ? agent : undefined),
          withoutInitiator: <T>(operation: () => T): T => operation(),
        }
      }
      if (name === 'sessions') return { flush: async () => options.flushResult ?? true }
      return undefined
    },
  }

  const engine = new ContinuationEngine({
    ctx,
    config: resolveConfig(options.config),
    state,
    persist: () => {
      saves.count += 1
    },
    now: () => clock.now,
    gate: async (request) => {
      const elapsed = Math.max(0, request.deadline - clock.now)
      clock.now = Math.max(clock.now, request.deadline)
      options.onAdvance?.(elapsed, clock)
      return { reason: 'timeout', durationMs: elapsed, via: 'host' }
    },
    log: () => undefined,
  })

  return {
    engine,
    state,
    clock,
    deliveries,
    agent,
    jobs,
    get saves(): number {
      return saves.count
    },
    advance(ms: number): void {
      clock.now += ms
    },
  }
}
