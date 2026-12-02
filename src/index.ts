/**
 * dsh-bettercontinuation — ETA-driven continuation for DeepSeek Harness.
 *
 * The harness already reports when a background job finishes, but a turn that
 * announces "I will check back at 22:40" is not resumed at 22:40 by anything.
 * This plugin makes the announced time executable: `continuation_wait` blocks
 * the turn until the deadline instead of ending it, and an end-of-turn guard
 * arms a real wake-up when a turn still stops with live background work.
 *
 * @module dsh-bettercontinuation
 */

import type { Context } from '@deepseek-ai/cordis'
import { Config, resolveConfig } from './config.ts'
import type { Config as ConfigShape } from './config.ts'
import { ContinuationEngine } from './runtime.ts'
import type { AgentLike } from './runtime.ts'
import { createTools } from './tools.ts'
import { buildPromptText } from './prompt.ts'
import { defaultStateFile, loadState, saveState } from './state.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'bettercontinuation'

/** Services this plugin cannot work without. */
export const inject = ['tools', 'systemPrompt']

export { Config }
export type { ConfigShape }

/** A logger that never throws when the host does not expose one. */
function loggerOf(ctx: Context): { info(message: string): void; warn(message: string): void } {
  try {
    const logger = (ctx as unknown as { logger(name: string): { info(m: string): void; warn(m: string): void } }).logger(name)
    return logger
  } catch {
    return { info: () => undefined, warn: () => undefined }
  }
}

/**
 * Register the tools, the prompt section, the guard hook, and the timer.
 * @param ctx - host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: ConfigShape): void {
  const resolved = resolveConfig(config)
  const stateFile = resolved.stateFile ?? defaultStateFile()
  const logger = loggerOf(ctx)
  const state = loadState(stateFile)

  const engine = new ContinuationEngine({
    ctx: { get: (service: string) => ctx.get(service as never) },
    config: resolved,
    state,
    persist: (next) => {
      const failure = saveState(stateFile, next)
      if (failure !== undefined) logger.warn(`could not persist state to ${stateFile}: ${failure}`)
    },
    log: (message) => logger.info(message),
  })

  for (const tool of createTools(engine)) ctx.tools.register(tool)

  ctx.systemPrompt.section({
    name: 'tool:bettercontinuation',
    order: 113,
    text: () => buildPromptText(resolved),
  })

  ctx.on('agent/turn-stopping', ({ agent }) => {
    try {
      engine.onTurnStopping(agent as unknown as AgentLike)
    } catch (error: unknown) {
      logger.warn(`could not arm the continuation guard: ${String(error)}`)
    }
  })

  ctx.effect(() => () => engine.dispose())
  engine.restore()

  logger.info(
    `loaded: state=${stateFile} autoGuard=${String(resolved.autoGuard)} `
    + `maxWait=${String(Math.round(resolved.maxWaitMs / 60_000))}m quietHours=${resolved.quietHours === '' ? 'off' : resolved.quietHours}`,
  )
}

export default { name, inject, Config, apply }
