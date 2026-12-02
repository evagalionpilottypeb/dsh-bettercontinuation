/**
 * The three model-facing tools.
 *
 * `continuation_wait` is the primary one: it blocks the turn until the declared
 * ETA (or until the watched work finishes), so an announced time is checked at
 * that instant instead of being abandoned when the turn ends.
 *
 * @module dsh-bettercontinuation/tools
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { ContinuationEngine } from './runtime.ts';
/**
 * Build the tool definitions for one engine.
 * @param engine - the continuation engine of this plugin fiber.
 * @returns the three tools, in registration order.
 */
export declare function createTools(engine: ContinuationEngine): ToolDefinition[];
