# CronForge 1.0.13


- The recursive-deletion guard tokenises shell operators glued to words, so `rm -rf /;…`, `true&&rm -rf /`, `(rm -rf /)`, `$(rm -rf /)`, `rm${IFS}-rf${IFS}/` and brace-expanded targets are refused while local folders such as `./build` stay allowed.
- Timezone timer runs on DST-transition days no longer block the calendar (cached offset segments, arithmetic conversion): a nonexistent spring-forward time is skipped and an ambiguous fall-back time elapses once at its first occurrence, matching systemd.
- Existing schedules, settings and user data are preserved.


## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.12


- Dense per-second timers no longer freeze the 30-day calendar or next-run computation (direct capped generation, binary-searched times, one timezone offset lookup per day).
- Schedule explanations name restricted hours instead of claiming every minute/second all day.
- The lock/notification wrapper scan sees # comments nested inside arithmetic expansions such as `$(( $(echo hi # note) + 1 ))`.
- The recursive-deletion guard covers bypass spellings (`--no-preserve-root`, `${HOME}`, `//`, `..`, `*`) while allowing local build folders such as `./build`.
- Unknown unit-file sections, pre-section directives and line continuations are reported instead of being silently dropped by an edit.
- Exit cleanup treats signal-killed children as exited and keeps true survivors tracked for the quit sweep.
- Existing schedules, settings and user data are preserved.


## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.11

- Wildcard-year weekday timer dates (`Fri *-01-01`, `Mon *-02-29`, last-day forms) are checked over the full 400-year Gregorian cycle instead of one fixed year, and next-run computation searches the same cycle, so real schedules whose next run is decades away are accepted and shown correctly; dates that can never occur (February 30) are still refused.
- The lock/notification wrapper comment scan handles nested backtick substitutions at any depth; a real # comment inside them is still refused.
- Existing schedules, settings and user data are preserved.

## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.10

- More systemd calendar forms verified against systemd-analyze: stepped last-day dates (`*-*~3/2`, `*-*~1..7/2`), fractional seconds with more than six digits,; a hand-written timer whose date can never occur is explained honestly as never running.
- The lock/notification wrapper comment scan understands backtick escapes: a # inside `\"...\"` or `\'...\'` within backticks is literal and no longer falsely refused, and backticks inside `${...}` / `$((...))` are scanned as command contexts.
- Health-view day grid styling restored (a truncated CSS rule swallowed it), and primary/gold/discard button gradients meet WCAG AA contrast across the whole gradient.
- Electron updated from end-of-life 35 to 45.
- Existing schedules, settings and user data are preserved.


## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.9

- Valid systemd calendar forms are accepted and computed exactly: a timezone suffix (`*-*-* 02:00 Asia/Tehran`, `daily UTC`), fractional seconds (`02:00:00.500`) and last-day-of-month dates (`*-*~1`, `*-*~1,7`), verified against systemd-analyze.
- Calendar years beyond 2199 are refused before any file is written, matching systemd's own limit.
- A timer whose enabled status was unknown in a backup is restored not enabled instead of being silently switched on, and the preview says so.
- Primary button gradient darkened to WCAG AA contrast.
- Existing schedules, settings and user data are preserved.


## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.8

- Timer schedules systemd itself rejects are refused before any file is written: a step needs an explicit starting value (`0/2`, not `*/2`) and base+step must stay inside its range (`21/2` hours, not `23/2`).
- Stepped, listed and ranged date components (`*-*-1/2`, `*-1/2-*`, `*-*-1,15`, `*-*-* 09..17:00:00`) get exact explanations, next runs and calendar counting.
- The lock/notification wrapper comment scan understands shell quoting and expansion contexts, and an unfinished quote or expansion is refused for wrapping.
- The health check discloses an incomplete set instead of scoring a subset as if it were everything.
- Existing schedules, settings and user data are preserved.

## Assets

Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

# CronForge 1.0.7

Failure-alert, calendar and backup honesty fixes. Native Linux
desktop application: AppImage and .deb (x64), unsigned; verify
downloads against SHA256SUMS.

- Cron failure notifications reach the desktop session bus from
  cron's minimal environment and preserve the job's real exit code.
- The 30-day calendar counts exactly the days it shows, and stepped
  timer schedules get exact next runs and collision counting.
- Health check flags missing service files, programs and calendar
  schedules; backups disclose everything they leave out, and a
  timers-only backup imports without a crontab command.
- Existing schedules, settings and user data are preserved.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `CronForge-1.0.7-linux-x86_64.AppImage`
- `CronForge-1.0.7-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# CronForge 1.0.6

Health, calendar, environment, locks and failure-alert update. Native
Linux desktop application: AppImage and .deb (x64), unsigned; verify
downloads against SHA256SUMS.

- Health view: next-30-days calendar, same-minute collision detection,
  and a scored schedule health check with a fix for every finding.
- Missed-run catch-up guidance, last-run failure awareness from
  systemd, and optional desktop failure notifications for cron jobs
  and timers (needs /usr/bin/notify-send from libnotify-bin).
- Crontab environment editor with exact previews, per-timer
  environment fields, and a backup allowlist that never copies a
  possible secret value into a backup file.
- Overlap lock for cron jobs, editable randomized delay, and three
  new templates. Existing schedules and user data are preserved.
- You can support A.R.J voluntarily through the coffee icon in the
  app, which opens the official donate page:
  https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `CronForge-1.0.6-linux-x86_64.AppImage`
- `CronForge-1.0.6-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# CronForge 1.0.5

Credit-text update. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Removed the credit text from the interface. The three
  circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee
  donate icon) and © A.R.J remain in the menu footer, with no bottom
  footer bar. Existing settings and user data are preserved.
- You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `CronForge-1.0.5-linux-x86_64.AppImage`
- `CronForge-1.0.5-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads against these checksums.

---

# CronForge 1.0.4

Icon-update release. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Updated the A.R.J link icons in the menu (GitHub, apps home, and donate),
  with the apps-home icon showing the complete A/J mark inside its circle.
- The free version is complete and no feature is locked. No Pro checkout or
  license activation is active in this release. You can support A.R.J
  voluntarily through the coffee icon in the app, which opens the official
  donate page: https://arj-donate.pages.dev. No feature is locked behind a
  donation.
- Existing settings and user data are preserved.

## Assets

- `CronForge-1.0.4-linux-x86_64.AppImage`
- `CronForge-1.0.4-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS`

---

# CronForge 1.0.3

Hardening release. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Invalid systemd calendar expressions and invalid cron steps are refused with a clear explanation instead of being shown as real schedules.
- Unescaped % in cron commands is refused by name; existing entries with % are preserved and disclosed on export.
- Environment and unrecognized crontab lines are preserved untouched and disclosed; toggle and delete keep surrounding comments and formatting exactly.
- Unit files, backups, and crontab installation are guarded against symlinks, other owners, and unsafe permissions, with full read-back verification and rollback on partial failure.
- Existing settings and user data are preserved.

## Assets

- `CronForge-1.0.3-linux-x86_64.AppImage`
- `CronForge-1.0.3-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS`
