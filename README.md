# CronForge

CronForge is a friendly scheduler manager for Ubuntu and other Linux desktops. It manages two kinds of schedules for your own user account in one place:

- entries in your personal crontab
- systemd user timers in `~/.config/systemd/user`

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/cronforge

## Features

- View, create, edit, enable, disable and delete cron entries and systemd user timers.
- Templates: daily backup, weekly cleanup, hourly check, a locked backup with no overlap, a failure-alert check, a catch-up daily task, and a custom starting point. A template only fills in the editor.
- Missed-run and failure awareness: systemd Persistent catch-up at next login, last-run success/failure on every timer card, and optional desktop failure notifications that work while CronForge is closed (needs /usr/bin/notify-send from libnotify-bin; enabling is refused when it is missing).
- Health view: a next-30-days calendar for every computable enabled schedule, every same-minute collision minute listed, and a scored schedule health check (failed last runs, never-occurring schedules, missed-run risk, overlap risk, relative programs, duplicates, environment problems) with a fix for each finding. Counting caps and uncounted schedules are disclosed, never silent.
- Environment editor: add, edit and delete crontab assignments (PATH, SHELL, MAILTO, TZ, LANG and more) with exact previews and per-assignment reach counts, plus per-timer Environment= fields. Backups carry only an allowlist of environment names, so a possible secret value is never copied into a backup file.
- Overlap lock for cron jobs: a visible /usr/bin/flock wrapper so a slow run cannot pile up copies of itself; timers already prevent self-overlap. Randomized delay is editable per timer to spread collisions.
- Plain-English schedule explanations and next-run calculation, including aliases such as `@daily` and `@reboot`, month/weekday names, steps, ranges and lists.
- Command validation: structured fields reject shell-injection characters; systemd programs must be absolute paths without shell characters; destructive-looking commands are refused.
- Exact confirmation preview before every write or run: the precise crontab lines or unit files that will change. Confirmations expire after 5 minutes, work once, and are refused if the underlying data changed after the preview.
- Automatic backup of your previous crontab and timer files before every change.
- Run now, with confirmation and captured output for cron commands; timers start through systemd.
- Journal log view for systemd timers. Cron has no standard per-job log, and CronForge says so instead of inventing a history.
- Export and import of schedules as a JSON backup (entries validation cannot restore are listed as skipped inside the backup, with reasons). Import validates every entry, skips duplicates, never overwrites existing schedules, and restores disabled timers as disabled.
- Search and filters by type and status, clear empty states, keyboard-friendly dialogs, reduced-motion support.
- Fully offline. No account, no network, no administrator password.

## Safety

CronForge never edits the system crontab, root jobs or system units. It only touches your own crontab (through the `crontab` command, never with a user switch) and unit files inside your own `~/.config/systemd/user` folder. If `crontab` or a systemd user session is unavailable, the affected actions fail closed with a clear message and nothing is changed. Helpers are run only from trusted root-owned system locations with a fixed PATH, and symlinked, other-owned or world-writable unit files/folders are refused. Invalid or unrecognized crontab lines are preserved verbatim, disclosed in the app, and listed as skipped in backups instead of being silently dropped; environment assignments are shown and editable in the Environment view, and only an allowlist of names is carried in backups; an unescaped `%` in a cron command is refused (escape it as `\%`), because cron would rewrite it into a newline.

Your schedules stay in the standard places, not in a private database, so they keep working if you stop using CronForge.

## Install

Native Linux x86_64 only; there is no web or PWA version.

- `.deb`: install the package from the release with your package manager.
- AppImage: make it executable (`chmod +x CronForge-1.0.14-linux-x86_64.AppImage`) and run it.

Builds are unsigned. Verify the SHA256 checksum from `SHA256SUMS` in the release before installing.

Cron schedules need the `cron` package (the `crontab` command). Timers need a running systemd user session, which is normal on an Ubuntu desktop login.

## Documentation

See [GUIDE.md](GUIDE.md) for the complete user guide. The same guide is available inside the app.

## Pro and sponsor

The free version is complete for managing schedules. A Pro path is prepared as architecture only: no Pro checkout, price, or license activation is active in this release. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## License

Proprietary A.R.J license. See [LICENSE](LICENSE).

## Version 1.0.14 — Linux install permissions fix

The `.deb` now installs with directories 755, files 644 and executables 755, so normal users can launch CronForge without "Permission denied" or manual `chmod`.

## Version 1.0.13 — glued-operator guard and DST timer runs

The recursive-deletion guard now tokenises shell operators glued to words (`rm -rf /;…`, `true&&rm -rf /`, `$(rm -rf /)`), and timezone timer runs on DST-transition days convert arithmetically instead of blocking the calendar: a nonexistent spring-forward time is skipped and an ambiguous fall-back time elapses once at its first occurrence, matching systemd. Existing schedules, settings and user data are preserved.

## Version 1.0.12 — dense calendar, restricted hours and safety guards

Dense per-second timers no longer freeze the 30-day calendar, explanations name restricted hours, the wrapper scan sees comments nested inside arithmetic expansions, the recursive-deletion guard covers ordinary bypass spellings, unknown unit-file sections are reported instead of silently dropped, and exit cleanup tracks signal-killed children correctly. Existing schedules, settings and user data are preserved.

## Version 1.0.11 — weekday calendar dates and nested backticks

Wildcard-year weekday dates such as `Fri *-01-01` and `Mon *-02-29` are accepted and their next runs computed across the full Gregorian cycle (the next Monday February 29 can be decades away), and the wrapper comment scan handles nested backtick substitutions. Existing schedules, settings and user data are preserved.

## Version 1.0.10 — calendar forms, backtick scan, contrast and Electron update

Stepped last-day dates and long fractional seconds match systemd-analyze, and never-occurring hand-written dates are explained as never running; the wrapper scan understands backtick escapes; the health day grid and button contrast are fixed; Electron 45 replaces end-of-life 35. Existing schedules, settings and user data are preserved.

## Version 1.0.9 — calendar form and restore honesty fixes

Valid systemd calendar forms (timezone suffix, fractional seconds, last-day-of-month `*-*~1`) are accepted with exact next runs, years beyond systemd's 2199 limit are refused, a backup timer with unknown enabled status is restored not enabled instead of being silently switched on, and the primary button meets WCAG AA contrast. Existing schedules, settings and user data are preserved.

## Version 1.0.8 — schedule syntax and wrapper honesty fixes

Timer schedules systemd itself rejects (a `*/2` step with no starting value, or `23/2` hours) are refused before any file is written, stepped/listed/ranged date components get exact next runs and calendar counting, the lock/notification wrapper scan understands shell quoting contexts so a real # comment can no longer break a wrapped job, and the health check discloses when its set is incomplete. Existing schedules, settings and user data are preserved; nothing changes until you review an exact preview and confirm. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.7 — failure alerts, calendar and backup honesty fixes

Cron failure notifications now reach the desktop session bus from cron's minimal environment and preserve the job's real exit code; a # comment directly after an operator can no longer break a lock/notification wrapper. The 30-day calendar counts exactly the days it shows, timer schedules such as `*-*-* *:15:00` and `*:00/30:00` get exact next runs and calendar counting, and the health check now flags a missing service file, program or calendar schedule. Backups disclose timers beyond the listing cap and external timers instead of omitting them, a timers-only backup imports even when the crontab command is missing, and compound randomized delays such as `1h 30min` are preserved instead of being read as zero. Existing schedules, settings and user data are preserved; nothing changes until you review an exact preview and confirm. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.6 — health, calendar, environment, locks and failure alerts

Missed-run catch-up guidance and last-run failure awareness, optional desktop failure notifications, a next-30-days calendar with same-minute collision detection, a scored schedule health check, a crontab environment editor with per-timer environment fields, an overlap lock for cron jobs, editable randomized delay, and three new templates (locked backup, failure alert, catch-up daily task). Existing schedules, settings and user data are preserved; nothing changes until you review an exact preview and confirm. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.5 — credit-text update

Removed the credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar. Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.1 — closing and unsaved changes

Closing the CronForge window always asks **Stay** or **Exit** first, so the
app never closes by accident from its main screen. The question is
stronger when there are unsaved changes or work is running, and choosing
Stay leaves everything untouched. Internal Back/navigation is immediate
unless unsaved data or a running operation would be lost. Closing the schedule editor, pressing Escape, or switching schedule type with unsaved changes asks whether to discard them or keep editing. Cancelling the exact-change preview returns to the editor with your values intact.
After you confirm Exit, CronForge stops its own helper processes and waits
for cleanup, so no zombie or orphaned processes are left behind. Saved
data and settings are preserved.

Download CronForge 1.0.14 (AppImage or .deb, Linux x86_64, unsigned) from
the official releases page:
https://github.com/ARJ-CODEX/cronforge/releases — verify your download
against the published `SHA256SUMS` before installing.
