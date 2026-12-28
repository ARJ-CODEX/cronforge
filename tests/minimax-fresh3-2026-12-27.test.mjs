/* CronForge 1.0.10: MiniMax fresh2 DO NOT SEND fixes.
   B1 unquoted # comment contexts, B2 OnCalendar star/step forms
   systemd itself rejects, B3 incomplete analysis set disclosure.
   Verified against real bash and systemd-analyze on the VM. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');

test('B1: # comment in every shell context is refused for wrapping', () => {
  const refused = [
    'echo hi # note',
    'echo hi;# note',
    String.raw`echo $'a\'b' # note`,
    String.raw`echo $'a\n' # note`,
    'echo "$(echo hi # note)"',
    'echo $(echo hi # note)',
    'echo "`echo hi # note`"',
  ];
  for (const cmd of refused) {
    assert.throws(() => core.wrapCronCommand(cmd, { notify: true }),
      /# comment/, cmd);
    assert.throws(() => core.wrapCronCommand(cmd, { lock: true }),
      /# comment/, cmd);
  }
});

test('B1: literal # inside quotes/expansions still wraps and runs', () => {
  const allowed = [
    'echo ${x:-a # b}',
    'echo ${x#pat}',
    'echo $#',
    'echo a#b',
    'echo "a # b"',
    "echo 'a # b'",
    'echo $((16#ff))',
    'echo "$(echo hi) # literal"',
  ];
  for (const cmd of allowed) {
    const wrapped = core.wrapCronCommand(cmd, { notify: true });
    const run = spawnSync('/bin/bash', ['-c', wrapped],
      { env: { HOME: '/tmp', PATH: '/usr/bin:/bin' } });
    assert.equal(run.status, 0, `${cmd} -> ${run.stderr}`);
  }
});

test('B1/B3: unfinished quote or expansion is refused for wrapping', () => {
  for (const cmd of ['echo ${x', 'echo $(foo', 'echo "unterminated',
    "echo 'unterminated", 'echo `foo', 'echo $((1+2)']) {
    assert.throws(() => core.wrapCronCommand(cmd, { notify: true }),
      /unfinished/, cmd);
  }
});

test('B2: star/step OnCalendar forms systemd rejects are refused', () => {
  for (const v of ['*-*-* */2:00:00', '*-*-*/2 02:00:00',
    '*-*/2-* 02:00:00', '*-*-* *:*/15:00', '*/2:00:00']) {
    assert.throws(() => core.validateOnCalendar(v),
      /explicit starting value/, v);
    assert.equal(core.nextOnCalendarRun(v, new Date(2026, 0, 1)), null, v);
    assert.match(core.explainOnCalendar(v), /not valid systemd/, v);
  }
  // base+step beyond the component is also invalid systemd syntax.
  for (const v of ['*-*-* 23/2:00:00', '*-*-31/2 02:00:00',
    '*-12/2-* 02:00:00', '*-*-* *:58/2:00']) {
    assert.throws(() => core.validateOnCalendar(v), /verify/, v);
  }
});

test('B2: stepped/listed/ranged components compute exactly', () => {
  const from = new Date(2026, 0, 1, 0, 0, 0);
  const cases = [
    ['*-*-* 0/2:00:00', new Date(2026, 0, 1, 2)],
    ['*-*-1/2 02:00:00', new Date(2026, 0, 1, 2)],
    ['*-1/2-* 02:00:00', new Date(2026, 0, 1, 2)],
    ['*-*-1,15 02:00:00', new Date(2026, 0, 1, 2)],
    ['*-*-* 09..17:00:00', new Date(2026, 0, 1, 9)],
    ['2026/2-*-* 02:00:00', new Date(2026, 0, 1, 2)],
    ['Mon 09:00:00', new Date(2026, 0, 5, 9)],
  ];
  for (const [v, expected] of cases) {
    assert.equal(core.validateOnCalendar(v), v);
    assert.equal(core.nextOnCalendarRun(v, from).getTime(),
      expected.getTime(), v);
  }
  assert.equal(core.validateOnCalendar('sun *-*-* 09:00:00'),
    'Sun *-*-* 09:00:00');
  assert.match(core.explainOnCalendar('*-*-1,15 02:00:00'),
    /day 1, 15/);
  // A non-dividing minute step is listed, never promised as uniform.
  assert.doesNotMatch(core.explainOnCalendar('*-*-* *:0/7:00'),
    /every 7 minutes/);
});

test('B2: health check flags a hand-written invalid OnCalendar', () => {
  const a = core.analyzeSchedules([{
    id: 'timer:x', type: 'timer', name: 'X', unitBase: 'x',
    enabled: true, onCalendar: '*-*-* */2:00:00',
    execStart: '/usr/bin/true', hasService: true,
  }], { from: new Date(2026, 0, 1) });
  assert.ok(a.issues.some(i => i.code === 'invalid-calendar'));
});

test('B3: incomplete analysis set is disclosed, not scored as whole', () => {
  const a = core.analyzeSchedules([], {
    from: new Date(2026, 0, 1),
    incomplete: { cronTruncated: 3, timersTruncated: 2, external: 1 },
  });
  assert.equal(a.calendar.incompleteCount, 6);
  assert.ok(a.issues.some(i => i.code === 'incomplete-set' &&
    /incomplete set: 6/.test(i.message)));
  const whole = core.analyzeSchedules([], { from: new Date(2026, 0, 1) });
  assert.equal(whole.calendar.incompleteCount, 0);
  assert.ok(!whole.issues.some(i => i.code === 'incomplete-set'));
});
