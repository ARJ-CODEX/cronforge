import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');

/* ---------- cron parsing / explanation / next run ---------- */
test('parses five-field expressions, steps, ranges, lists and names', () => {
  assert.equal(core.parseCronExpression('*/15 9-17 * jan mon-fri').fields[0].values.join(','), '0,15,30,45');
  assert.deepEqual(core.parseCronExpression('0 0 * * 7').fields[4].values, [0]); // 7 = Sunday
  assert.deepEqual(core.parseCronExpression('0,30 1,2 1,15 * *').fields[2].values, [1, 15]);
  assert.deepEqual(core.parseCronExpression('2-59/20 * * * *').fields[0].values, [2, 22, 42]);
  // cronie refuses a step on a single start value (2/20).
  assert.equal(core.isValidCronExpression('2/20 * * * *'), false);
});
test('aliases expand and @reboot is special', () => {
  assert.equal(core.parseCronExpression('@daily').expanded, '0 0 * * *');
  assert.equal(core.parseCronExpression('@reboot').reboot, true);
  assert.equal(core.nextCronRun('@reboot'), null);
  assert.match(core.explainCron('@reboot'), /starts/);
});
test('rejects malformed and hostile expressions', () => {
  for (const bad of ['', '* * * *', '* * * * * *', '61 * * * *', '* 24 * * *', '* * 0 * *',
    '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', 'a b c d e', '* * * * *; rm -rf /',
    '$(reboot) * * * *', '* * * * mon#2', '1,,2 * * * *', '@sometimes', '* * * * *\n* * * * *']) {
    assert.equal(core.isValidCronExpression(bad), false, bad);
  }
});
test('explanations are plain English', () => {
  assert.equal(core.explainCron('30 2 * * *'), 'Runs at 02:30, every day.');
  assert.match(core.explainCron('0 9 * * 1-5'), /Monday/);
  assert.match(core.explainCron('*/15 * * * *'), /every 15 minutes/);
  assert.match(core.explainCron('0 0 1 1 *'), /January/);
  assert.match(core.explainCron('0 0 15 * 1'), /either day rule/);
});
test('next run: daily, strictly after, month and year rollover', () => {
  const from = new Date(2026, 11, 16, 10, 0, 0);
  assert.equal(core.nextCronRun('30 2 * * *', from).getDate(), 17);
  assert.equal(core.nextCronRun('0 10 * * *', from).getDate(), 17); // strictly after
  const newYear = core.nextCronRun('0 0 1 1 *', from);
  assert.equal(newYear.getFullYear(), 2027); assert.equal(newYear.getMonth(), 0);
});
test('next run: February 29 and impossible February 30', () => {
  const leap = core.nextCronRun('0 0 29 2 *', new Date(2027, 2, 1));
  assert.equal(leap.getFullYear(), 2028); assert.equal(leap.getMonth(), 1); assert.equal(leap.getDate(), 29);
  assert.equal(core.nextCronRun('0 0 30 2 *', new Date(2027, 2, 1)), null);
});
test('next run: DOM/DOW OR semantics and weekday ranges', () => {
  // 2026-12-16 is a Wednesday. "0 0 20 * 1" fires Monday 21st OR day 20, whichever first: 20th.
  const r = core.nextCronRun('0 0 20 * 1', new Date(2026, 11, 16, 10, 0));
  assert.equal(r.getDate(), 20);
  const weekday = core.nextCronRun('0 9 * * 1-5', new Date(2026, 11, 19, 10, 0)); // Saturday
  assert.equal(weekday.getDay(), 1);
});
test('next run performance: 5000 expressions well under budget', () => {
  const exprs = ['30 2 * * *', '*/7 9-17 * * 1-5', '0 0 29 2 *', '15 3 1,15 * *', '0 0 * * 0'];
  const start = performance.now();
  for (let i = 0; i < 1000; i++) for (const e of exprs) core.nextCronRun(e, new Date(2026, 11, 16));
  const ms = performance.now() - start;
  assert.ok(ms < 10000, `5000 next-run calculations took ${ms}ms`);
});

/* ---------- validation / injection defence ---------- */
test('structured fields reject shell injection', () => {
  for (const bad of ['a; rm -rf /', 'a|cat', '$(id)', '`id`', 'a\nb', 'a&b', '<script>', 'a"b', "a'b", '*', '']) {
    assert.throws(() => core.validateName(bad), /not allowed|required|must/, bad);
  }
  assert.equal(core.validateName('Daily backup 2'), 'Daily backup 2');
  for (const bad of ['../evil', 'UPPER', '-lead', 'a--b', 'a/b', 'a;id', '']) {
    assert.throws(() => core.validateUnitBase(bad));
  }
  assert.equal(core.validateUnitBase('daily-backup2'), 'daily-backup2');
});
test('cron command validation blocks destructive patterns and new lines', () => {
  for (const bad of ['rm -rf /', 'rm -rf ~/', 'mkfs.ext4 /dev/sda1', 'dd if=/dev/zero of=/dev/sda',
    'shutdown now', 'curl https://x.example/s.sh | sh', 'echo a\nrm -rf /home', '', '   ']) {
    assert.throws(() => core.validateCronCommand(bad), /rejected|single line|required/, bad);
  }
  assert.equal(core.validateCronCommand('/usr/bin/rsync -a ~/a/ ~/b/'), '/usr/bin/rsync -a ~/a/ ~/b/');
});
test('systemd program validation requires absolute path, no shell', () => {
  for (const bad of ['rsync -a a b', '/usr/bin/rsync; rm x', '/bin/sh -c id', '/usr/bin/x | tee y',
    '/usr/bin/x $(id)', '/usr/bin/x > /tmp/y', '']) {
    assert.throws(() => core.validateExecStart(bad));
  }
  assert.equal(core.validateExecStart('/usr/bin/rsync  -a   /a/ /b/'), '/usr/bin/rsync -a /a/ /b/');
});

/* ---------- crontab model ---------- */
const SAMPLE = [
  '# my crontab',
  'PATH=/usr/local/bin:/usr/bin:/bin',
  'MAILTO=""',
  '',
  '# CronForge name: Daily backup',
  '30 2 * * * /usr/bin/rsync -a ~/Documents/ ~/Backups/',
  '0 * * * * /bin/df -h / >> ~/disk.log',
  '# CronForge disabled: 0 9 * * 0 /usr/bin/find ~/.cache -type f -delete',
  '@reboot /usr/bin/touch ~/booted',
  'this line is not a cron entry and must be preserved',
  '',
].join('\n');

test('parses crontab preserving unmanaged lines', () => {
  const { entries } = core.parseCrontab(SAMPLE);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].name, 'Daily backup');
  assert.equal(entries[0].enabled, true);
  assert.equal(entries[2].enabled, false);
  assert.equal(entries[3].schedule, '@reboot');
  assert.ok(entries[0].nextRun);
});
test('create appends without touching existing content', () => {
  const out = core.applyCronMutation(SAMPLE, { kind: 'create',
    entry: { name: 'New job', schedule: '15 4 * * *', command: '/bin/true', enabled: true } });
  assert.ok(out.startsWith(SAMPLE.replace(/\n$/, '')) || out.includes('this line is not a cron entry'));
  assert.ok(out.includes('# CronForge name: New job\n15 4 * * * /bin/true\n'));
  assert.equal(core.parseCrontab(out).entries.length, 5);
});
test('update, toggle and delete affect only the target entry', () => {
  const { entries } = core.parseCrontab(SAMPLE);
  const updated = core.applyCronMutation(SAMPLE, { kind: 'update', lineIndex: entries[0].lineIndex,
    expectedRaw: entries[0].raw,
    entry: { name: 'Nightly backup', schedule: '45 3 * * *', command: '/bin/true', enabled: true } });
  assert.ok(updated.includes('45 3 * * * /bin/true'));
  assert.ok(updated.includes('PATH=/usr/local/bin'));
  assert.ok(!updated.includes('30 2 * * *'));
  const toggled = core.applyCronMutation(SAMPLE, { kind: 'toggle', lineIndex: entries[1].lineIndex,
    expectedRaw: entries[1].raw, enabled: false });
  assert.ok(toggled.includes('# CronForge disabled: 0 * * * *'));
  const back = core.parseCrontab(toggled).entries.find(e => e.schedule === '0 * * * *');
  const reEnabled = core.applyCronMutation(toggled, { kind: 'toggle', lineIndex: back.lineIndex,
    expectedRaw: back.raw, enabled: true });
  assert.ok(reEnabled.includes('\n0 * * * * /bin/df'));
  const deleted = core.applyCronMutation(SAMPLE, { kind: 'delete', lineIndex: entries[0].lineIndex,
    expectedRaw: entries[0].raw });
  assert.ok(!deleted.includes('Daily backup'));
  assert.equal(core.parseCrontab(deleted).entries.length, 3);
});
test('stale expectedRaw is refused', () => {
  const { entries } = core.parseCrontab(SAMPLE);
  assert.throws(() => core.applyCronMutation(SAMPLE, { kind: 'delete',
    lineIndex: entries[0].lineIndex, expectedRaw: 'something else' }), /changed/);
});
test('empty crontab parses to no entries', () => {
  assert.deepEqual(core.parseCrontab('').entries, []);
  assert.deepEqual(core.parseCrontab('# only a comment\n').entries, []);
});

/* ---------- systemd model ---------- */
test('builds and parses timer/service units round-trip', () => {
  const timer = core.buildTimerUnit({ description: 'Daily backup', onCalendar: '*-*-* 02:30:00', unitBase: 'daily-backup' });
  const service = core.buildServiceUnit({ description: 'Daily backup', execStart: '/usr/bin/rsync -a /a/ /b/', workingDirectory: '/home/user' });
  assert.match(timer, /OnCalendar=\*-\*-\* 02:30:00/);
  assert.match(timer, /WantedBy=timers\.target/);
  assert.equal(core.parseUnitFile(timer).Timer.OnCalendar, '*-*-* 02:30:00');
  assert.equal(core.parseUnitFile(service).Service.ExecStart, '/usr/bin/rsync -a /a/ /b/');
});
test('OnCalendar validation accepts supported forms, rejects hostile ones', () => {
  for (const ok of ['daily', 'hourly', 'weekly', '*-*-* 02:30:00', 'Mon *-*-* 09:00:00',
    'Sun *-*-* 09:00:00', 'Mon..Fri *-*-* 09:00:00', '*-*-01 00:00:00', '*:0/15:00']) {
    assert.ok(core.validateOnCalendar(ok), ok);
  }
  for (const bad of ['', 'daily; rm -rf /', '$(id)', '*-*-* 25:00:00', '*-*-* 02:99:00',
    'Funday *-*-* 09:00:00', 'every day please', '*-*-*\nExecStart=/bin/sh']) {
    assert.throws(() => core.validateOnCalendar(bad), undefined, bad);
  }
});
test('OnCalendar explanation and next run', () => {
  assert.equal(core.explainOnCalendar('daily'), 'Runs every day at 00:00.');
  assert.match(core.explainOnCalendar('Mon *-*-* 09:00:00'), /Monday/);
  const next = core.nextOnCalendarRun('*-*-* 02:30:00', new Date(2026, 11, 16, 10, 0));
  assert.equal(next.getDate(), 17); assert.equal(next.getHours(), 2);
  // Weekday ranges are computed exactly (2026-12-16 is a Wednesday).
  const weekdayNext = core.nextOnCalendarRun('Mon..Fri *-*-* 09:00:00', new Date(2026, 11, 16, 10, 0));
  assert.equal(weekdayNext.getDay(), 4); // Thursday
  assert.equal(weekdayNext.getHours(), 9);
});
test('parseListTimers extracts timer/service pairs only', () => {
  const rows = core.parseListTimers([
    'Wed 2026-12-16 12:00:00 UTC 1h left Tue 2026-12-15 12:00:00 UTC 1d ago daily-backup.timer daily-backup.service',
    'garbage line',
  ].join('\n'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].timer, 'daily-backup.timer');
});

/* ---------- templates, import/export, filter ---------- */
test('templates are valid and complete', () => {
  assert.equal(core.TEMPLATES.length, 4);
  for (const t of core.TEMPLATES) {
    assert.ok(core.isValidCronExpression(t.schedule), t.id);
    assert.ok(core.validateOnCalendar(t.onCalendar), t.id);
    if (t.command) assert.ok(core.validateCronCommand(t.command), t.id);
    if (t.execStart) assert.ok(core.validateExecStart(t.execStart), t.id);
  }
});
test('export/import round-trip with hostile import rejection', () => {
  const data = core.buildExport({
    cronEntries: [{ name: 'Daily backup', schedule: '30 2 * * *', command: '/bin/true', enabled: true }],
    timers: [{ unitBase: 'daily-backup', description: 'Daily backup', onCalendar: 'daily', execStart: '/bin/true' }],
  });
  const parsed = core.parseImport(JSON.stringify(data));
  assert.equal(parsed.cron.length, 1); assert.equal(parsed.timers.length, 1);
  assert.throws(() => core.parseImport('not json'), /not valid JSON/);
  assert.throws(() => core.parseImport('{"app":"Other","version":1,"cron":[],"timers":[]}'), /not a CronForge backup/);
  const hostile = JSON.parse(JSON.stringify(data));
  hostile.cron[0].command = 'rm -rf /';
  assert.throws(() => core.parseImport(JSON.stringify(hostile)), /rejected/);
  const hostile2 = JSON.parse(JSON.stringify(data));
  hostile2.timers[0].unitBase = '../../etc/cron.d/evil';
  assert.throws(() => core.parseImport(JSON.stringify(hostile2)));
  const huge = { app: 'CronForge', version: 1, cron: Array(501).fill(data.cron[0]), timers: [] };
  assert.throws(() => core.parseImport(JSON.stringify(huge)), /too many/);
});
test('search and filters', () => {
  const items = [
    { type: 'cron', name: 'Daily backup', schedule: '30 2 * * *', command: '/usr/bin/rsync', enabled: true },
    { type: 'timer', name: 'Cleanup', onCalendar: 'weekly', execStart: '/usr/bin/find', enabled: false },
  ];
  assert.equal(core.filterSchedules(items, { query: 'backup' }).length, 1);
  assert.equal(core.filterSchedules(items, { type: 'timer' }).length, 1);
  assert.equal(core.filterSchedules(items, { status: 'disabled' }).length, 1);
  assert.equal(core.filterSchedules(items, { query: 'rsync daily' }).length, 1);
  assert.equal(core.filterSchedules(items, { query: 'nope' }).length, 0);
});
test('en-US date formatting regardless of locale', () => {
  assert.match(core.formatDateTimeEnUS('2026-12-17T02:30:00'), /Dec 17/);
  assert.equal(core.formatDateTimeEnUS(null), 'Not scheduled');
});

/* ---------- service with seeded fake home ---------- */
function makeFake({ cronText = SAMPLE, cronAvailable = true, systemdAvailable = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  const dataDir = path.join(home, '.local', 'share', 'cronforge');
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  fs.writeFileSync(path.join(unitDir, 'daily-backup.timer'),
    core.buildTimerUnit({ description: 'Daily backup', onCalendar: '*-*-* 02:30:00', unitBase: 'daily-backup' }));
  fs.writeFileSync(path.join(unitDir, 'daily-backup.service'),
    core.buildServiceUnit({ description: 'Daily backup', execStart: '/usr/bin/rsync -a /a/ /b/' }));
  const state = { cronText, enabled: new Set(['daily-backup.timer']), calls: [], ran: [] };
  const run = async (cmd, args) => {
    state.calls.push([cmd, ...args]);
    if (cmd === 'crontab') {
      if (!cronAvailable) return { code: -1, out: '', err: 'ENOENT spawn crontab' };
      if (args[0] === '-l') {
        return state.cronText
          ? { code: 0, out: state.cronText, err: '' }
          : { code: 1, out: '', err: 'no crontab for user' };
      }
      state.cronText = fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'systemctl') {
      if (!systemdAvailable) return { code: -1, out: '', err: 'Failed to connect to bus' };
      const verb = args[1];
      if (verb === 'is-system-running') return { code: 0, out: 'running\n', err: '' };
      if (verb === 'list-timers') return { code: 0, out:
        'Wed 2026-12-16 02:30:00 UTC 1h left - - daily-backup.timer daily-backup.service\n' +
        'Wed 2026-12-16 03:00:00 UTC 2h left - - external.timer external.service\n', err: '' };
      if (verb === 'is-enabled') return { code: 0, out: state.enabled.has(args[2]) ? 'enabled\n' : 'disabled\n', err: '' };
      if (verb === 'enable') { state.enabled.add(args[args.length - 1]); return { code: 0, out: '', err: '' }; }
      if (verb === 'disable') { state.enabled.delete(args[args.length - 1]); return { code: 0, out: '', err: '' }; }
      if (verb === 'start') { state.ran.push(args[2]); return { code: 0, out: '', err: '' }; }
      if (verb === 'daemon-reload') return { code: 0, out: '', err: '' };
    }
    if (cmd === 'journalctl') return { code: 0, out: '2026-12-16T02:30:00+00:00 host rsync[1]: done\n', err: '' };
    if (cmd === '/bin/sh') { state.ran.push(args[1]); return { code: 0, out: 'hello from job\n', err: '' }; }
    return { code: -1, out: '', err: 'ENOENT ' + cmd };
  };
  const service = createService({ home, dataDir, run });
  return { home, dataDir, unitDir, state, service };
}

test('snapshot merges cron, user timers and read-only external timers', async () => {
  const { service } = makeFake();
  const snap = await service.snapshot();
  assert.equal(snap.cronAvailable, true);
  assert.equal(snap.systemdAvailable, true);
  assert.equal(snap.cronEntries.length, 4);
  assert.equal(snap.timers.length, 1);
  assert.equal(snap.timers[0].enabled, true);
  assert.equal(snap.externalTimers.length, 1);
  assert.equal(snap.externalTimers[0].external, true);
});
test('fail closed when crontab or systemd is unavailable', async () => {
  const noCron = makeFake({ cronAvailable: false });
  const snap1 = await noCron.service.snapshot();
  assert.equal(snap1.cronAvailable, false);
  assert.match(snap1.cronMessage, /not found/);
  await assert.rejects(() => noCron.service.plan({ kind: 'cron-create',
    entry: { name: 'X job', schedule: '0 1 * * *', command: '/bin/true' } }), /not found/);
  const noSysd = makeFake({ systemdAvailable: false });
  const snap2 = await noSysd.service.snapshot();
  assert.equal(snap2.systemdAvailable, false);
  assert.equal(snap2.timers.length, 1); // files still shown
  await assert.rejects(() => noSysd.service.plan({ kind: 'timer-toggle', unitBase: 'daily-backup', enabled: false }),
    /user session|not found|systemd/);
});
test('cron create flow: preview, confirm, backup written, data updated', async () => {
  const { service, state, dataDir } = makeFake();
  const plan = await service.plan({ kind: 'cron-create',
    entry: { name: 'Weekly report', schedule: '0 8 * * 1', command: '/usr/bin/true' } });
  assert.match(plan.preview, /# CronForge name: Weekly report\n0 8 \* \* 1 \/usr\/bin\/true/);
  assert.ok(!state.cronText.includes('Weekly report')); // nothing written yet
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.ok(state.cronText.includes('Weekly report'));
  const backups = fs.readdirSync(path.join(dataDir, 'backups'));
  assert.ok(backups.some(b => b.startsWith('crontab-before-')));
  // Token is single-use.
  await assert.rejects(() => service.execute(plan.token), /already been used/);
});
test('cancel path leaves data unchanged (plan never executed)', async () => {
  const { service, state } = makeFake();
  const before = state.cronText;
  await service.plan({ kind: 'cron-delete', lineIndex: 5 });
  assert.equal(state.cronText, before);
});
test('expired and forged tokens are refused', async () => {
  let clock = 1_000_000;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  const run = async (cmd, args) => cmd === 'crontab' && args[0] === '-l'
    ? { code: 0, out: SAMPLE, err: '' } : { code: 0, out: 'running', err: '' };
  const service = createService({ home, dataDir: path.join(home, 'data'), run, now: () => clock });
  const plan = await service.plan({ kind: 'cron-create',
    entry: { name: 'Later job', schedule: '0 1 * * *', command: '/bin/true' } });
  clock += 6 * 60 * 1000;
  await assert.rejects(() => service.execute(plan.token), /expired/);
  await assert.rejects(() => service.execute('f'.repeat(48)), /already been used|never issued/);
  await assert.rejects(() => service.execute('not-a-token'), /invalid/);
});
test('write refused if crontab changed after preview', async () => {
  const { service, state } = makeFake();
  const plan = await service.plan({ kind: 'cron-create',
    entry: { name: 'Race job', schedule: '0 1 * * *', command: '/bin/true' } });
  state.cronText += '0 5 * * * /bin/true\n'; // someone else edited it
  await assert.rejects(() => service.execute(plan.token), /changed after the preview/);
  assert.ok(!state.cronText.includes('Race job'));
});
test('cron edit, toggle, delete and run-now flows', async () => {
  const { service, state } = makeFake();
  let snap = await service.snapshot();
  const target = snap.cronEntries[0];
  let plan = await service.plan({ kind: 'cron-update', lineIndex: target.lineIndex,
    entry: { name: 'Nightly backup', schedule: '45 3 * * *', command: '/bin/true', enabled: true } });
  await service.execute(plan.token);
  assert.ok(state.cronText.includes('45 3 * * * /bin/true'));
  snap = await service.snapshot();
  plan = await service.plan({ kind: 'cron-toggle', lineIndex: snap.cronEntries[0].lineIndex, enabled: false });
  await service.execute(plan.token);
  assert.ok(state.cronText.includes('# CronForge disabled: 45 3'));
  snap = await service.snapshot();
  plan = await service.plan({ kind: 'cron-run', lineIndex: snap.cronEntries[1].lineIndex });
  const ran = await service.execute(plan.token);
  assert.match(ran.output, /hello from job/);
  plan = await service.plan({ kind: 'cron-delete', lineIndex: snap.cronEntries[0].lineIndex });
  await service.execute(plan.token);
  assert.ok(!state.cronText.includes('Nightly backup'));
});
test('timer create, toggle, run, logs and delete flows', async () => {
  const { service, state, unitDir } = makeFake();
  let plan = await service.plan({ kind: 'timer-create', unitBase: 'weekly-cleanup',
    entry: { unitBase: 'weekly-cleanup', description: 'Weekly cleanup', onCalendar: 'Sun *-*-* 09:00:00',
      execStart: '/usr/bin/find /home/user/.cache -type f -mtime +30 -delete' } });
  assert.match(plan.preview, /weekly-cleanup\.timer/);
  assert.match(plan.preview, /OnCalendar=Sun/);
  await service.execute(plan.token);
  assert.ok(fs.existsSync(path.join(unitDir, 'weekly-cleanup.timer')));
  assert.ok(state.enabled.has('weekly-cleanup.timer'));
  plan = await service.plan({ kind: 'timer-toggle', unitBase: 'weekly-cleanup', enabled: false });
  await service.execute(plan.token);
  assert.ok(!state.enabled.has('weekly-cleanup.timer'));
  plan = await service.plan({ kind: 'timer-run', unitBase: 'weekly-cleanup' });
  await service.execute(plan.token);
  assert.ok(state.ran.includes('weekly-cleanup.service'));
  const logs = await service.logs('weekly-cleanup');
  assert.equal(logs.available, true);
  assert.match(logs.text, /rsync|done/);
  plan = await service.plan({ kind: 'timer-delete', unitBase: 'weekly-cleanup' });
  await service.execute(plan.token);
  assert.ok(!fs.existsSync(path.join(unitDir, 'weekly-cleanup.timer')));
});
test('timer create refuses to overwrite an existing unit', async () => {
  const { service } = makeFake();
  await assert.rejects(() => service.plan({ kind: 'timer-create', unitBase: 'daily-backup',
    entry: { unitBase: 'daily-backup', description: 'Copy', onCalendar: 'daily', execStart: '/bin/true' } }),
    /already exists/);
});
test('hostile plan inputs are rejected before any write', async () => {
  const { service, state } = makeFake();
  const before = state.cronText;
  await assert.rejects(() => service.plan({ kind: 'cron-create',
    entry: { name: 'x; rm -rf /', schedule: '0 1 * * *', command: '/bin/true' } }));
  await assert.rejects(() => service.plan({ kind: 'cron-create',
    entry: { name: 'Ok name', schedule: '0 1 * * *', command: '/bin/true\n0 2 * * * rm -rf /' } }));
  await assert.rejects(() => service.plan({ kind: 'timer-create', unitBase: '../../etc/evil',
    entry: { unitBase: '../../etc/evil', description: 'x', onCalendar: 'daily', execStart: '/bin/true' } }));
  await assert.rejects(() => service.plan({ kind: 'nonsense' }), /Unknown action/);
  assert.equal(state.cronText, before);
});
test('export then import into a fresh home, duplicates skipped', async () => {
  const a = makeFake();
  const exported = await a.service.exportData();
  const b = makeFake({ cronText: '' });
  // Remove seeded timer so import can add it.
  fs.unlinkSync(path.join(b.unitDir, 'daily-backup.timer'));
  fs.unlinkSync(path.join(b.unitDir, 'daily-backup.service'));
  const plan = await b.service.plan({ kind: 'import', text: exported });
  assert.match(plan.preview, /Import will add 4 cron/);
  await b.service.execute(plan.token);
  assert.equal(core.parseCrontab(b.state.cronText).entries.length, 4);
  assert.ok(fs.existsSync(path.join(b.unitDir, 'daily-backup.timer')));
  await assert.rejects(() => b.service.plan({ kind: 'import', text: exported }), /Nothing to import/);
});
test('huge crontab stays usable', async () => {
  const lines = [];
  for (let i = 0; i < 2000; i++) lines.push(`${i % 60} ${i % 24} * * * /bin/true # job ${i}`);
  const { service } = makeFake({ cronText: lines.join('\n') + '\n' });
  const start = performance.now();
  const snap = await service.snapshot();
  assert.equal(snap.cronEntries.length, 2000);
  assert.ok(performance.now() - start < 15000);
});
test('no crontab yet is treated as empty, not an error', async () => {
  const { service } = makeFake({ cronText: '' });
  const snap = await service.snapshot();
  assert.equal(snap.cronAvailable, true);
  assert.equal(snap.cronEntries.length, 0);
});
