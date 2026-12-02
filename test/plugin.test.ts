import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, Config, inject, name } from '../src/index.ts'

interface Registered {
  readonly name: string
  readonly description: string
  readonly parameters: unknown
  readonly execute: (args: unknown, exec: unknown) => Promise<unknown>
  readonly output: { render(args: unknown, value: unknown): readonly { type: string; text?: string }[] }
}

/** A context that records what the plugin registers. */
function fakeHost(options: { status?: string; jobStatus?: string } = {}) {
  const tools: Registered[] = []
  const sections: { name: string; order: number; text: unknown }[] = []
  const listeners = new Map<string, (payload: unknown) => unknown>()
  const disposers: (() => void)[] = []
  const sessionId = 'session-plugin-test'
  const agent = {
    session: { id: sessionId },
    status: options.status ?? 'idle',
    inbox: { nextTurn: [] as unknown[] },
    followup: () => undefined,
    inject: () => undefined,
  }
  const registry = {
    list: () => [{
      id: 'bash-1',
      kind: 'bash',
      label: 'curl -O big.bin',
      status: options.jobStatus ?? 'running',
      startedAt: Date.now() - 60_000,
      output: { total: 2_048 },
    }],
    readAt: () => ({ chunks: [{ at: 0, text: 'progress 12%' }] }),
  }
  const ctx = {
    tools: { register: (tool: Registered) => { tools.push(tool) } },
    systemPrompt: { section: (section: { name: string; order: number; text: unknown }) => { sections.push(section) } },
    on: (event: string, listener: (payload: unknown) => unknown) => { listeners.set(event, listener) },
    effect: (factory: () => () => void) => {
      const disposer = factory()
      disposers.push(disposer)
      return disposer
    },
    get: (service: string): unknown => {
      if (service === 'jobs') return registry
      if (service === 'agents') return { get: () => agent, withoutInitiator: <T>(fn: () => T): T => fn() }
      if (service === 'sessions') return { flush: async () => true }
      return undefined
    },
    logger: () => ({ info: () => undefined, warn: () => undefined }),
  }
  return { ctx, tools, sections, listeners, disposers, sessionId }
}

test('the plugin declares the bundle-facing surface', () => {
  assert.equal(name, 'bettercontinuation')
  assert.deepEqual(inject, ['tools', 'systemPrompt'])
  assert.ok(Config !== undefined)
})

test('apply registers the three tools, the prompt section and the guard hook', () => {
  const host = fakeHost()
  const stateFile = join(mkdtempSync(join(tmpdir(), 'bc-plugin-')), 'state.json')
  apply(host.ctx as never, { stateFile })

  assert.deepEqual(host.tools.map(tool => tool.name).sort(), ['continuation_check', 'continuation_plan', 'continuation_wait'])
  for (const tool of host.tools) {
    assert.ok(tool.description.length > 60, `${tool.name} needs a model-facing description`)
    assert.ok(tool.parameters !== undefined)
  }
  assert.equal(host.sections.length, 1)
  assert.equal(host.sections[0]?.name, 'tool:bettercontinuation')
  assert.ok(host.listeners.has('agent/turn-stopping'))
  assert.equal(host.disposers.length, 1)
  for (const dispose of host.disposers) dispose()
})

test('the registered wait tool runs end to end against the host surface', async () => {
  const host = fakeHost()
  const stateFile = join(mkdtempSync(join(tmpdir(), 'bc-plugin-run-')), 'state.json')
  apply(host.ctx as never, { stateFile })
  const wait = host.tools.find(tool => tool.name === 'continuation_wait')
  assert.ok(wait !== undefined)

  const signal = new AbortController().signal
  const value = await wait.execute(
    { note: 'test download', minutes: 0.001, job: 'bash-1' },
    { agent: { session: { id: host.sessionId } }, signal },
  ) as Record<string, string | number>

  assert.equal(value.verdict, 'eta-reached')
  assert.equal(typeof value.snapshot, 'string')
  assert.match(String(value.snapshot), /bash-1 running/)
  const rendered = wait.output.render({}, value)
  assert.equal(rendered[0]?.type, 'text')
  assert.match(rendered[0]?.text ?? '', /verdict: eta-reached/)
  for (const dispose of host.disposers) dispose()
})

test('the guard fires through the registered turn-stopping listener', async () => {
  const host = fakeHost()
  const stateFile = join(mkdtempSync(join(tmpdir(), 'bc-plugin-guard-')), 'state.json')
  apply(host.ctx as never, { stateFile })
  const listener = host.listeners.get('agent/turn-stopping')
  assert.ok(listener !== undefined)
  await listener({ agent: { session: { id: host.sessionId }, status: 'idle', inbox: { nextTurn: [] } } })
  assert.equal(host.tools.length, 3)
  for (const dispose of host.disposers) dispose()
})
