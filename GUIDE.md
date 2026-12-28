# CronForge User Guide

Version 1.0.13. Download: https://github.com/ARJ-CODEX/cronforge/releases

CronForge — FORGE scheduler manager for Ubuntu and Linux.
Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/cronforge

## What CronForge does

CronForge manages two kinds of schedules for your own user account on Ubuntu and other Linux desktops: entries in your personal crontab, and systemd user timers stored in ~/.config/systemd/user. It never edits the system crontab, root jobs, or system units. Every change is shown as an exact preview first and only written after you confirm.

## Setup

Install the .deb package, or make the AppImage executable and run it. Cron schedules need the cron package (the crontab command). Timers need a running systemd user session, which is normal on an Ubuntu desktop login. If either is missing, CronForge says so plainly and blocks the affected actions instead of guessing. No account, no network connection and no administrator password are needed.

## Schedules view

All cron entries and user timers in one list, with search and filters by type and enabled state. Each card shows a plain-English explanation of the schedule, the next run time, and the exact command or program. Use Refresh after changing schedules in a terminal.

## Creating and editing cron schedules

Choose New schedule, keep the type on Cron, give the job a name, a five-field schedule (minute hour day-of-month month day-of-week) or an alias such as @daily or @reboot, and the command. The explanation and next run update as you type. Day-rule note: when both day fields are restricted cron runs when either matches, but a day field starting with * (including a step such as */2) makes both day rules required, and CronForge explains and schedules it that way. Escape a literal percent sign in the command as \% (for example /bin/date +\%Y): cron turns an unescaped % into a new line and feeds the rest to the command as input, so CronForge refuses an unescaped % instead of scheduling a different command than the one shown. Saving shows the exact crontab lines that will be written; confirm to apply, or cancel to leave everything unchanged.

## Creating and editing systemd timers

Choose the systemd timer type. The timer name becomes the unit name (lowercase letters, numbers and hyphens). The schedule uses systemd calendar syntax such as daily, *-*-* 02:30:00 or Mon *-*-* 09:00:00. A stepped value needs an explicit starting value (0/2 for every two hours from 00:00, 1/2 for odd days); systemd rejects */2, so CronForge refuses it before writing anything, and lists and ranges such as *-*-1,15 or *-*-* 09..17:00:00 are computed exactly. The program must be an absolute path with plain arguments, because a systemd service does not run through a shell. CronForge writes the .timer and .service files in your user unit folder, asks systemd to reload, and enables new timers.

## Health view: next 30 days, collisions and schedule health

The Health view counts every enabled schedule CronForge can compute exactly over the next 30 days, day by day, and lists every minute where two or more schedules start together (a collision), so heavy jobs can be spread out by moving a minute or giving a timer a randomized delay. Disabled schedules, @reboot jobs and systemd calendar forms whose exact times only systemd reports are counted separately and disclosed, never silently included or dropped; a very frequent schedule that hits the per-schedule run cap is named, and its later runs are not counted. Below the calendar, the health check scores your schedules and lists findings most serious first: a timer whose last run failed, a schedule that can never occur, missed-run risk, a frequent cron job with no overlap lock, no failure notification or log, a program cron must find through its minimal PATH, duplicate jobs, and environment problems. Every finding says how to fix it.

## Missed runs and failure notification

Cron does not catch up missed runs: if the computer is off at a job's scheduled time, that run is skipped. A systemd timer with Persistent enabled runs missed jobs at next login instead; the editor switch is on by default for new timers, and the Health view warns about timers with it off and about infrequent cron jobs at risk. Turn on "Notify me if this fails" in the editor and a failed job shows a desktop notification even while CronForge is closed: cron jobs carry a visible notification wrapper in the exact preview, and timers use a shared cronforge-notify@.service template unit in your user unit folder, created once and never overwritten if it already exists with different content. The cron wrapper points notify-send at your desktop session bus, because cron's minimal environment does not carry it, and the job's real exit code is preserved. Notification needs /usr/bin/notify-send (the libnotify-bin package); CronForge refuses to enable it when that helper is missing instead of silently never notifying, and the Health view warns if it later disappears. Timer cards also show the last run time and whether it succeeded or failed, straight from systemd, and a banner appears when a timer failed on its last run.

## Environment editor

The Environment view lists the environment assignments in your crontab (PATH, SHELL, MAILTO, TZ, LANG and any others), how many schedules below each one it reaches, and lets you add, edit and delete them with the same exact-preview confirmation as schedules. A new assignment is added at the top of the crontab so it reaches every schedule below it; an edit keeps its position, because an assignment only affects jobs below it. Values are plain only (no $, quotes or %, which cron and systemd would expand), PATH entries must be absolute folders, and MAILTO empty means no failure mail. Do not store secrets here unless you accept they sit in your crontab in plain text: backups only carry PATH, SHELL, HOME, MAILTO, LANG, LC_ALL, TZ, CRON_TZ, USER and LOGNAME, and any other assignment is listed as skipped in a backup instead of copying its value into a file. Systemd timers have their own per-timer environment field in the schedule editor (one NAME=value per line, maximum 32), stored as Environment= lines in the service file and carried in backups. Note that Run now for a cron job still uses cron's minimal environment and does not reproduce crontab assignments.

## Overlap lock

A frequent cron job can pile up copies of itself when one run takes longer than the interval. Turn on "Prevent overlapping runs (lock)" in the editor: the command is wrapped, visibly in the exact preview, with /usr/bin/flock so a second start while the first still runs exits at once instead of running twice. The lock file lives in your home folder, not a shared temporary folder. A command with a # comment, an unfinished quote or expansion, or a trailing & cannot be wrapped safely and is refused with the reason; a literal # inside quotes or ${...} is fine. A systemd timer already prevents overlapping runs of itself, so timers need no lock. The locked-backup template starts from this pattern.

## Templates

Daily backup, weekly cleanup, hourly check, a locked backup with no overlap, a failure-alert check, a catch-up daily task and a custom starting point. A template only fills in the editor; nothing is created until you review the paths, see the exact preview and confirm. Always edit template paths to match your own folders.

## Enable, disable and delete

Disabling a cron entry comments it out with a CronForge marker, so it stays in the file and can be re-enabled. Disabling a timer asks systemd to disable and stop it; the files stay in place. Deleting removes the entry or files after a preview, and a backup is saved first in every case.

## Run now

Run now executes a schedule once, immediately, after a confirmation that shows the exact command. Cron commands run through /bin/sh in your home folder with cron's minimal environment (PATH=/usr/bin:/bin) and a 60 second limit, and their output is shown; environment assignments in your crontab (such as a custom PATH= line) are not reproduced, so a command relying on those can behave differently in Run now than at its scheduled time. Timers are started through systemd and write to your user journal.

## Logs

For systemd timers, the Logs view shows recent user-journal entries for the paired service. Cron has no standard per-job log: unless the command itself redirects output to a file, there is nothing to show, and CronForge says so instead of inventing a history. The hourly-check template shows one way to keep a simple log file.

## Backup, export and import

Before every crontab change, your previous crontab is copied to the CronForge backups folder under ~/.local/share/cronforge/backups. Timer files are backed up there too. Export produces a JSON backup of your schedules that you can save or copy, including timer environment, failure-notification and randomized-delay settings and the allowlisted crontab environment assignments named in the Environment section; a hand-written entry CronForge validation cannot restore is listed inside the backup under skipped with its reason, instead of making the whole backup unimportable; the same applies to invalid or unrecognized crontab lines and environment assignments outside the backup allowlist, which are preserved in your crontab itself, shown in the Environment view, and listed as skipped in exports rather than silently omitted or copied with a possible secret value. Import validates every entry, skips duplicates, never overwrites existing schedules (including one created after the preview), restores a timer that was disabled as disabled, and shows the full list of exact lines and files before anything is written. A hand-written timer whose unit files contain directives CronForge cannot represent is refused for editing and listed as skipped in exports instead of silently losing those directives. Keep the backup file private: commands and per-timer environment values are included exactly as written, so anything secret inside them travels with the file.

## Safety rules

CronForge only touches your own crontab and your own user unit folder. Helper commands (crontab, systemctl, journalctl) are run only from trusted root-owned system locations with a fixed PATH, never from a user-writable PATH entry, and unit files or folders that are symbolic links, owned by another user, or world-writable are refused instead of being read or overwritten. Names, schedules and program fields reject shell-injection characters. Commands that look like recursive deletion of root or home, disk formatting, direct device writes, shutdown, or download-and-execute are refused. Confirmations expire after 5 minutes and can be used only once; if the underlying crontab or timer changed after the preview, the write is refused.

## Data safety

Your schedules live in the standard places (your crontab and ~/.config/systemd/user), not in a private database, so they keep working if you stop using CronForge. CronForge keeps only backups and exports you create. It works fully offline and sends nothing anywhere.

## Troubleshooting

If cron actions are blocked, check that the cron package is installed and that crontab -l works in a terminal. If timer actions are blocked, you may be in a session without a systemd user manager (for example some containers or SSH-only setups); log in to the desktop and try again. If a job does not run, check it is enabled, check the next-run time, use Run now to see its output, and remember cron commands run with a minimal environment, so absolute paths are safest. A February 30 schedule is valid syntax but never occurs, so it has no next run.

## Platform notes

CronForge is a native Linux desktop app for Ubuntu and compatible distributions, x86_64. It is distributed as an AppImage and a .deb package. Builds are unsigned; verify the SHA256 checksum from the release before installing. There is no web or PWA version.

## Pro and sponsor

The free version is complete for managing schedules. A Pro path is prepared as architecture only: no Pro checkout, price, or license activation is active in this release, and CronForge will never show a fake payment flow. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Contributor credit

A verified bug reporter may opt in to be credited by chosen display name and GitHub profile as a development contributor. A.R.J remains the owner, and no credit is added without consent and verification. Official GitHub: https://github.com/ARJ-CODEX and https://github.com/ARJ-CODEX/cronforge

## Closing the app and unsaved changes

Closing the CronForge window always asks Stay or Exit first, so the app never closes by accident from its main screen. The question is stronger when there are unsaved changes or work is running, and choosing Stay leaves everything untouched. Closing the schedule editor, pressing Escape, or switching between Cron and Systemd timer with unsaved changes asks whether to discard them or keep editing. Cancelling the exact-change preview returns to the editor with your values intact. After you confirm Exit, CronForge stops its own helper processes and waits for cleanup, so no zombie or orphaned processes are left behind. Your saved data and settings are preserved.
