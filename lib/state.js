/**
 * Durable state: active continuation plans, the end-of-turn guard chain, and
 * the ETA-calibration samples.
 *
 * The file lives under the harness home (`$DSH_HOME` or `~/.dsh`), is written
 * atomically, and is read tolerantly: a corrupt or half-valid file never stops
 * the plugin from loading.
 *
 * @module dsh-bettercontinuation/state
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
/** Bounds that keep the file small no matter how long the harness runs. */
export const LIMITS = {
    plans: 32,
    guards: 16,
    samples: 200,
    noteChars: 2_000,
};
/** A fresh empty document. */
export function emptyState() {
    return { version: 1, plans: [], guards: [], samples: [] };
}
/**
 * Resolve the default state file.
 * @returns `<DSH_HOME>/data/dsh-bettercontinuation/state.json`.
 */
export function defaultStateFile() {
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
    return join(home, 'data', 'dsh-bettercontinuation', 'state.json');
}
/** Clamp caller text that will be persisted and echoed back to the model. */
export function clampNote(note) {
    const trimmed = note.trim();
    return trimmed.length <= LIMITS.noteChars ? trimmed : `${trimmed.slice(0, LIMITS.noteChars - 1)}…`;
}
function asNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function asString(value) {
    return typeof value === 'string' && value !== '' ? value : undefined;
}
function parseWatch(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    const success = asString(record.success);
    const jobs = Array.isArray(record.jobs) ? record.jobs.filter((job) => typeof job === 'string') : [];
    const file = asString(record.file);
    const targetBytes = asNumber(record.targetBytes);
    const match = asString(record.match);
    return {
        jobs,
        ...(file === undefined ? {} : { file }),
        ...(targetBytes === undefined ? {} : { targetBytes }),
        ...(match === undefined ? {} : { match }),
        success: success === 'job' || success === 'file' || success === 'match' || success === 'manual' ? success : 'auto',
    };
}
function parsePlan(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    const id = asString(record.id);
    const sessionId = asString(record.sessionId);
    const note = asString(record.note);
    const createdAt = asNumber(record.createdAt);
    const watch = parseWatch(record.watch);
    if (id === undefined || sessionId === undefined || note === undefined || createdAt === undefined || watch === undefined) {
        return undefined;
    }
    const status = asString(record.status);
    const lastReading = typeof record.lastReading === 'object' && record.lastReading !== null
        ? record.lastReading
        : undefined;
    const value2 = lastReading === undefined ? undefined : asNumber(lastReading.value);
    const at = lastReading === undefined ? undefined : asNumber(lastReading.at);
    return {
        id,
        sessionId,
        note,
        kind: asString(record.kind) ?? 'generic',
        createdAt,
        ...(asNumber(record.etaAt) === undefined ? {} : { etaAt: asNumber(record.etaAt) }),
        ...(asNumber(record.deadlineAt) === undefined ? {} : { deadlineAt: asNumber(record.deadlineAt) }),
        checks: asNumber(record.checks) ?? 0,
        maxChecks: asNumber(record.maxChecks) ?? 12,
        watch,
        ...(value2 === undefined || at === undefined ? {} : { lastReading: { value: value2, at } }),
        ...(asString(record.lastVerdict) === undefined ? {} : { lastVerdict: asString(record.lastVerdict) }),
        status: status === 'done' || status === 'failed' || status === 'expired' ? status : 'active',
    };
}
function parseGuard(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    const id = asString(record.id);
    const sessionId = asString(record.sessionId);
    const note = asString(record.note);
    const dueAt = asNumber(record.dueAt);
    const createdAt = asNumber(record.createdAt);
    if (id === undefined || sessionId === undefined || note === undefined || dueAt === undefined || createdAt === undefined) {
        return undefined;
    }
    return {
        id,
        sessionId,
        note,
        dueAt,
        checks: asNumber(record.checks) ?? 0,
        maxChecks: asNumber(record.maxChecks) ?? 6,
        jobIds: Array.isArray(record.jobIds) ? record.jobIds.filter((job) => typeof job === 'string') : [],
        createdAt,
        ...(asString(record.lastVerdict) === undefined ? {} : { lastVerdict: asString(record.lastVerdict) }),
    };
}
function parseSample(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const record = value;
    const at = asNumber(record.at);
    const estimatedMs = asNumber(record.estimatedMs);
    const actualMs = asNumber(record.actualMs);
    if (at === undefined || estimatedMs === undefined || actualMs === undefined || estimatedMs <= 0)
        return undefined;
    return {
        at,
        kind: asString(record.kind) ?? 'generic',
        estimatedMs,
        actualMs,
        ratio: Number((actualMs / estimatedMs).toFixed(3)),
    };
}
/**
 * Parse a persisted document.
 * @param text - raw file contents, or undefined when the file is absent.
 * @returns the parsed state, always usable.
 */
export function parseState(text) {
    if (text === undefined || text.trim() === '')
        return emptyState();
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return emptyState();
    }
    if (typeof raw !== 'object' || raw === null)
        return emptyState();
    const record = raw;
    const plans = Array.isArray(record.plans) ? record.plans.map(parsePlan).filter((plan) => plan !== undefined) : [];
    const guards = Array.isArray(record.guards) ? record.guards.map(parseGuard).filter((guard) => guard !== undefined) : [];
    const samples = Array.isArray(record.samples) ? record.samples.map(parseSample).filter((sample) => sample !== undefined) : [];
    return {
        version: 1,
        plans: plans.slice(-LIMITS.plans),
        guards: guards.slice(-LIMITS.guards),
        samples: samples.slice(-LIMITS.samples),
    };
}
/**
 * Read the state file.
 * @param file - absolute path.
 * @returns parsed state; an unreadable file yields empty state.
 */
export function loadState(file) {
    try {
        return parseState(readFileSync(file, 'utf8'));
    }
    catch {
        return emptyState();
    }
}
/**
 * Persist the state atomically.
 * @param file - absolute path.
 * @param state - document to write.
 * @returns a diagnostic message when the write failed, otherwise undefined.
 */
export function saveState(file, state) {
    const trimmed = {
        version: 1,
        plans: state.plans.slice(-LIMITS.plans),
        guards: state.guards.slice(-LIMITS.guards),
        samples: state.samples.slice(-LIMITS.samples),
    };
    const temporary = `${file}.${process.pid}.tmp`;
    try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(temporary, `${JSON.stringify(trimmed, null, 2)}\n`, 'utf8');
        renameSync(temporary, file);
        return undefined;
    }
    catch (error) {
        try {
            unlinkSync(temporary);
        }
        catch {
            // the temporary file may never have been created
        }
        return error instanceof Error ? error.message : String(error);
    }
}
/**
 * Median of a numeric list.
 * @param values - numbers; the list is not mutated.
 * @returns the median, or undefined for an empty list.
 */
export function median(values) {
    if (values.length === 0)
        return undefined;
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? (sorted[middle - 1] + sorted[middle]) / 2
        : sorted[middle];
}
