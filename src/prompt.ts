/**
 * System-prompt guidance.
 *
 * The prompt is where the discipline lives: the tools can only be as good as
 * the model's habit of calling them before it ends a turn — and of continuing to
 * work once they return.
 *
 * @module dsh-bettercontinuation/prompt
 */

import type { ResolvedConfig } from './config.ts'

/**
 * Compose the prompt section.
 * @param config - resolved configuration, used for the quiet-hours sentence.
 * @returns the section text.
 */
export function buildPromptText(config: ResolvedConfig): string {
  const quiet = config.quietHours.trim() === ''
    ? ''
    : `\n- Quiet hours are configured (${config.quietHours} local): a wait or wake-up that would fall inside them is deferred to the window end, and the tool says so instead of blocking.`
  const budget = Math.round(config.maxWaitMs / 60_000)
  return `## Continuation: hold the turn, then keep working

A completion time you give the user is a promise, not a guess. If you say "done around 22:40", you must still be there at 22:40 to check it — do not end the turn and wait for a notification that may arrive much later or never.

- Before ending a turn while work is still running (a background job, a large download, a build, a subagent), call \`continuation_wait\`. It holds the turn until the work finishes, fails, stalls, or its budget runs out — up to ${budget} minutes in one call, because the wait is a sleeping script that costs no tokens. Do not slice the ETA into many small calls.
- Pass \`job\` when you know the job id, and a completion criterion (\`file\` with \`target_bytes\`, or \`match\` for a log line) so the wait returns the moment the work is really done rather than at the ETA.
- **When it returns \`done\`, keep working in this same turn.** Do the next step of the task immediately; do not end the turn to announce completion, and do not wait again. The tool result is a status report, not a stopping point.
- \`failed\` means read the output, then fix or retry in this turn. \`stalled\` means the process stopped moving: inspect it instead of waiting longer.
- It only hands the turn back early on purpose: the work finished, it failed, it stalled past the grace window, the budget is spent, quiet hours blocked it, or the wait was cancelled. If it comes back \`running\` or \`eta-reached\`, the deadline moved — say the new time out loud with the reason, then either wait again or report.
- A shell \`Start-Sleep\`/\`sleep\` is not a substitute: a foreground sleep is promoted to a background job at its timeout and then nothing checks it.
- \`continuation_plan\` with \`action=stats\` reports how your recent estimates compared to reality; multiply the next estimate by that factor before announcing it.
- Never leave a turn with a live background job and no continuation: either a blocking \`continuation_wait\` is running, or a \`continuation_plan\` is registered for it. The end-of-turn guard will resume such a turn automatically, but an explicit ETA is far more accurate than the guard's default interval.${quiet}`
}
