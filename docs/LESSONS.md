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

## Self bug-hunt before reviewer (2026-12-25)

Verified against source with probes, fixed with regression tests in
`tests/self-hunt-2026-12-25.test.mjs` (66/66 total):

- **Silent truncation:** `proc.js` capped output with no flag, so a
  >2 MB crontab would be treated as its prefix and the next install
  would delete the rest. Truncation is now reported and crontab reads
  fail closed. Per-chunk Buffer coercion also corrupted multi-byte
  characters split at pipe boundaries; output now uses a StringDecoder.
- **Pipe-closed grandchild orphan:** a helper backgrounding a process
  that closed stdout/stderr survived settle. The process group is now
  killed on settle (user cron run-now is the explicit exception, as
  cron itself leaves background processes).
- **False status claims:** absent `Persistent=` read as true (systemd
  default is false), `static` timers and all external timers claimed
  ENABLED, and timers claimed DISABLED when systemd was down. Unknown
  is now shown as unknown in badges, counts and filters.
- **OnCalendar validation gaps:** `*-13-40`, `*-02-30`, `Fri..Mon` and
  `*/0` steps passed validation and would fail at enable time after
  files were written; `Mon..Fri` explained as "every Monday" and had
  no computed next run. All fixed; invalid hand-written steps yield
  "unknown", never throw.
- **Partial-write orphans:** timer create/import wrote `.timer` then
  `.service` with no rollback, and an import failure aborted after the
  crontab and earlier timers had changed. Pairs now roll back, import
  continues past one bad timer and discloses the partial result, and
  daemon-reload runs before enable. Export-to-file and backups are
  atomic with read-back verification.
- **Export/import round-trip:** hand-written entries validation refuses
  made the whole backup unimportable. They are now listed under
  `skipped` with reasons; duplicate cron entries inside a backup no
  longer install twice.
- **Renderer races:** editor dirty listeners accumulated on the
  persistent modal root with stale closures; explain/log/refresh
  answers could land on a changed editor/view; confirm could be
  cancelled mid-write and reopen the editor over a succeeding change;
  re-renders wiped import/export/license/log input. All guarded with
  sequence checks, single handlers, an executing lock and state-held
  input. Inline `style.cssText` (CSP-refused) moved to classes.
- **Main-process guards:** IPC had no sender check and navigation
  allowed any `file://` page to inherit the preload bridge. Both now
  require the app's own window and exact index URL. `timer-run` also
  accepted arbitrary unit names; it now requires a user-folder timer.
- **Bounds:** pending preview plans capped at 20, unit files capped at
  256 KB (unreadable timers shown, never silently skipped/overwritten),
  is-enabled concurrency bounded, lockfile + CI added (`npm ci`).
- February 29 next-run search extended to 12 years (2096 -> 2104).

## Second self bug-hunt (2026-12-25, after DO NOT SEND with no detail)

Variant patterns probed against the pre-fix source, fixed with
regressions in `tests/self-hunt2-2026-12-25.test.mjs`:

- **Cron day-rule star flag:** `restricted = text !== '*'` treated
  `*/2`/`*/1` day fields as restricted, so explanations and next-run
  used OR where cronie (DOM_STAR/DOW_STAR from the first character)
  requires AND. `0 0 */2 * 1` promised odd days or Mondays instead of
  odd Mondays. Single-value steps (`2/5`, refused by cronie) were
  accepted and oversized steps (`*/100`, accepted) refused; the
  internal OnCalendar step translation depended on the old form and
  was rewritten to a range step.
- **Toggle rewrote the command:** disabling rebuilt the line from
  parsed fields, collapsing spacing inside quoted commands, and every
  mutation collapsed unrelated blank-line runs. Toggle now only
  adds/removes the marker on the exact line; command parsing keeps
  the verbatim substring.
- **OnCalendar variants:** spaces around date dashes bypassed the
  range checks (`* - 13 - 40`), oversized component steps (`*:*/99`)
  passed, and seconds were dropped from explanations and next runs
  (`02:30:45` shown/scheduled as `02:30:00`).
- **Systemd specifiers/wrappers:** `%h`-style specifiers in
  description/program/working-folder silently expanded; `env bash -c`
  and `python3 -c` bypassed the shell ban; `rm -rf -- /` and long-flag
  forms bypassed the destructive check.
- **Round-trip state loss:** export did not record timer enabled
  state or RandomizedDelaySec, so a disabled timer came back enabled;
  editing a hand-written timer silently dropped extra directives (a
  second OnCalendar, Environment=, a different Unit=). Enabled state
  and delay now round-trip; extra directives refuse edit and are
  skipped-with-reason on export. Import also re-checks timer
  existence at execute time (preview-to-confirm overwrite race).
- **False claims:** timer delete claimed "disabled and deleted" even
  when disable failed; toggle failures hid half-success; cards said
  "No next run" for timer forms systemd schedules, and showed a firm
  next run while status was unknown; an unreadable paired .service
  read as missing; a unit-folder read error read as "no timers";
  >1000 timer files were silently omitted from counts. All disclosed.
- **Renderer races:** double-clicking an action started two plans and
  the second preview orphaned the first promise; export/import file
  dialogs could stack. Both guarded. Cron run-now now runs in the
  home folder like cron instead of the app's working directory.

## Third self bug-hunt (2026-12-25, fresh2 DO NOT SEND)

Regressions in `tests/self-hunt3-2026-12-25.test.mjs`:

- **step=0:** cron and OnCalendar validation already refused `*/0` in
  every position (verified by probe), but a hand-written invalid
  OnCalendar already in a unit file was still explained as a real
  schedule ("every 0 minutes", "every Monday at 25:99"). Explanations
  now range-check and fall back to the honest generic wording.
- **% in cron commands:** an unescaped `%` was accepted and would be
  rewritten by cron into a newline plus stdin, so the scheduled
  command differed from the one previewed. It is now refused with the
  `\%` escape named (editor hint, guide and README say the same);
  existing entries with `%` are preserved, disclosed, and skipped
  with a reason on export instead of restored wrong.
- **Invalid lines silently omitted:** invalid/unrecognized crontab
  lines and environment assignments (`PATH=`, ...) survived mutations
  verbatim but were invisible in the list and absent from backups
  without a word. They are now counted and disclosed in a banner and
  listed under `skipped` in exports (line number/variable name only,
  never raw text, which may hold a secret). Orphan CronForge name
  comments could rename the next entry after a delete; contiguous
  name comments are now removed with their entry. Toggle preserves
  leading whitespace exactly and trailing blank lines survive.
- **Ownership/permissions:** unit files were read through symlinks
  (saving would replace the link) and other-owned or world-writable
  unit files/folders were trusted. They are now shown unreadable or
  refused; the backup folder is tightened to 0700; the crontab
  install temp file is verified (regular, own uid, 0600, exact size)
  before `crontab` reads it.
- **PATH trust:** helpers were spawned by bare name from the inherited
  PATH, so a planted `crontab` in a user-writable PATH entry would
  receive the whole crontab. Helpers now resolve only from
  root-owned, non-group/world-writable locations, run with a fixed
  PATH and no loader-injection variables, and fail closed otherwise.
  Cron run-now uses cron's minimal environment (`PATH=/usr/bin:/bin`)
  instead of the desktop session's, so it cannot falsely look healthy.
- **Adjacent:** listed cron entries capped at 5,000 with the remainder
  disclosed (counts stay total, mutations preserve every line);
  timer toggle verifies the resulting enabled state instead of
  trusting the exit code; an indeterminate `is-active` on update is
  disclosed instead of read as inactive; backup-file import reads
  with a hard byte cap instead of trusting the earlier stat.
