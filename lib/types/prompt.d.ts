/**
 * System-prompt guidance.
 *
 * The prompt is where the discipline lives: the tools can only be as good as
 * the model's habit of calling them before it ends a turn — and of continuing to
 * work once they return.
 *
 * @module dsh-bettercontinuation/prompt
 */
import type { ResolvedConfig } from './config.ts';
/**
 * Compose the prompt section.
 * @param config - resolved configuration, used for the quiet-hours sentence.
 * @returns the section text.
 */
export declare function buildPromptText(config: ResolvedConfig): string;
