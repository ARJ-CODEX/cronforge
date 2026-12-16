# Lessons — CronForge

Date: 2026-12-16. Owner: A.R.J.

## Mistakes found and fixed during this build

1. **Destructive-command check missed `rm -rf ~/`.** The first regex required
   whitespace, end-of-string or `*` after `~`, so `rm -rf ~/` and
   `rm -rf /home/user` passed. A unit test caught it. The pattern now covers
   `~/...`, `$HOME/...`, `./` and system roots (`/home`, `/etc`, `/usr`,
   `/var`, `/boot`, `/sys`, `/proc`, `/root`). Lesson: test the exact hostile
   strings, not just the obvious `rm -rf /`.

2. **Next-run search was slow for impossible dates.** February 30 scanned
   about six years of days allocating a `Date` per day; the benchmark took
   15.0–21.4 s for 60,000 calls. Arithmetic day iteration plus a bounded
   parse cache brought it to 1.9–3.0 s on the same contended CPU. Lesson:
   benchmark the pathological input, not only the typical one.

3. **Entrance animation could hide content.** Cards faded in from
   `opacity: 0`; under headless Xvfb the animation never advanced and cards
   stayed invisible (computed opacity 0 in the smoke metrics) even though
   they were in the DOM. Entrance animation is now transform-only, so
   content visibility never depends on animation running. Lesson: never gate
   visibility on an animation completing.

4. **Screenshot capture returned stale/empty frames under Xvfb.** Early
   captures were 0 bytes or showed the loading state while the DOM already
   had 66 cards. Fixed with software rendering in smoke mode, a longer
   settle wait, show/focus and capture retries. Lesson: verify the DOM
   metrics and the pixels separately; either alone can lie.

5. **`/tmp` filled up during parallel builds (ENOSPC).** Test homes and
   Electron temp files landed on a 512 MB tmpfs shared with other work.
   Smoke/build runs now set `TMPDIR` inside the project scratch folder.
   Lesson: on shared builders, keep temp files in the workspace.

6. **A search assertion in the simulation was wrong, not the app.** Searching
   "seeded job 42" also matched the job whose minute field is 42. The check
   now asserts the intended job is in the results. Lesson: multi-word search
   matches across fields by design; write assertions accordingly.

7. **One flaky test run under heavy CPU contention.** A single run reported
   12 failures while neighbouring builds saturated the shared CPU; six
   consecutive reruns and all later runs passed 37/37. Performance guardrail
   thresholds were loosened so contention cannot produce false failures,
   while `tools/benchmark.mjs` records the real numbers.

## Design decisions worth reusing

- Preview plans with expiring single-use tokens: the renderer can only
  confirm a stored payload, execution re-checks a fingerprint of the
  underlying crontab/unit files, and a changed file refuses the write.
- Disabled cron entries are commented with a marker instead of deleted, so
  disable is reversible and visible in the file itself.
- Unmanaged crontab lines (comments, environment assignments, unrecognised
  lines) are preserved verbatim; only the target entry's lines change.
- Fail closed with a plain message when `crontab` or the systemd user
  session is unavailable; timer files are still shown read-only.
- External timers (not in the user unit folder) are listed read-only and
  never edited or deleted.
- DOM/DOW cron semantics follow the standard OR rule and the explanation
  says so explicitly, because it surprises people.
