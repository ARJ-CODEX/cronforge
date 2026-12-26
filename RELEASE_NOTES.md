# CronForge 1.0.3

Hardening release by A.R.J. Native Linux desktop application: AppImage and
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
