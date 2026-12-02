/**
 * The three model-facing tools.
 *
 * `continuation_wait` is the primary one: it blocks the turn until the declared
 * ETA (or until the watched work finishes), so an announced time is checked at
 * that instant instead of being abandoned when the turn ends.
 *
 * @module dsh-bettercontinuation/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { formatDuration, formatLocal } from "./time.js";
import { renderSnapshot } from "./render.js";
/** Shared note parameter text. */
const NOTE_DESCRIPTION = 'What you are waiting on, in your own words (for example "aria2 download of dataset x"). Repeated calls with the same note reuse the same plan, so its checks and ETA samples accumulate.';
const JOB_DESCRIPTION = 'Background job id to watch. Comma-separate several. Omit to watch every live job of this session.';
const FILE_DESCRIPTION = 'File whose growth is the progress metric (the download target, the build artifact, or a log).';
const SUCCESS_DESCRIPTION = 'Completion criterion: auto (first source that proves completion), job (watched job settles), file (target_bytes reached), match (regex found in the file tail), manual (never auto-completes).';
const KIND_DESCRIPTION = 'Work family, used for ETA calibration statistics.';
/** Require a live agent, since every tool is session-scoped. */
function agentOf(exec) {
    const agent = exec.agent;
    if (agent === undefined)
        throw new Error('bettercontinuation: this tool needs a live agent session');
    return agent;
}
/** Render one wait outcome for the model. */
function waitText(value) {
    const lines = [`verdict: ${value.verdict}${value.reason === '' ? '' : ` — ${value.reason}`}`];
    lines.push(`waited: ${formatDuration(value.waited_seconds * 1_000)} (check ${value.checks}/${value.max_checks})`);
    if (value.planned_eta_at !== '')
        lines.push(`your ETA: ${formatLocal(Date.parse(value.planned_eta_at))}`);
    if (value.next_check_at !== '')
        lines.push(`next check: ${formatLocal(Date.parse(value.next_check_at))}`);
    if (value.resume_at !== '')
        lines.push(`wake-ups resume: ${formatLocal(Date.parse(value.resume_at))}`);
    lines.push('', value.snapshot, '', `next: ${value.advice}`);
    return lines.join('\n');
}
/**
 * Build the tool definitions for one engine.
 * @param engine - the continuation engine of this plugin fiber.
 * @returns the three tools, in registration order.
 */
export function createTools(engine) {
    const heading = defineTool({
        name: 'continuation_wait',
        description: 'Hold the current turn until the background work finishes, fails, stalls, or the budget is spent — then keep working. Use it instead of ending the turn whenever you would otherwise wait for a job, a large download, a build or a subagent. One call can hold for hours (the sleep costs no tokens), it returns the moment the work really completes, and it comes back with a snapshot plus the next action. After `done`, continue the task in this same turn; never end a turn that leaves work running without this call or a registered continuation_plan.',
        parameters: {
            note: { type: 'string', required: true, description: NOTE_DESCRIPTION },
            minutes: { type: 'number', description: 'Your ETA, in minutes from now. Ignored when until is set.' },
            until: { type: 'string', description: 'Absolute ETA: a local clock time like "22:40", an offset like "+90m", or an ISO timestamp. Takes precedence over minutes.' },
            job: { type: 'string', description: JOB_DESCRIPTION },
            file: { type: 'string', description: FILE_DESCRIPTION },
            target_bytes: { type: 'number', description: 'File size in bytes that counts as complete; enables the file success criterion.' },
            match: { type: 'string', description: 'Regular expression whose appearance in the file tail counts as complete (for example "Download complete").' },
            success: { type: 'string', enum: ['auto', 'job', 'file', 'match', 'manual'], description: SUCCESS_DESCRIPTION },
            kind: { type: 'string', enum: ['download', 'build', 'subagent', 'generic'], description: KIND_DESCRIPTION },
            max_minutes: { type: 'number', description: 'Total budget for this work: the call holds the turn at most this long, then reports. Defaults to the host limit (three hours).' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    verdict: { type: 'string', required: true, description: 'done | failed | running | stalled | unknown | eta-reached | quiet-hours | cancelled' },
                    reason: { type: 'string', required: true },
                    waited_seconds: { type: 'number', required: true },
                    planned_eta_at: { type: 'string', required: true, description: 'ISO timestamp of the declared ETA, or empty.' },
                    next_check_at: { type: 'string', required: true, description: 'ISO timestamp of the suggested next check, or empty.' },
                    resume_at: { type: 'string', required: true, description: 'ISO timestamp at which quiet hours end, or empty.' },
                    checks: { type: 'number', required: true },
                    max_checks: { type: 'number', required: true },
                    plan_id: { type: 'string', required: true },
                    advice: { type: 'string', required: true, description: 'What to do next.' },
                    snapshot: { type: 'string', required: true, description: 'Rendered jobs, file and progress.' },
                },
            },
            render: (_args, value) => [{ type: 'text', text: waitText(value) }],
        },
        async execute(args, exec) {
            const agent = agentOf(exec);
            const outcome = await engine.wait(agent, args, exec.signal);
            return {
                verdict: outcome.verdict,
                reason: outcome.reason,
                waited_seconds: Math.round(outcome.waitedMs / 1_000),
                planned_eta_at: outcome.plannedEtaAt === undefined ? '' : new Date(outcome.plannedEtaAt).toISOString(),
                next_check_at: outcome.nextCheckAt === undefined ? '' : new Date(outcome.nextCheckAt).toISOString(),
                resume_at: outcome.resumeAt === undefined ? '' : new Date(outcome.resumeAt).toISOString(),
                checks: outcome.checks,
                max_checks: outcome.maxChecks,
                plan_id: outcome.planId,
                advice: outcome.advice,
                snapshot: renderSnapshot(outcome.snapshot),
            };
        },
    });
    const check = defineTool({
        name: 'continuation_check',
        description: 'Read the current state of a watched job, file or download without blocking. Use it to decide whether to wait, re-plan, or report, and to refresh progress after a wait returned running.',
        parameters: {
            note: { type: 'string', required: true, description: NOTE_DESCRIPTION },
            job: { type: 'string', description: JOB_DESCRIPTION },
            file: { type: 'string', description: FILE_DESCRIPTION },
            target_bytes: { type: 'number', description: 'File size in bytes that counts as complete.' },
            match: { type: 'string', description: 'Regular expression whose appearance in the file tail counts as complete.' },
            success: { type: 'string', enum: ['auto', 'job', 'file', 'match', 'manual'], description: SUCCESS_DESCRIPTION },
            kind: { type: 'string', enum: ['download', 'build', 'subagent', 'generic'], description: KIND_DESCRIPTION },
            minutes: { type: 'number', description: 'Your ETA in minutes from now, recorded on the plan for calibration.' },
            until: { type: 'string', description: 'Absolute ETA, recorded on the plan for calibration.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    verdict: { type: 'string', required: true },
                    reason: { type: 'string', required: true },
                    checks: { type: 'number', required: true },
                    max_checks: { type: 'number', required: true },
                    plan_id: { type: 'string', required: true },
                    advice: { type: 'string', required: true },
                    snapshot: { type: 'string', required: true },
                },
            },
            render: (_args, value) => [{
                    type: 'text',
                    text: [`verdict: ${value.verdict}${value.reason === '' ? '' : ` — ${value.reason}`}`, `check ${value.checks}/${value.max_checks}`, '', value.snapshot, '', `next: ${value.advice}`].join('\n'),
                }],
        },
        async execute(args, exec) {
            const agent = agentOf(exec);
            const outcome = engine.check(agent, args);
            return {
                verdict: outcome.snapshot.verdict,
                reason: outcome.snapshot.reason,
                checks: outcome.checks,
                max_checks: outcome.maxChecks,
                plan_id: outcome.planId,
                advice: outcome.advice,
                snapshot: renderSnapshot(outcome.snapshot),
            };
        },
    });
    const plan = defineTool({
        name: 'continuation_plan',
        description: 'Manage continuation plans: set one with an ETA and completion criteria, list the active ones, cancel them, or read ETA calibration statistics. A plan records the promise ("this finishes by 22:40") so repeated waits share one budget, and so ETA-versus-actual samples accumulate for better estimates.',
        parameters: {
            action: { type: 'string', required: true, enum: ['set', 'list', 'cancel', 'stats'], description: 'set registers or refreshes a plan, list shows this session\'s plans, cancel drops one (or all), stats reports calibration.' },
            note: { type: 'string', description: NOTE_DESCRIPTION },
            minutes: { type: 'number', description: 'Your ETA in minutes from now.' },
            until: { type: 'string', description: 'Absolute ETA: local clock time, "+90m", or ISO timestamp.' },
            job: { type: 'string', description: JOB_DESCRIPTION },
            file: { type: 'string', description: FILE_DESCRIPTION },
            target_bytes: { type: 'number', description: 'File size in bytes that counts as complete.' },
            match: { type: 'string', description: 'Regular expression whose appearance in the file tail counts as complete.' },
            success: { type: 'string', enum: ['auto', 'job', 'file', 'match', 'manual'], description: SUCCESS_DESCRIPTION },
            kind: { type: 'string', enum: ['download', 'build', 'subagent', 'generic'], description: KIND_DESCRIPTION },
            max_minutes: { type: 'number', description: 'Total budget for this work, in minutes.' },
            id: { type: 'string', description: 'Plan or guard id for action=cancel; "all" cancels every continuation of this session.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    action: { type: 'string', required: true },
                    message: { type: 'string', required: true },
                    cancelled: { type: 'number', required: true },
                    plans: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'string', required: true },
                                note: { type: 'string', required: true },
                                kind: { type: 'string', required: true },
                                status: { type: 'string', required: true },
                                checks: { type: 'number', required: true },
                                max_checks: { type: 'number', required: true },
                                eta_at: { type: 'string', required: true },
                                deadline_at: { type: 'string', required: true },
                            },
                        },
                    },
                    stats: {
                        type: 'object',
                        required: true,
                        additionalProperties: false,
                        properties: {
                            samples: { type: 'number', required: true },
                            factor: { type: 'string', required: true },
                            advice: { type: 'string', required: true },
                        },
                    },
                },
            },
            render: (_args, value) => {
                const lines = [];
                if (value.message !== '')
                    lines.push(value.message);
                if (value.plans.length > 0) {
                    lines.push('plans:');
                    for (const row of value.plans) {
                        const eta = row.eta_at === '' ? 'no ETA' : `ETA ${formatLocal(Date.parse(row.eta_at))}`;
                        const deadline = row.deadline_at === '' ? '' : `, hard stop ${formatLocal(Date.parse(row.deadline_at))}`;
                        lines.push(`  - ${row.id} [${row.status}] ${row.note} — ${row.checks}/${row.max_checks} checks, ${eta}${deadline}`);
                    }
                }
                else {
                    lines.push('plans: none');
                }
                lines.push(`calibration: ${value.stats.samples} samples${value.stats.factor === '' ? '' : `, factor x${value.stats.factor}`}`);
                lines.push(`  ${value.stats.advice}`);
                return [{ type: 'text', text: lines.join('\n') }];
            },
        },
        async execute(args, exec) {
            const agent = agentOf(exec);
            const outcome = engine.plan(agent, args);
            return {
                action: outcome.action,
                message: outcome.message,
                cancelled: outcome.cancelled,
                plans: outcome.plans.map(view => ({
                    id: view.id,
                    note: view.note,
                    kind: view.kind,
                    status: view.status,
                    checks: view.checks,
                    max_checks: view.maxChecks,
                    eta_at: view.etaAt ?? '',
                    deadline_at: view.deadlineAt ?? '',
                })),
                stats: {
                    samples: outcome.stats.samples,
                    factor: outcome.stats.factor === undefined ? '' : String(outcome.stats.factor),
                    advice: outcome.stats.advice,
                },
            };
        },
    });
    return [heading, check, plan];
}
