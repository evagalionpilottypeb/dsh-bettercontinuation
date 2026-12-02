# dsh-bettercontinuation

> Turn "I'll check back at 22:40" into something that actually happens — and keep working once it does.

A DeepSeek Harness plugin for **deadline-driven continuation inside the turn**. After the model announces an ETA, one blocking call holds the turn until the work really finishes (up to three hours), costing no tokens and no turns; when the script exits, the plugin snapshots the state and the model keeps working **in the same turn** instead of handing the turn back to wait for a late notification.

```
continuation_wait(note="aria2 download of the dataset", minutes=25, file="D:\\data\\x.tar", target_bytes=8589934592)
   ↓  a Python script sleeps until minute 25, polling the file every second
   ↓  the file reaches 8 GiB first, so it exits early
   ↓  the observed rate says it needs 6 more minutes → extended, the turn is not interrupted
verdict: done — watched file reached its completion criterion
waited: 31m 12s (check 1/200)
next: The work finished inside this turn. Keep working: do the next step of the task now...
```

## The problem

| Symptom | Cause |
|---|---|
| The model says "I'll check in ten minutes", the turn ends, nobody checks | Nothing wakes the session at the ETA |
| `Start-Sleep` in a shell call does not help | A foreground command is promoted to a background job at its timeout, and then nothing watches it |
| Every check costs a model turn; a long job burns dozens of them | The tool returns, so the model must decide again |
| A slow download slips past its ETA silently | Nobody corrects the estimate with the observed rate |
| Nobody notices for a long time, or someone has to babysit | Completion notices only arrive **at completion** |

The answer here: **do not end the turn, do not wait for a notification — sleep in a script that owns the turn, wake up at the deadline, and keep working.**

## How it works

`continuation_wait` does four things:

1. **Writes a gate script** — a Python script (cached per process) parameterized with the mode, deadline, watched file, target size, completion regex and stall threshold.
2. **Blocks the turn in the foreground** — the script runs as a child process, sleeps to the segment deadline, and polls every second for `size` (file reached `target_bytes`), `match` (regex appears in the last 64 KiB), `stall` (the value has not moved for `stallMinutes`), or `timeout` (segment end).
3. **Keeps driving inside the same turn** — a script exit is *not* a hand-back. The plugin re-observes and decides: done/failed ends the wait with a "keep working" verdict; still running with a rate that proves completion inside the budget **extends the hold automatically**; a frozen value gets a grace window (`stallGrace`); only the total budget, quiet hours, a cancellation or a gate failure return the turn.
4. **Reports a snapshot** — job status and last output line, file size and percentage, observed rate and its extrapolated ETA, and how far the declared ETA was off.

Because the sleep lives in a child process, **it costs no tokens and no model turns**, so one call may hold for **three hours** (`maxWaitMinutes`). There is no host-side cap: DSH's timeout policy only enforces a tool's declared `timeoutMs`, and this plugin declares none.

When only background jobs are watched, the script just sleeps and the host re-reads the registry every `sliceMinutes` (5 by default) — still inside one turn.

Without a Python interpreter the plugin falls back to an in-process timer: the turn is still held, but the file cannot be watched while sleeping.

## Tools

| Tool | Purpose |
|---|---|
| `continuation_wait` | Hold the turn until done / failed / stalled / budget / quiet hours / cancelled, then report and keep going. Primary. |
| `continuation_check` | Snapshot now, without blocking. |
| `continuation_plan` | `set` a plan (ETA + criteria + budget), `list`, `cancel`, `stats` for ETA calibration. |

Key parameters: `note`, `minutes` / `until`, `job`, `file` + `target_bytes`, `match`, `success`, `kind`, `max_minutes`.

Verdicts: `done` (keep working in this turn), `failed` (read output, fix or retry), `stalled` (inspect, do not wait), `running` / `eta-reached` (state the new time), `quiet-hours`, `cancelled`.

## Install

```sh
dsh plugin --profile web add https://github.com/evagalionpilottypeb/dsh-bettercontinuation
dsh plugin --profile web add D:\path\to\dsh-bettercontinuation   # local
```

The bundle patch inserts one host row; restart DSH to load it. During development:

```sh
dsh web --patch D:\path\to\dsh-bettercontinuation\cordis.patch.yml
```

## Configuration

```yaml
- insert:
    - id: dsh-bettercontinuation
      name: 'dsh-bettercontinuation'
      config:
        quietHours: '23:55-07:30'
        maxWaitMinutes: 180
```

| Key | Default | Meaning |
|---|---|---|
| `maxWaitMinutes` | `180` | How long one call may hold the turn |
| `segmentMinutes` | `30` | Longest single sleep before re-observing (rate extension, budget checks) |
| `defaultEtaMinutes` | `10` | Hold used when a wait declares neither an ETA nor a completion criterion |
| `pollSeconds` | `2` | Script and host polling cadence |
| `stallMinutes` | `5` | No-movement threshold for a stall |
| `stallGrace` | `1` | Frozen windows tolerated before reporting a stall |
| `missingFileMinutes` | `2` | End the wait when the watched file still does not exist after this long (0 disables) |
| `sliceMinutes` | `5` | Registry re-read interval for job-only watches |
| `quietHours` | off | `HH:MM-HH:MM` local time; waits and wake-ups inside it are deferred |
| `autoGuard` | `true` | Arm a wake-up when a turn stops with live jobs and nothing watching |
| `guardMinutes` | `10` | First delay of that chain |
| `maxGuardChecks` | `6` | Wake-ups one chain may perform |
| `guardBackoff` | `1.4` | Growth factor between them |
| `maxChecks` | `200` | Checks per plan |
| `calibration` | `true` | Record estimate-versus-actual samples |
| `stateFile` | `<DSH_HOME>/data/dsh-bettercontinuation/state.json` | State file override |
| `verbose` | `false` | Diagnostics per gate and wake-up |

## Where the savings come from

| Mechanism | What it saves |
|---|---|
| Up to three hours per call | One model turn per job instead of one per ten minutes |
| The sleep runs in a child process | Zero tokens while waiting |
| Early exit on completion | No empty tail waiting after the file is done |
| Automatic extension from the observed rate | No extra decision when the estimate was short |
| Stall grace before reporting | A network hiccup no longer costs a turn |
| Sliced registry reads for job-only watches | No separate polling job |
| Quiet-hours deferral | No idle wake-ups overnight |
| End-of-turn guard | A forgotten wait is resumed without a human |
| ETA calibration | Fewer "short estimate → timeout → retry" cycles |

One thing the plugin deliberately does **not** do: guess what the next task step is. It guarantees the turn does not end early, the state is accurate, and the next instruction is explicit; the work itself stays with the model in that same turn.

## The end-of-turn guard

`continuation_wait` is the active path; the guard is the safety net. When a turn stops with `running` jobs, no wait or plan in flight, an empty inbox, no subagent session and no quiet hours, the plugin arms a wake-up: at that time it uses `followup` to open a new turn with the snapshot and an instruction. Unfinished work is re-armed with backoff up to `maxGuardChecks`; a settled or stalled job retires the chain. A wake-up costs a model turn, so it is only a net.

## ETA calibration

Finished plans record declared-versus-actual durations; `continuation_plan` with `action=stats` reports the median factor so the next estimate can be corrected instead of guessed.

## Relation to `schedule`

`schedule` owns long-lived reminders; this plugin owns one-off "this should be done at 22:40" checks driven by the model's ETA and the observed rate.

## State

`plans`, `guards` and calibration `samples` live in `<DSH_HOME>/data/dsh-bettercontinuation/state.json`, written atomically and parsed tolerantly: a corrupt file degrades to empty state and never blocks loading.

## Development

The `@deepseek-ai/*` imports are host-provided peers, so a plain `npm install` does not bring them:

```sh
node scripts/link-dsh.mjs E:\deepseek-harness
npm run verify     # typecheck + build + test + package check
```

## Verification

```sh
npm run build      # tsc → lib/
npm test           # 42 tests
```

The suite covers ETA parsing (minutes, `+90m`, clock times, overdue, ISO), quiet windows across midnight, completion/failure/stall judgement, **stall grace**, **rate-based extension**, **budget exhaustion**, the guard chain, plan management, calibration, tolerant state, plus **real Python gate tests** (block to deadline, early exit on size, stall exit, abort kills the process) and **end-to-end** runs over a growing file and a `Download complete` log line.

The bundle patch is also exercised through the real config pipeline:

```sh
dsh --profile web --dump-config --patch ./cordis.patch.yml   # exit 0, the row resolves
```

## Known limitations

- Without Python the gate degrades to a host timer and cannot watch a file while sleeping.
- Job-only watches are noticed within `sliceMinutes`, not instantly; pass `file` for second-level detection.
- Three hours is a cap, not a promise: a host restart drops the in-flight block (guard records persist and fire once).
- The guard spends tokens; it is a net, not the main path.
- `max_minutes` bounds this plugin only; it does not replace a tool's own timeout policy.

## License

MIT
