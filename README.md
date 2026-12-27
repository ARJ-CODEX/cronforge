# CronForge

CronForge by A.R.J is a friendly scheduler manager for Ubuntu and other Linux desktops. It manages two kinds of schedules for your own user account in one place:

- entries in your personal crontab
- systemd user timers in `~/.config/systemd/user`

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/cronforge

## Features

- View, create, edit, enable, disable and delete cron entries and systemd user timers.
- Templates: daily backup, weekly cleanup, hourly check, and a custom starting point. A template only fills in the editor.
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

CronForge never edits the system crontab, root jobs or system units. It only touches your own crontab (through the `crontab` command, never with a user switch) and unit files inside your own `~/.config/systemd/user` folder. If `crontab` or a systemd user session is unavailable, the affected actions fail closed with a clear message and nothing is changed. Helpers are run only from trusted root-owned system locations with a fixed PATH, and symlinked, other-owned or world-writable unit files/folders are refused. Invalid or unrecognized crontab lines and environment assignments are preserved verbatim, disclosed in the app, and listed as skipped in backups instead of being silently dropped; an unescaped `%` in a cron command is refused (escape it as `\%`), because cron would rewrite it into a newline.

Your schedules stay in the standard places, not in a private database, so they keep working if you stop using CronForge.

## Install

Native Linux x86_64 only; there is no web or PWA version.

- `.deb`: install the package from the release with your package manager.
- AppImage: make it executable (`chmod +x CronForge-1.0.5-linux-x86_64.AppImage`) and run it.

Builds are unsigned. Verify the SHA256 checksum from `SHA256SUMS` in the release before installing.

Cron schedules need the `cron` package (the `crontab` command). Timers need a running systemd user session, which is normal on an Ubuntu desktop login.

## Documentation

See [GUIDE.md](GUIDE.md) for the complete user guide. The same guide is available inside the app.

## Pro and sponsor

The free version is complete for managing schedules. A Pro path is prepared as architecture only: no Pro checkout, price, or license activation is active in this release. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## License

Proprietary A.R.J license. See [LICENSE](LICENSE).

## Version 1.0.5 — credit-text update

Removed the "By A.R.J" credit text from the interface. The three circular A.R.J link icons (GitHub, A.R.J apps home, and the coffee donate icon) and © A.R.J remain in the menu footer, with no bottom footer bar. Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Version 1.0.1 — closing and unsaved changes

Closing the CronForge window always asks **Stay** or **Exit** first, so the
app never closes by accident from its main screen. The question is
stronger when there are unsaved changes or work is running, and choosing
Stay leaves everything untouched. Internal Back/navigation is immediate
unless unsaved data or a running operation would be lost. Closing the schedule editor, pressing Escape, or switching schedule type with unsaved changes asks whether to discard them or keep editing. Cancelling the exact-change preview returns to the editor with your values intact.
After you confirm Exit, CronForge stops its own helper processes and waits
for cleanup, so no zombie or orphaned processes are left behind. Saved
data and settings are preserved.

Download CronForge 1.0.5 (AppImage or .deb, Linux x86_64, unsigned) from
the official releases page:
https://github.com/ARJ-CODEX/cronforge/releases — verify your download
against the published `SHA256SUMS` before installing.
