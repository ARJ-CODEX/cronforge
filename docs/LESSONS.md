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

## Back law (2026-12-17)

- **Lesson:** CronForge closed its window with no Stay/Exit question, so a stray
  close could discard unsaved work or stop a running operation silently, and
  child-process cleanup on quit was fire-and-forget.
- **Fix:** the main process intercepts window `close` (`back-law.js`),
  asks Stay / Exit (stronger wording when the renderer reports unsaved
  changes or running work, or the main process knows work is running), and
  after a confirmed Exit runs cleanup and awaits it (SIGTERM, bounded wait,
  then SIGKILL for survivors) so no zombie/orphaned processes remain.
  Internal Back/navigation is immediate unless unsaved data or a running
  operation would be lost. Smoke/simulation runs bypass the prompt.
- **Reuse:** keep the renderer dirty/running report honest whenever a new
  editor or long operation is added, and cover the guard with
  `tests/back-law.test.mjs`.

## Similar-bugs audit (2026-12-17, GameBoostForge patterns)

- **Spawn hang / orphaned grandchildren (present, fixed):** `run()` settled
  only on `close`, killed only the direct child, and the quit-path SIGKILL
  escalation was an `unref()`ed timer that could silently never fire.
  Fix: `proc.js` process-group spawn/kill, settle on `exit` after a drain
  grace, group SIGKILL on quit. Real-grandchild regression tests added.
- **CSP inline styles (present, fixed):** six `style="..."` attributes in
  `app.js` were silently refused by `style-src 'self'`. Moved to stylesheet
  classes; CSP not weakened. Static test forbids style attributes.
- **Path guard (present, fixed):** a symlinked `~/.config/systemd/user` (or
  backup folder) redirected timer writes/deletes outside the allowed root.
  Fix: create, `realpath`, require the exact expected directory, re-check
  before every write/delete.
- **Read-back verification (present, fixed):** crontab installs and timer
  pairs were never read back, and imported timers' enable results were
  ignored. Fix: verify the complete crontab text, both unit files, and
  every imported timer pair plus its enable result; failures are reported,
  never silent.
- **Absent / not applicable:** pending-record overwrite (backups use unique
  random names, plans are random single-use tokens, writes are atomic
  rename), auto-restore timer (none).

## Visual overflow audit (2026-12-17)
- **Bugs:** an 8-digit stat count overflowed its stat card at 800px, and
  the log-timer `<select>` sized itself to its longest option (a long
  timer name) and overflowed the viewport at 800/1024px.
- **Fix:** `.stat{min-width:0}`, stat numbers `overflow-wrap:anywhere` +
  tabular + `clamp()` size, `.toolbar>*{min-width:0}`,
  `.log-timer-select{min-width:0;max-width:100%}`. Regression harness:
  `tools/ui-overflow.js` + `tools/ui-overflow-stub.js` (hostile long
  names/commands/paths, huge counts), every view incl. editor/confirm
  modals at 800x600/1024x768/1280x800 plus 22px root font; failure
  screenshots under `desktop-overflow-audit-2026-12-17-shots/cronforge/`.

## Permanent-test audit (2026-12-17, group C)

- **Fingerprint race:** two plans previewed against the same crontab
  could both pass the fingerprint check before either installed, then
  overwrite each other. Fix: synchronous main-process execute claim
  taken before the token is consumed; a refused plan keeps its token
  (real concurrency regression test with a slow fake crontab install).
  Run-now output cap (20000 chars) now appends a truncation note.
