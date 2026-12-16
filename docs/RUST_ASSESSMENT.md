# Rust Assessment — CronForge

Date: 2026-12-16. Owner: A.R.J.

## Candidate workload

The only compute-shaped work in CronForge is cron parsing, plain-English
explanation, next-run calculation, crontab parsing and search filtering.
Everything else is a small number of `crontab` / `systemctl` / `journalctl`
process calls and file writes in the user's own folders, where process and
I/O cost dominate and language choice cannot help.

## Measurement

`node tools/benchmark.mjs`, three runs each, on the build VM (shared CPU, so
absolute numbers are pessimistic):

| Workload | Run 1 | Run 2 | Run 3 | Per call |
| --- | ---: | ---: | ---: | ---: |
| nextCronRun, 60,000 calls (6 expressions incl. Feb 29 and impossible Feb 30) | 3,012.9 ms | 2,496.2 ms | 1,919.4 ms | about 32–50 µs |
| explainCron, 60,000 calls | 292.3 ms | 112.9 ms | 90.1 ms | about 1.5–5 µs |
| parseCrontab, 2,000 entries with explanations and next runs, 20 iterations | 795.7 ms | 619.5 ms | 680.0 ms | about 31–40 ms per full parse |
| filterSchedules, 2,000 entries, 1,000 iterations | 4,159.2 ms | 2,577.0 ms | 2,331.7 ms | about 2.3–4.2 ms |

A realistic user has tens of schedules, refreshed on demand. Even a
2,000-entry crontab parses with explanations and next runs in roughly
31–40 ms on a contended shared CPU — inside one frame budget at desktop
refresh rates for a manual refresh, and the list itself is the bottleneck
after that, not arithmetic.

Two JavaScript optimisations were made from this measurement instead of
adding a native component: arithmetic day iteration in next-run search (no
`Date` allocation per day, which mattered for impossible dates such as
February 30) and a bounded parse cache. Before them the same next-run
benchmark took 15.0–21.4 s; after, 1.9–3.0 s.

## Decision

No Rust component is shipped. Reasons, in order:

1. The measured JavaScript cost is microseconds per schedule; a native
   helper would pay process spawn and IPC serialisation on every refresh,
   which exceeds the entire compute it would replace.
2. No Rust toolchain (`rustc`/`cargo`) is available in the build VM, so a
   Rust binary could not be compiled or tested here; shipping an untested
   native binary would violate the measure-and-test-first rule.
3. The safety-critical paths (preview plans, backups, argument-array
   process execution) benefit from staying in one audited implementation.

The JavaScript implementation in `core.js` is therefore both the primary
implementation and the fallback; there is no native code to fall back from.
Revisit only if profiling on a real desktop shows schedule parsing as a
measured bottleneck.
