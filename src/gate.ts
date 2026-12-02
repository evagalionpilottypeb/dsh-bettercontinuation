/**
 * The blocking gate.
 *
 * A gate holds the current turn open by running a small Python script that
 * sleeps until the deadline while polling the watched file — the pattern that
 * actually works in practice: a foreground shell `Start-Sleep` is promoted to a
 * background job when it hits its timeout, and then nothing checks it, whereas
 * this script exits on its own with a verdict.
 *
 * The script reports one line on stdout:
 *   BC_DONE:timeout | BC_DONE:size | BC_DONE:match | BC_DONE:stall
 *
 * A long ETA is not a problem for it: the process sleeps quietly for as long as
 * the deadline requires, which costs no tokens and no model turns, and it is
 * killed by the host hard-stop if it ever fails to wake.
 *
 * When no Python interpreter is available the gate degrades to an in-process
 * timer, which still holds the turn but cannot watch the file while sleeping.
 *
 * @module dsh-bettercontinuation/gate
 */

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** What the script watches while it sleeps. */
export type GateMode = 'time' | 'file' | 'match'

/** One blocking request. */
export interface GateRequest {
  /** Wall-clock instant the script must stop waiting at. */
  readonly deadline: number
  readonly mode: GateMode
  readonly file?: string
  readonly targetBytes?: number
  readonly match?: string
  /** Stop early when the observed size has not moved for this long; 0 disables. */
  readonly stallMs: number
}

/** Why the gate returned. */
export type GateReason = 'timeout' | 'size' | 'match' | 'stall' | 'cancelled' | 'error'

/** Gate result. */
export interface GateResult {
  readonly reason: GateReason
  readonly durationMs: number
  readonly via: 'python' | 'host'
  readonly output?: string
}

/** The injectable gate contract, so tests never spawn a process. */
export type GateRunner = (request: GateRequest, signal?: AbortSignal) => Promise<GateResult>

const SCRIPT = `import os, re, sys, time

def main():
    mode = sys.argv[1]
    deadline = float(sys.argv[2])
    path = sys.argv[3]
    target = float(sys.argv[4])
    pattern = sys.argv[5]
    stall = float(sys.argv[6])
    last_size = -1
    last_change = time.time()

    def finish(reason):
        sys.stdout.write('BC_DONE:' + reason + '\\n')
        sys.stdout.flush()
        return 0

    while True:
        now = time.time()
        if mode == 'file' and path:
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            if target > 0 and size >= target:
                return finish('size')
            if size != last_size:
                last_size = size
                last_change = now
        elif mode == 'match' and path:
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            if size != last_size:
                last_size = size
                last_change = now
            try:
                with open(path, 'rb') as handle:
                    handle.seek(0, os.SEEK_END)
                    length = handle.tell()
                    handle.seek(max(0, length - 65536))
                    data = handle.read().decode('utf-8', 'ignore')
            except OSError:
                data = ''
            if pattern and re.search(pattern, data):
                return finish('match')
        if stall > 0 and now - last_change >= stall:
            return finish('stall')
        if now >= deadline:
            return finish('timeout')
        time.sleep(min(1.0, max(0.05, deadline - now)))

sys.exit(main())
`

let interpreter: string | undefined | null
let scriptPath: string | undefined

/** Detect a usable Python interpreter once per process. */
function detectInterpreter(): string | undefined {
  if (interpreter !== undefined) return interpreter ?? undefined
  for (const candidate of ['python', 'python3', 'py']) {
    try {
      const probe = spawnSync(candidate, ['-c', 'import sys'], { timeout: 5_000, windowsHide: true })
      if (probe.status === 0) {
        interpreter = candidate
        return candidate
      }
    } catch {
      // try the next candidate
    }
  }
  interpreter = null
  return undefined
}

/** Write the wait script once per process. */
function ensureScript(): string {
  if (scriptPath !== undefined) return scriptPath
  const directory = join(tmpdir(), 'dsh-bettercontinuation')
  mkdirSync(directory, { recursive: true })
  const file = join(directory, `wait-${process.pid}.py`)
  writeFileSync(file, SCRIPT, 'utf8')
  scriptPath = file
  return file
}

/** Map one script line to a gate reason. */
function reasonOf(output: string): GateReason {
  const match = /BC_DONE:(timeout|size|match|stall)/.exec(output)
  return (match?.[1] as GateReason | undefined) ?? 'timeout'
}

/** Block on an in-process timer when no interpreter exists. */
async function hostGate(request: GateRequest, signal?: AbortSignal): Promise<GateResult> {
  const startedAt = Date.now()
  const delay = Math.max(0, request.deadline - startedAt)
  const completed = await new Promise<boolean>((resolve) => {
    if (signal?.aborted === true) {
      resolve(false)
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve(true)
    }, delay)
    const onAbort = (): void => {
      cleanup()
      resolve(false)
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  return {
    reason: completed ? 'timeout' : 'cancelled',
    durationMs: Date.now() - startedAt,
    via: 'host',
  }
}

/**
 * Run one blocking gate.
 *
 * @param request - what to watch and when to stop.
 * @param signal - cancellation of the wait itself; kills the script.
 * @returns the reason the gate returned, and how it ran.
 */
export async function runGate(request: GateRequest, signal?: AbortSignal): Promise<GateResult> {
  const binary = detectInterpreter()
  if (binary === undefined) return hostGate(request, signal)
  const script = ensureScript()
  const startedAt = Date.now()
  const args = [
    script,
    request.mode,
    // Python compares against time.time(), which is seconds since the epoch.
    String(request.deadline / 1_000),
    request.file ?? '',
    String(request.targetBytes ?? 0),
    request.match ?? '',
    String(request.stallMs / 1_000),
  ]

  return await new Promise<GateResult>((resolve) => {
    let settled = false
    let output = ''
    const child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const finish = (reason: GateReason): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ reason, durationMs: Date.now() - startedAt, via: 'python', ...(output === '' ? {} : { output }) })
    }
    const hardStop = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // the process may already be gone
      }
      finish('timeout')
    }, Math.max(1_000, request.deadline - startedAt + 15_000))
    const onAbort = (): void => {
      try {
        child.kill()
      } catch {
        // the process may already be gone
      }
      finish('cancelled')
    }
    const cleanup = (): void => {
      clearTimeout(hardStop)
      signal?.removeEventListener('abort', onAbort)
    }
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8')
    })
    child.on('error', () => finish('error'))
    child.on('close', () => finish(reasonOf(output)))
  })
}

/** Remove the generated script (best effort, used by tests). */
export function cleanupGateScript(): void {
  if (scriptPath === undefined) return
  try {
    unlinkSync(scriptPath)
  } catch {
    // already gone
  }
  scriptPath = undefined
}
