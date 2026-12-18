# CronForge 1.0.2

Release date: 2026-12-18. Owner and author: A.R.J.

Scrollability fix release. Native Linux desktop application: AppImage and
.deb (x86_64), **unsigned**; verify downloads against SHA256SUMS before
installing or running.

- Navigation drawer scroll fix: the fixed-height drawer now scrolls
  internally (`overflow-y:auto`), so navigation items below the window
  height are reachable at short window heights and larger font sizes
  instead of being clipped with no scroller.
- Assets: `CronForge-1.0.2-linux-x86_64.AppImage`, `CronForge-1.0.2-linux-amd64.deb`, and `SHA256SUMS`.
- Existing settings and user data are preserved.

## Honest testing status

- Automated test suite: 50 tests, 50 pass, 0 fail (run 2026-12-18 before building).
- Scroll fix verified in the built app.asar of the packaged build.
- Real Ubuntu desktop hardware was **not** tested for this build;
  verification used the automated suite and packaged-file inspection
  in the build environment. The packages are unsigned (no code-signing
  certificate).

---

# CronForge 1.0.1

Back-law release by A.R.J. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Closing the window now asks Stay / Exit first, with stronger wording when
  unsaved changes or a running operation would be lost.
- Internal Back/navigation is immediate unless unsaved data or a running
  operation is at stake, then it asks with clear Keep/Discard options.
- A confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data and settings are
  preserved.
- Similar-bugs audit fixes: helper commands run in their own process
  group and are group-killed on timeout/quit; inline styles blocked by
  the strict CSP moved to stylesheet classes; symlinked unit/backup
  folders are refused; crontab installs, timer pairs, and every imported
  timer are read back and verified in full.

- Permanent-test audit: execute takes a synchronous claim before token consumption, closing the crontab fingerprint race, and run-now output truncation is noted.

---

# CronForge 1.0.0 — Release Notes

Release date: 2026-12-16. Owner and author: A.R.J. FORGE brand.
Official GitHub: https://github.com/ARJ-CODEX
Repository: https://github.com/ARJ-CODEX/cronforge

CronForge is a friendly scheduler manager for Ubuntu and other Linux desktops. It manages your personal crontab entries and systemd user timers in one place, with plain-English explanations, next-run times, templates, exact previews before every write, automatic backups, run-now, journal logs, and JSON backup import/export.

## Downloads

- `CronForge-1.0.0-linux-x86_64.AppImage` — portable AppImage, x86_64. Make it executable and run it.
- `CronForge-1.0.0-linux-amd64.deb` — Debian/Ubuntu package, amd64.
- `SHA256SUMS` — SHA256 checksums for both artifacts.

## Signing status

These builds are **unsigned**. Verify the SHA256 checksum of your download against `SHA256SUMS` before installing or running it:

```sh
sha256sum -c SHA256SUMS
```

## Requirements

- Ubuntu or a compatible Linux desktop, x86_64.
- Cron features need the `cron` package (the `crontab` command).
- Timer features need a running systemd user session, normal on an Ubuntu desktop login.
- If either is unavailable, CronForge fails closed with a clear message and changes nothing.

## Safety

CronForge never edits the system crontab, root jobs or system units. Every write or run is shown as an exact preview first; confirmations expire after 5 minutes, work once, and are refused if the underlying data changed after the preview. Your previous crontab and timer files are backed up automatically before every change. The app works fully offline.

## License

Proprietary A.R.J license. See the LICENSE file in the repository.
