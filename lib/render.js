/**
 * Model-facing text for snapshots, wait outcomes and guard wake-ups.
 *
 * Kept separate from the engine so the wording can be reviewed without reading
 * the scheduling logic, and so tests can assert on it.
 *
 * @module dsh-bettercontinuation/render
 */
import { formatClock, formatDuration, formatLocal } from "./time.js";
/** Human byte size with one decimal. */
export function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unit]}`;
}
/** One-line job summary. */
function jobLine(job) {
    const parts = [`${job.id} ${job.status}`];
    const elapsed = formatDuration(job.elapsedMs);
    parts.push(elapsed);
    if (job.outputBytes > 0)
        parts.push(formatBytes(job.outputBytes));
    if (job.progress !== undefined && job.progress !== '')
        parts.push(`progress: ${job.progress}`);
    if (job.detail !== undefined && job.detail !== '')
        parts.push(`detail: ${job.detail}`);
    const line = parts.join('; ');
    return job.tail === undefined ? `  - ${line}` : `  - ${line}\n    last: ${truncate(job.tail, 220)}`;
}
/** Truncate long caller or tool text. */
export function truncate(text, limit) {
    const single = text.replace(/\s+/g, ' ').trim();
    return single.length <= limit ? single : `${single.slice(0, limit - 1)}…`;
}
/** One-line metric summary. */
function metricLine(snapshot) {
    const metric = snapshot.metric;
    const parts = [];
    if (metric.target !== undefined) {
        const percent = metric.ratio === undefined ? 0 : Math.round(metric.ratio * 100);
        parts.push(`${formatBytes(metric.value)} of ${formatBytes(metric.target)} (${percent}%)`);
    }
    else {
        parts.push(`${formatBytes(metric.value)} output`);
    }
    if (metric.delta !== undefined)
        parts.push(`${metric.delta >= 0 ? '+' : ''}${formatBytes(metric.delta)} since last check`);
    if (metric.ratePerMinute !== undefined && metric.ratePerMinute > 0)
        parts.push(`${formatBytes(metric.ratePerMinute)}/min`);
    if (metric.etaAt !== undefined)
        parts.push(`rate says done ~${formatClock(metric.etaAt)}`);
    return parts.join(', ');
}
/**
 * Render one observation as a compact block the model can act on.
 * @param snapshot - observation to render.
 * @param maxJobs - jobs listed in full; the rest are summarized.
 * @returns a plain-text block.
 */
export function renderSnapshot(snapshot, maxJobs = 4) {
    const lines = [];
    lines.push(`checked at ${formatLocal(snapshot.at)}`);
    lines.push(`verdict: ${snapshot.verdict} (${snapshot.reason})`);
    lines.push(`progress: ${metricLine(snapshot)}`);
    if (snapshot.file !== undefined) {
        const file = snapshot.file;
        const ratio = file.ratio === undefined ? '' : ` (${Math.round(file.ratio * 100)}%)`;
        lines.push(`file: ${file.path} — ${formatBytes(file.bytes)}${file.targetBytes === undefined ? '' : ` of ${formatBytes(file.targetBytes)}`}${ratio}`
            + `${file.matched === true ? ', pattern found' : ''}`);
    }
    if (snapshot.jobs.length === 0) {
        lines.push('jobs: none');
    }
    else {
        lines.push(`jobs: ${snapshot.jobs.length}`);
        for (const job of snapshot.jobs.slice(0, maxJobs))
            lines.push(jobLine(job));
        if (snapshot.jobs.length > maxJobs)
            lines.push(`  - … ${snapshot.jobs.length - maxJobs} more`);
    }
    for (const note of snapshot.notes)
        lines.push(`note: ${note}`);
    return lines.join('\n');
}
/**
 * Render the message delivered by the end-of-turn guard.
 * @param header - one line describing the wake-up.
 * @param note - what the caller asked to wait for.
 * @param snapshot - the observation at wake-up time.
 * @param instruction - what the model should do next.
 * @returns a user-role message body.
 */
export function renderGuardMessage(header, note, snapshot, instruction) {
    return [
        `[bettercontinuation] ${header}`,
        `waiting on: ${truncate(note, 300)}`,
        '',
        renderSnapshot(snapshot),
        '',
        instruction,
    ].join('\n');
}
