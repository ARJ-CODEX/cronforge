# Contributing to CronForge

CronForge is owned and authored by A.R.J. Official repository: https://github.com/ARJ-CODEX/cronforge

## Reporting bugs

Open an issue with:

- your Ubuntu/Linux version and desktop session type
- whether the schedule was a cron entry or a systemd user timer
- the exact schedule expression and command/program, with private paths removed
- what you expected, what happened, and any message CronForge showed

Never include passwords, tokens, private keys or personal data in a report.

## Contributor credit policy

A verified bug reporter may opt in to be credited by chosen display name and GitHub profile as a development contributor in [CONTRIBUTORS.md](CONTRIBUTORS.md). Credit is added only with the reporter's consent and after verification of the report. A.R.J remains the owner and author of CronForge; contributor credit does not transfer ownership.

## Rules for changes

- English only in code, comments, UI, documentation and commit messages.
- Never edit the system crontab, root jobs or system units; user scope only.
- Every write keeps the exact-preview, expiring single-use confirmation and automatic backup behaviour.
- No secrets in the repository. No fake checkout, prices or wallet addresses.
- Run `npm test` before proposing a change; add tests for new behaviour.
