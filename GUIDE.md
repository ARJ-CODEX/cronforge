# CronForge User Guide

Version 1.0.2. Download: https://github.com/ARJ-CODEX/cronforge/releases

CronForge by A.R.J — FORGE scheduler manager for Ubuntu and Linux.
Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/cronforge

## What CronForge does

CronForge manages two kinds of schedules for your own user account on Ubuntu and other Linux desktops: entries in your personal crontab, and systemd user timers stored in ~/.config/systemd/user. It never edits the system crontab, root jobs, or system units. Every change is shown as an exact preview first and only written after you confirm.

## Setup

Install the .deb package, or make the AppImage executable and run it. Cron schedules need the cron package (the crontab command). Timers need a running systemd user session, which is normal on an Ubuntu desktop login. If either is missing, CronForge says so plainly and blocks the affected actions instead of guessing. No account, no network connection and no administrator password are needed.

## Schedules view

All cron entries and user timers in one list, with search and filters by type and enabled state. Each card shows a plain-English explanation of the schedule, the next run time, and the exact command or program. Use Refresh after changing schedules in a terminal.

## Creating and editing cron schedules

Choose New schedule, keep the type on Cron, give the job a name, a five-field schedule (minute hour day-of-month month day-of-week) or an alias such as @daily or @reboot, and the command. The explanation and next run update as you type. Saving shows the exact crontab lines that will be written; confirm to apply, or cancel to leave everything unchanged.

## Creating and editing systemd timers

Choose the systemd timer type. The timer name becomes the unit name (lowercase letters, numbers and hyphens). The schedule uses systemd calendar syntax such as daily, *-*-* 02:30:00 or Mon *-*-* 09:00:00. The program must be an absolute path with plain arguments, because a systemd service does not run through a shell. CronForge writes the .timer and .service files in your user unit folder, asks systemd to reload, and enables new timers.

## Templates

Daily backup, weekly cleanup, hourly check and a custom starting point. A template only fills in the editor; nothing is created until you review the paths, see the exact preview and confirm. Always edit template paths to match your own folders.

## Enable, disable and delete

Disabling a cron entry comments it out with a CronForge marker, so it stays in the file and can be re-enabled. Disabling a timer asks systemd to disable and stop it; the files stay in place. Deleting removes the entry or files after a preview, and a backup is saved first in every case.

## Run now

Run now executes a schedule once, immediately, after a confirmation that shows the exact command. Cron commands run through your shell exactly as cron would run them, with a 60 second limit, and their output is shown. Timers are started through systemd and write to your user journal.

## Logs

For systemd timers, the Logs view shows recent user-journal entries for the paired service. Cron has no standard per-job log: unless the command itself redirects output to a file, there is nothing to show, and CronForge says so instead of inventing a history. The hourly-check template shows one way to keep a simple log file.

## Backup, export and import

Before every crontab change, your previous crontab is copied to the CronForge backups folder under ~/.local/share/cronforge/backups. Timer files are backed up there too. Export produces a JSON backup of all schedules that you can save or copy. Import validates every entry, skips duplicates, never overwrites existing schedules, and shows the full list of exact lines and files before anything is written.

## Safety rules

CronForge only touches your own crontab and your own user unit folder. Names, schedules and program fields reject shell-injection characters. Commands that look like recursive deletion of root or home, disk formatting, direct device writes, shutdown, or download-and-execute are refused. Confirmations expire after 5 minutes and can be used only once; if the underlying crontab or timer changed after the preview, the write is refused.

## Data safety

Your schedules live in the standard places (your crontab and ~/.config/systemd/user), not in a private database, so they keep working if you stop using CronForge. CronForge keeps only backups and exports you create. It works fully offline and sends nothing anywhere.

## Troubleshooting

If cron actions are blocked, check that the cron package is installed and that crontab -l works in a terminal. If timer actions are blocked, you may be in a session without a systemd user manager (for example some containers or SSH-only setups); log in to the desktop and try again. If a job does not run, check it is enabled, check the next-run time, use Run now to see its output, and remember cron commands run with a minimal environment, so absolute paths are safest. A February 30 schedule is valid syntax but never occurs, so it has no next run.

## Platform notes

CronForge is a native Linux desktop app for Ubuntu and compatible distributions, x86_64. It is distributed as an AppImage and a .deb package. Builds are unsigned; verify the SHA256 checksum from the release before installing. There is no web or PWA version.

## Pro and sponsor

The free version is complete for managing schedules. A Pro and sponsor path is prepared in the Pro view as architecture only: no checkout, price or wallet is active until A.R.J publishes official details, and CronForge will never show a fake payment flow.

## Contributor credit

A verified bug reporter may opt in to be credited by chosen display name and GitHub profile as a development contributor. A.R.J remains the owner, and no credit is added without consent and verification. Official GitHub: https://github.com/ARJ-CODEX and https://github.com/ARJ-CODEX/cronforge

## Closing the app and unsaved changes

Closing the CronForge window always asks Stay or Exit first, so the app never closes by accident from its main screen. The question is stronger when there are unsaved changes or work is running, and choosing Stay leaves everything untouched. Closing the schedule editor, pressing Escape, or switching between Cron and Systemd timer with unsaved changes asks whether to discard them or keep editing. Cancelling the exact-change preview returns to the editor with your values intact. After you confirm Exit, CronForge stops its own helper processes and waits for cleanup, so no zombie or orphaned processes are left behind. Your saved data and settings are preserved.
