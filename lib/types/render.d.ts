/**
 * Model-facing text for snapshots, wait outcomes and guard wake-ups.
 *
 * Kept separate from the engine so the wording can be reviewed without reading
 * the scheduling logic, and so tests can assert on it.
 *
 * @module dsh-bettercontinuation/render
 */
import type { Snapshot } from './watch.ts';
/** Human byte size with one decimal. */
export declare function formatBytes(bytes: number): string;
/** Truncate long caller or tool text. */
export declare function truncate(text: string, limit: number): string;
/**
 * Render one observation as a compact block the model can act on.
 * @param snapshot - observation to render.
 * @param maxJobs - jobs listed in full; the rest are summarized.
 * @returns a plain-text block.
 */
export declare function renderSnapshot(snapshot: Snapshot, maxJobs?: number): string;
/**
 * Render the message delivered by the end-of-turn guard.
 * @param header - one line describing the wake-up.
 * @param note - what the caller asked to wait for.
 * @param snapshot - the observation at wake-up time.
 * @param instruction - what the model should do next.
 * @returns a user-role message body.
 */
export declare function renderGuardMessage(header: string, note: string, snapshot: Snapshot, instruction: string): string;
