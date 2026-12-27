# CronForge 1.0.5

Credit-text update. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Removed the "By A.R.J" credit text from the interface. The three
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

Icon-update release by A.R.J. Native Linux desktop application: AppImage and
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
