# Changelog

## 1.0.14 — 2026-12-29

- Fixed Linux `.deb` install permissions: installed directories are now 755, files 644 and executables 755, so normal (non-root) users can launch CronForge without "Permission denied".

## 1.0.13

- The recursive-deletion guard tokenises shell operators glued to words, so `rm -rf /;…`, `true&&rm -rf /`, `(rm -rf /)`, `$(rm -rf /)`, `rm${IFS}-rf${IFS}/` and brace-expanded targets are refused while local folders such as `./build` stay allowed.
- Timezone timer runs on DST-transition days no longer block the calendar (cached offset segments, arithmetic conversion): a nonexistent spring-forward time is skipped and an ambiguous fall-back time elapses once at its first occurrence, matching systemd.
- Existing schedules, settings and user data are preserved.

## 1.0.12

- Dense per-second timers no longer freeze the 30-day calendar or next-run computation (direct capped generation, binary-searched times, one timezone offset lookup per day).
- Schedule explanations name restricted hours instead of claiming every minute/second all day.
- The lock/notification wrapper scan sees # comments nested inside arithmetic expansions such as `$(( $(echo hi # note) + 1 ))`.
- The recursive-deletion guard covers bypass spellings (`--no-preserve-root`, `${HOME}`, `//`, `..`, `*`) while allowing local build folders such as `./build`.
- Unknown unit-file sections, pre-section directives and line continuations are reported instead of being silently dropped by an edit.
- Exit cleanup treats signal-killed children as exited and keeps true survivors tracked for the quit sweep.
- Existing schedules, settings and user data are preserved.

## 1.0.11

- Wildcard-year weekday timer dates (`Fri *-01-01`, `Mon *-02-29`, last-day forms) are checked over the full 400-year Gregorian cycle instead of one fixed year, and next-run computation searches the same cycle, so real schedules whose next run is decades away are accepted and shown correctly; dates that can never occur (February 30) are still refused.
- The lock/notification wrapper comment scan handles nested backtick substitutions at any depth; a real # comment inside them is still refused.
- Existing schedules, settings and user data are preserved.

## 1.0.10

- More systemd calendar forms verified against systemd-analyze: stepped last-day dates (`*-*~3/2`, `*-*~1..7/2`), fractional seconds with more than six digits,; a hand-written timer whose date can never occur is explained honestly as never running.
- The lock/notification wrapper comment scan understands backtick escapes: a # inside `\"...\"` or `\'...\'` within backticks is literal and no longer falsely refused, and backticks inside `${...}` / `$((...))` are scanned as command contexts.
- Health-view day grid styling restored (a truncated CSS rule swallowed it), and primary/gold/discard button gradients meet WCAG AA contrast across the whole gradient.
- Electron updated from end-of-life 35 to 45.
- Existing schedules, settings and user data are preserved.

## 1.0.9

- Valid systemd calendar forms are accepted and computed exactly: a timezone suffix (`*-*-* 02:00 Asia/Tehran`, `daily UTC`), fractional seconds (`02:00:00.500`) and last-day-of-month dates (`*-*~1`, `*-*~1,7`), verified against systemd-analyze.
- Calendar years beyond 2199 are refused before any file is written, matching systemd's own limit.
- A timer whose enabled status was unknown in a backup is restored not enabled instead of being silently switched on, and the preview says so.
- Primary button gradient darkened to WCAG AA contrast.
- Existing schedules, settings and user data are preserved.

## 1.0.8

- Timer schedules systemd itself rejects are refused before any file is written: a step needs an explicit starting value (`0/2`, not `*/2`) and base+step must stay inside its range (`21/2` hours, not `23/2`), verified against systemd-analyze. A hand-written timer with such a schedule is flagged in the health check instead of being explained as a real schedule.
- Stepped, listed and ranged date components (`*-*-1/2`, `*-1/2-*`, `*-*-1,15`, `*-*-* 09..17:00:00`) get exact explanations, next runs and calendar counting.
- The lock/notification wrapper comment scan understands shell quoting and expansion contexts: a # comment after an ANSI-C quote or inside `$(...)` (including inside double quotes) is refused instead of breaking the job, a literal # inside `${...}` is no longer falsely refused, and an unfinished quote or expansion is refused for wrapping.
- The health check discloses an incomplete set: schedules beyond the listing caps or managed outside the user unit folder are named as not counted in the calendar, collisions or score.
- Existing schedules, settings and user data are preserved.

## 1.0.7

- Cron failure-notification wrapper points notify-send at the user session bus (cron's minimal environment has none) and re-exits the job's real exit code instead of flattening every failure to 1; existing 1.0.6 wrappers are still recognised and upgraded on next save.
- A # comment directly after an operator (`echo hi;# note`) is refused for wrapping instead of commenting out the wrapper and breaking the job with a shell syntax error.
- The 30-day calendar window is exactly the 30 calendar days shown, so run totals, day cards and collision minutes agree.
- Timer schedules with stepped or starred time components (`*:00/30:00`, `*-*-* *:15:00`, `*-*-* 9/2:00:00`) get exact explanations, next runs and calendar counting; an invalid trailing form is no longer explained as a real schedule.
- Health check flags a missing paired service file, a service with no program, and a timer with no calendar schedule; unit names CronForge cannot manage are shown read-only.
- Compound randomized delays (`1h 30min`) are read correctly; sub-second delays and invalid Persistent values are refused for editing instead of being silently rewritten.
- Backups disclose timers beyond the 1,000-file listing cap, external timers, disabled environment assignments and duplicate assignments; a wrapped command up to 2,400 characters stays exportable.
- A timers-only backup imports even when the crontab command is missing, with the skipped cron part disclosed in the preview; the crontab is not touched.
- Timer enable/disable and create verify the resulting systemd state instead of trusting the exit code alone.
- Schedule and environment lists render at most 200 cards with the remainder disclosed, so a huge crontab cannot hang the window.
- Existing schedules, settings and user data are preserved.

## 1.0.6

- Health view: next-30-days calendar with same-minute collision detection and a scored schedule health check with a fix for every finding; counting caps and uncounted schedules are disclosed.
- Missed-run and failure awareness: Persistent catch-up warnings, last-run success/failure from systemd on timer cards, and optional desktop failure notifications for cron jobs and timers that work while CronForge is closed (refused when /usr/bin/notify-send is missing).
- Environment editor for crontab assignments with exact previews and reach counts, per-timer Environment= fields, and an allowlist so backups never copy a possible secret value.
- Overlap lock for cron jobs (visible /usr/bin/flock wrapper), editable randomized delay per timer, and locked-backup, failure-alert and catch-up templates.
- Existing schedules, settings and user data are preserved.

## 1.0.5

- Removed the credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar.
- Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.4 — 2026-12-26

- Updated the A.R.J link icons in the menu (GitHub, apps home, and donate), with the apps-home icon showing the complete A/J mark inside its circle.
- Existing settings and user data are preserved.

## 1.0.3 — 2026-12-26

- Invalid systemd calendar expressions and invalid cron steps are refused with a clear explanation instead of being shown as real schedules.
- Unescaped % in cron commands is refused by name; existing entries with % are preserved and disclosed on export.
- Environment and unrecognized crontab lines are preserved untouched and disclosed; toggle and delete keep surrounding comments and formatting exactly.
- Unit files, backups, and crontab installation are guarded against symlinks, other owners, and unsafe permissions, with full read-back verification and rollback on partial failure.

## 1.0.2 — 2026-12-18

- Scrollability fix (2026-12-18 audit): the fixed-height navigation
  drawer now scrolls internally (`overflow-y:auto`), so navigation
  items below the window height are reachable at short window heights
  and larger font sizes instead of being clipped with no scroller.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.1

- Back law: closing the CronForge window now asks Stay / Exit first, with
  stronger wording when unsaved changes or a running operation would be
  lost. Internal Back/navigation stays immediate unless unsaved data or a
  running operation is at stake, then it asks with clear options.
- Confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data/config preserved.
- Similar-bugs audit fixes (process-group kill, CSP-safe styles,
  canonical path guards, full read-back verification where applicable).
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

- Permanent-test audit: execute takes a synchronous claim before token consumption, closing the crontab fingerprint race, and run-now output truncation is noted.

## 1.0.0 — 2026-12-16

- First release of CronForge (FORGE brand).
- Manage user crontab entries and systemd user timers: create, edit, enable, disable, delete.
- Templates for daily backup, weekly cleanup, hourly check and custom schedules.
- Plain-English explanations and next-run calculation for cron and common systemd calendar schedules.
- Exact confirmation previews with expiring single-use tokens, automatic backups before every change, and refusal when data changed after the preview.
- Command validation and shell-injection defence in structured fields.
- Run now with confirmation, journal log view for timers, honest cron log guidance.
- JSON backup export/import with validation and duplicate skipping.
- Search, filters, empty states, reduced-motion support, fully offline.
- Native Linux x86_64 AppImage and .deb packages, unsigned, with SHA256 checksums.
