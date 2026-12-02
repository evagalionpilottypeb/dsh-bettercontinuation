# Changelog

## 0.1.0 — 2026-12-02

Initial release.

### Added

- `continuation_wait`: holds the current turn until the work finishes, fails,
  stalls, or its budget runs out, by running a Python sleep script as a foreground
  child process. The script polls the watched file while it sleeps and exits early
  on `target_bytes`, a `match` regex, a stall, or the deadline; the host re-observes
  as soon as it exits.
- **The wait does not hand the turn back on a script exit.** It extends the hold
  when the observed rate proves the work finishes inside the budget, gives one
  frozen window as stall grace, and only returns on: done, failed, stall past
  grace, budget spent, quiet hours, cancellation, or a gate failure. A `done`
  result instructs the model to continue in the same turn.
- `continuation_check`: instantaneous job/file/progress snapshot.
- `continuation_plan`: plan registry (`set` / `list` / `cancel` / `stats`).
- End-of-turn guard: a turn that stops with live background jobs and nothing
  watching gets a persisted wake-up (`followup` with a snapshot and instruction),
  re-armed with backoff and retired when the work settles or stalls.
- ETA calibration: declared-versus-actual samples with a median correction factor.
- Quiet hours: waits and wake-ups inside a local-time window are deferred to the
  window end and reported as such.
- A just-passed clock ETA is treated as overdue, not as tomorrow's deadline.
- A wait that declares neither an ETA nor a completion criterion holds only a short default (defaultEtaMinutes, 10) instead of the whole budget.
- A watched file that never appears ends the wait after `missingFileMinutes` (2)
  with a `stalled` verdict instead of spending the budget on a missing path.
- The plan check budget comes from `maxChecks` instead of being derived from
  `max_minutes`, because one long hold is one check now.
- Default hold of three hours (`maxWaitMinutes: 180`) — no host-side tool timeout
  applies, because the plugin declares no `timeoutMs`.
- Structural job watching (no hard dependency on `ctx.jobs`), tolerant state file
  under `<DSH_HOME>/data/dsh-bettercontinuation/state.json`.
- 45 tests, including real Python gate tests and end-to-end growing-file and log
  runs.

### Notes

- Without a Python interpreter the gate degrades to an in-process timer: the turn
  is still held, but the file cannot be watched while sleeping.
- A shell `Start-Sleep` is not a substitute: a foreground command is promoted to a
  background job at its timeout, after which nothing checks it.
