/* Second self bug-hunt regressions (2026-12-25, after a DO NOT SEND
   verdict with no usable detail): variant patterns verified by probe
   against the pre-fix source before fixing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');
const root = path.join(import.meta.dirname, '..');

function fakeRun(state = {}) {
  return async (cmd, args, opts = {}) => {
    if (cmd === 'crontab') {
      if (args[0] === '-l') return state.cronText
        ? { code: 0, out: state.cronText, err: '' }
        : { code: 1, out: '', err: 'no crontab for user' };
      state.cronText = fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'systemctl') {
      if (args[1] === 'is-system-running') return { code: 0, out: 'running\n', err: '' };
      if (args[1] === 'list-timers') return { code: 0, out: '', err: '' };
      if (args[1] === 'is-enabled') return { code: 0, out: `${state.enabledState || 'enabled'}\n`, err: '' };
      if (args[1] === 'is-active') return { code: 3, out: 'inactive\n', err: '' };
      (state.calls ||= []).push(args.slice(1).join(' '));
      if (args[1] === 'disable' && state.disableFails) {
        return { code: 1, out: '', err: 'Failed to disable unit' };
      }
      return { code: 0, out: '', err: '' };
    }
    if (cmd === '/bin/sh') { state.runCwd = opts.cwd; return { code: 0, out: 'ok\n', err: '' }; }
    return { code: 0, out: '', err: '' };
  };
}
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-hunt2-'));
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  return { home, unitDir, dataDir: path.join(home, 'data') };
}
function writePair(unitDir, base, timerExtra = '', serviceExtra = '') {
  fs.writeFileSync(path.join(unitDir, `${base}.timer`),
    `[Unit]\nDescription=${base}\n\n[Timer]\nOnCalendar=daily\nPersistent=false\n${timerExtra}Unit=${base}.service\n\n[Install]\nWantedBy=timers.target\n`);
  fs.writeFileSync(path.join(unitDir, `${base}.service`),
    `[Unit]\nDescription=${base}\n\n[Service]\nType=oneshot\n${serviceExtra}ExecStart=/bin/true\n`);
}

test('cron day rule: a day field starting with * (*/2, */1) means AND, not OR', () => {
  const from = new Date(2026, 11, 16, 10, 0, 0); // Wednesday
  const next = core.nextCronRun('0 0 */2 * 1', from);
  assert.equal(next.getDay(), 1); // Monday
  assert.equal(next.getDate() % 2, 1); // and an odd day
  assert.match(core.explainCron('0 0 */2 * 1'), /both day rules must match/);
  const mon = core.nextCronRun('0 0 */1 * 1', from);
  assert.equal(mon.getDay(), 1);
  const fifteenth = core.nextCronRun('0 0 15 * */1', from);
  assert.equal(fifteenth.getDate(), 15);
  assert.equal(fifteenth.getMonth(), 0); // January, not tomorrow
  // Neither field star: classic OR still applies.
  const orNext = core.nextCronRun('0 0 15 * 5', from);
  assert.equal(orNext.getDay(), 5); // Friday the 18th, before Jan 15
  assert.match(core.explainCron('0 0 15 * 5'), /either day rule matches/);
});

test('cron steps: single-value step refused (cronie), oversized step accepted', () => {
  assert.throws(() => core.parseCronExpression('2/5 * * * *'));
  assert.throws(() => core.parseCronExpression('0 0 * jan/2 *'));
  assert.equal(core.isValidCronExpression('2-59/5 * * * *'), true);
  assert.equal(core.isValidCronExpression('0 0 */100 * *'), true);
});

test('toggle preserves the exact line and unrelated blank lines', () => {
  const text = '0 9 * * * /bin/echo "a  b"\n\n\n\n# keep\n';
  const off = core.applyCronMutation(text, { kind: 'toggle', lineIndex: 0, enabled: false });
  assert.equal(off, '# CronForge disabled: 0 9 * * * /bin/echo "a  b"\n\n\n\n# keep\n');
  const on = core.applyCronMutation(off, { kind: 'toggle', lineIndex: 0, enabled: true });
  assert.equal(on, text);
  const parsed = core.parseCrontab(text);
  assert.equal(parsed.entries[0].command, '/bin/echo "a  b"');
});

test('OnCalendar: spaced dashes and oversized steps refused, seconds honoured', () => {
  assert.throws(() => core.validateOnCalendar('* - 13 - 40 02:30:00'));
  assert.throws(() => core.validateOnCalendar('*-*-* *:*/99:00'));
  assert.throws(() => core.validateOnCalendar('*-*/13-* 02:30:00'));
  const from = new Date(2026, 11, 16, 2, 30, 50);
  const next = core.nextOnCalendarRun('*-*-* 02:30:45', from);
  assert.equal(next.getDate(), 17);
  assert.equal(next.getSeconds(), 45);
  assert.match(core.explainOnCalendar('*-*-* 02:30:45'), /02:30:45/);
  const step = core.nextOnCalendarRun('*:00/15:30', new Date(2026, 11, 16, 1, 0, 45));
  assert.equal(step.getMinutes(), 15);
  assert.equal(step.getSeconds(), 30);
  assert.equal(core.nextOnCalendarRun('*:00/99', from), null); // never throws
});

test('systemd % specifiers and wrapper shells are refused', () => {
  assert.throws(() => core.validateExecStart('/bin/echo %h'));
  assert.throws(() => core.validateDescription('Home %h'));
  assert.throws(() => core.validateWorkingDirectory('/home/%u'));
  assert.throws(() => core.validateExecStart('/usr/bin/env bash -c id'));
  assert.throws(() => core.validateExecStart('/usr/bin/python3 -c pass'));
  assert.equal(core.validateExecStart('/usr/bin/rsync -a /home/u/ /home/u/b/'),
    '/usr/bin/rsync -a /home/u/ /home/u/b/');
  assert.throws(() => core.validateCronCommand('rm -rf -- /'));
  assert.throws(() => core.validateCronCommand('rm --recursive --force /home'));
});

test('export/import round-trip keeps disabled timers disabled and delay', async () => {
  const { home, unitDir, dataDir } = makeHome();
  const state = {};
  const service = createService({ home, dataDir, run: fakeRun(state) });
  const backup = JSON.stringify(core.buildExport({ cronEntries: [], timers: [{
    unitBase: 'nightly', description: 'Nightly', onCalendar: 'daily',
    execStart: '/bin/true', workingDirectory: '', persistent: false,
    randomizedDelaySec: 300, enabled: false,
  }] }));
  const parsed = core.parseImport(backup);
  assert.equal(parsed.timers[0].enabled, false);
  assert.equal(parsed.timers[0].randomizedDelaySec, 300);
  const plan = await service.plan({ kind: 'import', text: backup });
  assert.match(plan.preview, /restored disabled/);
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.match(fs.readFileSync(path.join(unitDir, 'nightly.timer'), 'utf8'),
    /RandomizedDelaySec=300/);
  assert.ok(!(state.calls || []).some(c => c.startsWith('enable')),
    'disabled timer must not be enabled on import');
});

test('import never overwrites a timer created after the preview', async () => {
  const { home, unitDir, dataDir } = makeHome();
  const state = {};
  const service = createService({ home, dataDir, run: fakeRun(state) });
  const backup = JSON.stringify({ app: 'CronForge', version: 1, cron: [], timers: [{
    unitBase: 'late', description: 'Late', onCalendar: 'daily',
    execStart: '/bin/true', workingDirectory: '', persistent: false,
  }] });
  const plan = await service.plan({ kind: 'import', text: backup });
  writePair(unitDir, 'late'); // appears between preview and confirm
  const before = fs.readFileSync(path.join(unitDir, 'late.timer'), 'utf8');
  const result = await service.execute(plan.token);
  assert.match(result.message, /appeared after the preview/);
  assert.equal(fs.readFileSync(path.join(unitDir, 'late.timer'), 'utf8'), before);
});

test('extra unit directives block edit and are skipped on export, not dropped', async () => {
  const { home, unitDir, dataDir } = makeHome();
  writePair(unitDir, 'custom', 'OnCalendar=weekly\n', 'Environment=FOO=%h\n');
  const service = createService({ home, dataDir, run: fakeRun({}) });
  const snap = await service.snapshot();
  assert.ok(snap.timers[0].extraDirectives.length >= 2);
  await assert.rejects(() => service.plan({ kind: 'timer-update', unitBase: 'custom',
    entry: { unitBase: 'custom', description: 'Custom', onCalendar: 'daily',
      execStart: '/bin/true', workingDirectory: '', persistent: false } }),
    /silently drop/);
  const exported = JSON.parse(await service.exportData());
  assert.equal(exported.timers.length, 0);
  assert.equal(exported.skipped.length, 1);
  assert.match(exported.skipped[0].reason, /cannot restore/);
});

test('timer delete discloses a failed disable instead of claiming it', async () => {
  const { home, unitDir, dataDir } = makeHome();
  writePair(unitDir, 'gone');
  const service = createService({ home, dataDir, run: fakeRun({ disableFails: true }) });
  const plan = await service.plan({ kind: 'timer-delete', unitBase: 'gone' });
  const result = await service.execute(plan.token);
  assert.match(result.message, /disable\/stop failed/);
  assert.doesNotMatch(result.message, /disabled and deleted/);
  assert.equal(fs.existsSync(path.join(unitDir, 'gone.timer')), false);
});

test('cron run-now runs in the home folder like cron', async () => {
  const { home, dataDir } = makeHome();
  const state = { cronText: '0 9 * * * /bin/pwd\n' };
  const service = createService({ home, dataDir, run: fakeRun(state) });
  const plan = await service.plan({ kind: 'cron-run', lineIndex: 0 });
  assert.match(plan.preview, /home folder/);
  await service.execute(plan.token);
  assert.equal(state.runCwd, home);
});

test('unreadable paired service is shown unreadable, not as missing', async () => {
  const { home, unitDir, dataDir } = makeHome();
  writePair(unitDir, 'big');
  fs.writeFileSync(path.join(unitDir, 'big.service'), 'x'.repeat(300 * 1024));
  const service = createService({ home, dataDir, run: fakeRun({}) });
  const snap = await service.snapshot();
  assert.equal(snap.timers[0].unreadable, true);
  assert.match(snap.timers[0].explanation, /paired service/);
});

test('renderer guards: confirm double-open, honest next-run wording', () => {
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(app, /confirmPending/);
  assert.match(app, /if enabled \(status unknown\)/);
  assert.match(app, /systemd reports the exact time/);
  assert.match(app, /timersTruncatedCount/);
  assert.match(app, /randomizedDelaySec: Number\(\$\('#fDelay'\)\.value\)/);
});
