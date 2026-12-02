# Better continuation

DeepSeek Harness ends a turn when the model stops calling tools. That is fine
until the model says "the download should be done at 22:40" — at 22:40 nothing
happens, because nothing holds the turn and nothing wakes the session.

This plugin makes the promised time executable, and keeps the turn alive
afterwards.

## What it adds

- **`continuation_wait`** — holds the current turn until the work finishes, fails,
  stalls, or its budget runs out (up to three hours in one call), by running a
  Python script that sleeps to the deadline and polls the watched file every
  second. It returns early when the file reaches its target size, when a regex
  appears in its tail, or when progress freezes. A script exit does not hand the
  turn back: the plugin re-observes, extends the hold when the observed rate says
  the work will finish inside the budget, and tolerates one frozen window before
  reporting a stall. The answer is a snapshot: job status and last output line,
  file size and percentage, observed rate and the completion time it implies, and
  how far the declared ETA was off.
- **`continuation_check`** — the same snapshot without blocking.
- **`continuation_plan`** — a small registry for the promise itself: ETA,
  completion criteria, total budget, cancel, and calibration statistics.
- **End-of-turn guard** — when a turn still stops with live background jobs and
  nothing watching them, the plugin arms a persisted wake-up and resumes the
  session at that time with a snapshot and an instruction.

## Why the turn is not ended

Sleeping in a child process costs no tokens and no model turns, so one call can
cover a whole session of work. The plugin only hands the turn back when a
decision is genuinely needed: the work finished (so the model continues in the
same turn), it failed, it stalled past the grace window, the budget is spent,
quiet hours block progress, or the wait was cancelled.

## Why not `Start-Sleep`

A foreground shell command that reaches its timeout is promoted to a background
job; after the promotion nothing owns the wait and no one checks it. The sleep
has to live somewhere that survives as the turn's own work — which is what the
gate script does, and why it can also watch the file while it sleeps.

## Configuration that matters

- `quietHours: '23:55-07:30'` — no wake-ups while the network or the operator is
  asleep; a wait that would land inside the window is deferred and says so.
- `maxWaitMinutes: 180` — how long one call may hold the turn.
- `stallMinutes: 5` plus `stallGrace: 1` — a frozen metric ends the wait only
  after it has been given a second window.

## Limits worth knowing

- Without a Python interpreter the gate degrades to an in-process timer: the turn
  is still held, but the file cannot be watched while sleeping.
- Job-only watches are re-read every `sliceMinutes`; pass `file` for
  second-level detection.
- The guard spends model turns. It is a safety net, not the main path.
