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
import type { Context } from '@deepseek-ai/cordis';
import { Config } from './config.ts';
import type { Config as ConfigShape } from './config.ts';
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "bettercontinuation";
/** Services this plugin cannot work without. */
export declare const inject: string[];
export { Config };
export type { ConfigShape };
/**
 * Register the tools, the prompt section, the guard hook, and the timer.
 * @param ctx - host context.
 * @param config - validated plugin configuration.
 */
export declare function apply(ctx: Context, config: ConfigShape): void;
declare const _default: {
    name: string;
    inject: string[];
    Config: import("@deepseek-ai/schemastery").default<Config>;
    apply: typeof apply;
};
export default _default;
