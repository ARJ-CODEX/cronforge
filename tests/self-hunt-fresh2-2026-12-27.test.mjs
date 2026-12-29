/* CronForge 1.0.7 self-hunt after the 1.0.6 reviewer DO NOT SEND
   (claim details unavailable): every bug below was probe-verified
   against the 1.0.6 source before fixing. Techniques: ISTQB
   equivalence/boundary (steps, delays, caps), decision table
   (comment contexts, import with/without crontab), state transition
   (plan/execute, toggle verification), property round-trips
   (wrap/unwrap incl. legacy), real shell execution of wrappers,
   contract checks (export skipped disclosure), performance budget
   (detail-limited parse). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');
const root = path.join(import.meta.dirname, '..');

test('notify wrapper preserves the real exit code and reaches the session bus', () => {
  const wrapped = core.wrapCronCommand('/bin/sh -c "exit 42"',
    { name: 'Job', notify: true });
  assert.match(wrapped, /DBUS_SESSION_BUS_ADDRESS=\$\{DBUS_SESSION_BUS_ADDRESS:-unix:path=\/run\/user\/\$\(\/usr\/bin\/id -u\)\/bus\}/);
  assert.match(wrapped, /exit \$__cronforge_rc; fi$/);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fresh2-'));
  const env = { HOME: home, PATH: '/usr/bin:/bin' }; // cron-minimal env
  // notify-send is absent in this VM; its failure must not mask 42.
  assert.equal(spawnSync('/bin/sh', ['-c', wrapped], { env }).status, 42);
  const ok = core.wrapCronCommand('/bin/true', { name: 'Job', notify: true });
  assert.equal(spawnSync('/bin/sh', ['-c', ok], { env }).status, 0);
  const exitJob = core.wrapCronCommand('exit 7', { name: 'Job', notify: true });
  assert.equal(spawnSync('/bin/sh', ['-c', exitJob], { env }).status, 7);
  // Round-trip, including inside the lock wrapper.
  for (const lock of [false, true]) {
    const w = core.wrapCronCommand('/bin/true >> ~/x.log',
      { name: 'My Job', lock, notify: true });
    const back = core.unwrapCronCommand(w);
    assert.equal(back.command, '/bin/true >> ~/x.log');
    assert.equal(back.lock, lock);
    assert.equal(back.notify, true);
  }
  // Legacy 1.0.6 wrapper is still recognised for editing.
  const legacy = "( /bin/true ) || { /usr/bin/notify-send --urgency=critical 'CronForge schedule failed' 'Job failed. Open CronForge to review.'; exit 1; }";
  assert.deepEqual(core.unwrapCronCommand(legacy),
    { command: '/bin/true', lock: false, notify: true, lockFile: '' });
});

test('a # comment after an operator cannot break the wrapper', () => {
  for (const bad of ['echo hi;# note', 'echo hi&# note', 'true ||# note',
    'echo hi |# note', '(echo hi) # note', 'echo hi >#file']) {
    assert.equal(core.hasShellComment(bad), true, bad);
    assert.throws(() => core.wrapCronCommand(bad, { name: 'Job', notify: true }),
      /# comment/, bad);
  }
  for (const good of ['echo $#', 'echo ${x#pat}', 'echo $((16#ff))',
    "echo '#tag'", 'echo foo#bar']) {
    assert.equal(core.hasShellComment(good), false, good);
    assert.ok(core.wrapCronCommand(good, { name: 'Job', notify: true }), good);
  }
});

test('step explanations never promise runs that cannot happen', () => {
  assert.equal(core.explainCron('*/1 * * * *'), 'Runs every minute, every day.');
  assert.equal(core.explainCron('*/100 * * * *'),
    'Runs at minute 0 of every hour, every day.');
  assert.equal(core.explainCron('*/9999 * * * *'),
    'Runs at minute 0 of every hour, every day.');
  assert.match(core.explainCron('*/15 * * * *'), /every 15 minutes/);
});

test('stepped/starred OnCalendar forms get exact explain and next run', () => {
  const from = new Date(2026, 0, 1, 0, 0, 0); // Thursday
  assert.equal(core.nextOnCalendarRun('*:00/30:00', from).getTime(),
    new Date(2026, 0, 1, 0, 30).getTime());
  assert.match(core.explainOnCalendar('*:00/30:00'), /every 30 minutes/);
  assert.equal(core.nextOnCalendarRun('*-*-* *:15:00', from).getTime(),
    new Date(2026, 0, 1, 0, 15).getTime());
  assert.match(core.explainOnCalendar('*-*-* *:15:00'), /every hour at minute 15/);
  assert.equal(core.nextOnCalendarRun('*-*-* 9/2:00:00', from).getTime(),
    new Date(2026, 0, 1, 9, 0).getTime());
  // Weekday AND day-of-month both must match (systemd semantics).
  const both = core.nextOnCalendarRun('Mon *-*-31 09:00:00', from);
  assert.equal(both.getDay(), 1);
  assert.equal(both.getDate(), 31);
  // Invalid trailing text is not explained as a real schedule.
  assert.doesNotMatch(core.explainOnCalendar('*-*-* 02:30:00garbage'),
    /every day at 02:30/);
  assert.equal(core.nextOnCalendarRun('*-*-* 02:30:00garbage', from), null);
  assert.match(core.explainOnCalendar(''), /No calendar schedule/);
  // Every shipped template timer form is computable.
  for (const t of core.TEMPLATES) {
    assert.ok(core.nextOnCalendarRun(t.onCalendar, from), t.id);
  }
});

test('calendar window is exactly the days shown', () => {
  const from = new Date(2026, 0, 1, 12, 0, 0);
  const a = core.analyzeSchedules([{
    id: 'cron:0', type: 'cron', name: 'Daily11', schedule: '0 11 * * *',
    command: '/bin/true >> ~/x.log', enabled: true, nextRun: 'x',
  }, {
    id: 'cron:1', type: 'cron', name: 'Daily11b', schedule: '0 11 * * *',
    command: '/bin/false >> ~/y.log', enabled: true, nextRun: 'x',
  }], { from });
  assert.equal(a.calendar.days.length, 30);
  assert.equal(a.calendar.totalRuns,
    a.calendar.days.reduce((sum, d) => sum + d.runCount, 0));
  assert.equal(a.calendar.collisionTotal,
    a.calendar.days.reduce((sum, d) => sum + d.collisionMinutes, 0));
});

test('health flags missing service/program/calendar and bad unit names', () => {
  const from = new Date(2026, 0, 1, 12, 0, 0);
  const a = core.analyzeSchedules([
    { id: 'timer:x', type: 'timer', unitBase: 'x', name: 'x', onCalendar: '',
      execStart: '', enabled: true, persistent: true, notifyOnFailure: true,
      nextRun: null, hasService: false },
    { id: 'timer:y', type: 'timer', unitBase: 'y', name: 'y',
      onCalendar: 'daily', execStart: '', enabled: true, persistent: true,
      notifyOnFailure: true, nextRun: 'x', hasService: true },
    { id: 'timer:Bad_Name', type: 'timer', unitBase: 'Bad_Name',
      name: 'Bad_Name', onCalendar: 'daily', execStart: '/bin/true',
      enabled: true, persistent: true, notifyOnFailure: true,
      nextRun: 'x', hasService: true, unsupported: true },
  ], { from });
  const codes = a.issues.map(i => i.code);
  for (const code of ['missing-service', 'missing-calendar', 'missing-exec',
    'unsupported-unit-name']) assert.ok(codes.includes(code), code);
  assert.ok(!codes.includes('next-unknown'));
});

test('compound randomized delay preserved; sub-second/invalid refused', () => {
  assert.equal(core.parseRandomizedDelaySec('1h 30min'), 5400);
  assert.equal(core.parseRandomizedDelaySec('1h30min'), 5400);
  assert.equal(core.parseRandomizedDelaySec('2min 30s'), 150);
  assert.equal(core.parseRandomizedDelaySec('2000ms'), 2);
  assert.equal(core.parseRandomizedDelaySec('500ms'), null);
  assert.equal(core.parseRandomizedDelaySec('banana'), null);
  assert.equal(core.parseRandomizedDelaySec('1h banana'), null);
  const extras = core.timerUnitExtras(
    '[Timer]\nOnCalendar=daily\nRandomizedDelaySec=500ms\nPersistent=banana\nUnit=x.service\n',
    '[Service]\nType=oneshot\nExecStart=/bin/true\n', 'x');
  assert.ok(extras.some(e => /RandomizedDelaySec=500ms/.test(e)), extras.join());
  assert.ok(extras.some(e => /Persistent=banana/.test(e)), extras.join());
  assert.deepEqual(core.timerUnitExtras(
    '[Timer]\nOnCalendar=daily\nRandomizedDelaySec=1h 30min\nPersistent=true\nUnit=x.service\n',
    '[Service]\nType=oneshot\nExecStart=/bin/true\n', 'x'), []);
});

test('export discloses disabled/duplicate env and long wrapped commands', () => {
  const parsed = core.parseCrontab(
    '# CronForge disabled: SECRET_TOKEN=abc123\nPATH=/usr/bin:/bin\nPATH=/bin\n0 9 * * * /bin/true\n');
  const data = core.buildExport({ cronEntries: parsed.entries, timers: [],
    cronOtherLines: parsed.otherLines, cronEnv: parsed.envEntries });
  const text = JSON.stringify(data);
  assert.ok(!text.includes('abc123'));
  assert.ok(data.skipped.some(s => /SECRET_TOKEN/.test(s.label)), text);
  assert.ok(data.skipped.some(s => /more than once/.test(s.reason)), text);
  const wrapped = core.wrapCronCommand('/bin/echo ' + 'a'.repeat(1940),
    { name: 'Long Job', lock: true, notify: true });
  assert.ok(wrapped.length > 2000 && wrapped.length <= 2400);
  const long = core.buildExport({ cronEntries: [{ name: 'Long Job',
    schedule: '0 9 * * *', command: wrapped, enabled: true }], timers: [] });
  assert.equal(long.cron.length, 1);
  assert.equal(core.parseImport(JSON.stringify(long)).cron[0].command, wrapped);
});

test('detail-limited parse stays fast on a huge never-occurring crontab', () => {
  let text = '';
  for (let i = 0; i < 20000; i++) text += '0 0 30 2 * /bin/true\n';
  const start = performance.now();
  const parsed = core.parseCrontab(text, { detailLimit: 5000 });
  const ms = performance.now() - start;
  assert.equal(parsed.entries.length, 20000);
  assert.ok(parsed.entries[0].explanation);
  assert.equal(parsed.entries[19999].explanation, '');
  assert.ok(ms < 1500, `parse took ${ms}ms`);
});

/* ---------- service-level regressions ---------- */
function makeService({ cronAvailable = true, files = {}, toggleCheck = 'enabled',
  listTimersOut = '' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fresh2-home-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fresh2-data-'));
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(unitDir, name), content);
  }
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'crontab' && args[0] === '-l') {
      return cronAvailable ? { code: 0, out: '0 9 * * * /bin/true\n', err: '' }
        : { code: -1, out: '', err: 'ENOENT crontab not found' };
    }
    if (cmd === 'crontab') return { code: 0, out: '', err: '' };
    if (args.includes('is-system-running')) return { code: 0, out: 'running', err: '' };
    if (args.includes('list-timers')) return { code: 0, out: listTimersOut, err: '' };
    if (args.includes('show')) return { code: 0, out: '', err: '' };
    if (args.includes('is-enabled')) {
      return { code: toggleCheck ? 0 : 1, out: toggleCheck, err: '' };
    }
    return { code: 0, out: '', err: '' };
  };
  return { service: createService({ home, dataDir, run,
    notifySendAvailable: true, flockAvailable: true }), unitDir, calls };
}

test('timers-only import works without a crontab command', async () => {
  const backup = JSON.stringify({ app: 'CronForge', version: 1,
    cron: [{ name: 'Job', schedule: '0 9 * * *', command: '/bin/true', enabled: true }],
    timers: [{ unitBase: 't1', description: 'T1', onCalendar: 'daily',
      execStart: '/bin/true', persistent: true, enabled: true }],
    cronEnv: [{ name: 'PATH', value: '/usr/bin:/bin' }] });
  const { service, unitDir, calls } = makeService({ cronAvailable: false });
  const plan = await service.plan({ kind: 'import', text: backup });
  assert.match(plan.preview, /will NOT be imported/);
  assert.match(plan.preview, /crontab is not changed/);
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.match(result.message, /Imported 1 of 1/);
  assert.ok(fs.existsSync(path.join(unitDir, 't1.timer')));
  assert.ok(!calls.some(c => c.startsWith('crontab ') && !c.startsWith('crontab -l')),
    calls.join('\n'));
});

test('export discloses truncated and external timers', async () => {
  const files = {};
  for (let i = 0; i < 1005; i++) {
    const b = 't' + String(i).padStart(4, '0');
    files[`${b}.timer`] = `[Unit]\nDescription=X\n[Timer]\nOnCalendar=daily\nUnit=${b}.service\n[Install]\nWantedBy=timers.target\n`;
    files[`${b}.service`] = '[Unit]\nDescription=X\n[Service]\nType=oneshot\nExecStart=/bin/true\n';
  }
  const { service } = makeService({ files,
    listTimersOut: 'x y z ext.timer ext.service\n' });
  const data = JSON.parse(await service.exportData());
  assert.ok(data.skipped.some(s => /5 more systemd timers/.test(s.label)));
  assert.ok(data.skipped.some(s => /external systemd timer/.test(s.label)));
});

test('unsupported unit name is read-only in snapshot; toggle verifies state', async () => {
  const files = {
    'Foo_Bar.timer': '[Unit]\nDescription=Bad\n[Timer]\nOnCalendar=daily\nUnit=Foo_Bar.service\n',
    'x.timer': '[Timer]\nOnCalendar=daily\nUnit=x.service\n',
    'x.service': '[Service]\nType=oneshot\nExecStart=/bin/true\n',
  };
  const { service } = makeService({ files, toggleCheck: '' });
  const snap = await service.snapshot();
  assert.equal(snap.timers.find(t => t.unitBase === 'Foo_Bar').unsupported, true);
  assert.equal(snap.timers.find(t => t.unitBase === 'x').unsupported, false);
  const plan = await service.plan({ kind: 'timer-toggle', unitBase: 'x', enabled: true });
  await assert.rejects(() => service.execute(plan.token), /could not verify/);
});

test('renderer caps long lists, guards env delete, warns on backup secrets', () => {
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(app, /items\.slice\(0, 200\)/);
  assert.match(app, /env\.slice\(0, 200\)/);
  assert.match(app, /Showing the first/);
  assert.match(app, /data-env-delete[\s\S]{0,400}envDirty/);
  assert.match(app, /Keep the backup file private/);
  assert.match(app, /item\.unsupported/);
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /resolveHelperCommand\('\/usr\/bin\/notify-send'\)/);
  assert.match(main, /resolveHelperCommand\('\/usr\/bin\/flock'\)/);
});

test('version 1.0.14 everywhere and credit text absent', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.14');
  for (const file of ['README.md', 'GUIDE.md', 'CHANGELOG.md',
    'RELEASE_NOTES.md', 'app.js']) {
    assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes('1.0.14'), file);
  }
  for (const file of ['index.html', 'app.js', 'README.md', 'GUIDE.md',
    'CHANGELOG.md', 'RELEASE_NOTES.md', 'package.json']) {
    assert.ok(!/by A\.R\.J/i.test(fs.readFileSync(path.join(root, file), 'utf8')), file);
  }
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal((html.match(/class="arj-links"/g) || []).length, 1);
  assert.match(html, /© A\.R\.J/);
});
