# Changelog

## 1.0.5

- Removed the "By A.R.J" credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar.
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

- First release of CronForge by A.R.J (FORGE brand).
- Manage user crontab entries and systemd user timers: create, edit, enable, disable, delete.
- Templates for daily backup, weekly cleanup, hourly check and custom schedules.
- Plain-English explanations and next-run calculation for cron and common systemd calendar schedules.
- Exact confirmation previews with expiring single-use tokens, automatic backups before every change, and refusal when data changed after the preview.
- Command validation and shell-injection defence in structured fields.
- Run now with confirmation, journal log view for timers, honest cron log guidance.
- JSON backup export/import with validation and duplicate skipping.
- Search, filters, empty states, reduced-motion support, fully offline.
- Native Linux x86_64 AppImage and .deb packages, unsigned, with SHA256 checksums.
