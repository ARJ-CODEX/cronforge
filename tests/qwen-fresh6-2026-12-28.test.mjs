import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const B = '`', S = '\\';

test('H1 wildcard-year weekday dates use the 400-year cycle, not 2028', () => {
  // systemd-analyze: Fri *-01-01 next elapses 2027-01-01,
  // Mon *-02-29 next elapses 2044-02-29. Neither falls that way in
  // 2028, so the fixed-year check falsely called them impossible.
  for (const s of ['Fri *-01-01 00:00:00', 'Mon *-02-29 00:00:00',
    'Sat *-02-29 00:00:00', 'Sun *-02~1 00:00:00',
    'Mon *-*~1 00:00:00'])
    assert.equal(core.validateOnCalendar(s), s, s);
  for (const s of ['*-02-30 00:00:00', '*-04-31 00:00:00',
    '2027-02-29 00:00:00', '2028-02-30 00:00:00'])
    assert.throws(() => core.validateOnCalendar(s), undefined, s);
  assert.doesNotMatch(core.explainOnCalendar('Fri *-01-01 00:00:00'),
    /never occur/);
  // Every weekday/month/day combination that occurs in some year of
  // the cycle is accepted; Feb 30/31 never are.
  for (const dow of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    assert.equal(core.validateOnCalendar(`${dow} *-02-29 00:00:00`),
      `${dow} *-02-29 00:00:00`);
});

test('M1 next run horizon covers the 40-year Feb-29 weekday gap', () => {
  const from = new Date(2026, 0, 1);
  assert.equal(core.nextOnCalendarRun('Fri *-01-01 00:00:00', from).getFullYear(), 2027);
  const mon = core.nextOnCalendarRun('Mon *-02-29 00:00:00', from);
  assert.deepEqual([mon.getFullYear(), mon.getMonth(), mon.getDate()], [2044, 1, 29]);
  // Across the non-leap century: from 2090 the next Monday Feb 29 is
  // 2112 (systemd-analyze verified), far beyond the old 13 years.
  const far = core.nextOnCalendarRun('Mon *-02-29 00:00:00', new Date(2090, 0, 1));
  assert.deepEqual([far.getFullYear(), far.getMonth(), far.getDate()], [2112, 1, 29]);
  // Impossible dense schedules still resolve to null quickly.
  const t0 = Date.now();
  assert.equal(core.nextOnCalendarRun('*-02-30 *:*:*', from), null);
  assert.ok(Date.now() - t0 < 5000, 'impossible schedule must not hang');
});

test('M2 nested backticks scan complete; inner comments still refused', () => {
  const good = [
    `echo ${B}echo ${S}${B}echo hi${S}${B}${B}`,
    `echo ${B}echo ${S}${B}echo "hi # x"${S}${B}${B}`,
    `echo ${B}echo ${S}${B}echo ${S}"hi # x${S}"${S}${B}${B}`,
    `echo ${B}echo ${S}${B}echo 'a # b'${S}${B}${B}`,
    // Triple nesting: \\\` becomes \` after one unescape level.
    `echo ${B}echo ${S}${B}echo ${S}${S}${S}${B}echo hi${S}${S}${S}${B}${S}${B}${B}`,
    `echo ${B}echo ${S}"a # b${S}"${B}`,
    `echo ${B}echo ${S}'a # b${S}'${B}`,
  ];
  for (const cmd of good) {
    assert.deepEqual(core.scanShellCommand(cmd),
      { comment: false, incomplete: false }, cmd);
    assert.ok(core.wrapCronCommand(cmd, { name: 'Job', notify: true }), cmd);
  }
  const bad = [
    `echo ${B}echo ${S}${B}echo hi # note${S}${B}${B}`,
    `echo ${B}echo ${S}${B}hi${S}${B} # x${B}`,
    `echo ${B}echo hi${B} # x`,
  ];
  for (const cmd of bad)
    assert.equal(core.scanShellCommand(cmd).comment, true, cmd);
  assert.equal(core.scanShellCommand(`echo ${B}echo hi`).incomplete, true);
  assert.equal(core.scanShellCommand(`echo ${B}echo ${S}${B}echo hi${B}`).incomplete, true);
});

test('M3 CI workflow is present and runs the test suite', () => {
  const ci = fs.readFileSync(
    new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /actions\/checkout@v4/);
  assert.match(ci, /npm ci/);
  assert.match(ci, /npm test/);
});
