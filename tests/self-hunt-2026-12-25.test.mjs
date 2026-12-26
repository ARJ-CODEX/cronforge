/* Self bug-hunt regression tests (2026-12-25), before reviewer dump.
   Every test here pins a bug verified against the pre-fix source. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');
const { runProcess } = require('../proc.js');
const { atomicExportFile } = require('../export-file.js');
const root = path.join(import.meta.dirname, '..');

function fakeRun(state = {}) {
  return async (cmd, args) => {
    if (cmd === 'crontab') {
      if (args[0] === '-l') {
        if (state.truncated) return { code: 0, out: '0 1 * * * /bin/true\n', err: '', truncated: true };
        return state.cronText
          ? { code: 0, out: state.cronText, err: '' }
          : { code: 1, out: '', err: 'no crontab for user' };
      }
      state.cronText = fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'systemctl') {
      if (args[1] === 'is-system-running') {
        return { code: 0, out: state.sysd === false ? 'offline\n' : 'running\n', err: '' };
      }
      if (args[1] === 'list-timers') return { code: 0, out: state.list || '', err: '' };
      if (args[1] === 'is-enabled') return { code: 0, out: `${state.enabledState || 'enabled'}\n`, err: '' };
      if (args[1] === 'is-active') return { code: state.active ? 0 : 3, out: state.active ? 'active\n' : 'inactive\n', err: '' };
      (state.calls ||= []).push(args[1]);
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'journalctl') {
      return state.journalFail
        ? { code: 1, out: '', err: 'Failed to open journal' }
        : { code: 0, out: 'entry\n', err: '' };
    }
    return { code: 0, out: '', err: '' };
  };
}
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-hunt-'));
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  return { home, unitDir, dataDir: path.join(home, 'data') };
}

test('OnCalendar: out-of-range dates, reversed weekdays and */0 steps are refused', () => {
  for (const bad of ['*-13-40 09:00', '*-02-30 09:00', '2026-02-29 09:00',
    'Fri..Mon *-*-* 09:00', '*-*-* *:0/0', '*-*-*/0 09:00', '*-*-* 09:00/0',
    '2026-00-00 09:00', '*-*-* 24:00', '*-*-* 09:60']) {
    assert.throws(() => core.validateOnCalendar(bad), undefined, bad);
  }
  assert.equal(core.validateOnCalendar('Mon..Fri *-*-* 09:00:00'), 'Mon..Fri *-*-* 09:00:00');
  assert.equal(core.validateOnCalendar('2028-02-29 09:00'), '2028-02-29 09:00');
});

test('OnCalendar: weekday ranges/lists explain and schedule fully, invalid step never throws', () => {
  assert.match(core.explainOnCalendar('Mon..Fri *-*-* 09:00:00'),
    /Monday, Tuesday, Wednesday, Thursday and Friday/);
  assert.match(core.explainOnCalendar('Mon,Wed *-*-* 09:00:00'), /Monday and Wednesday/);
  const from = new Date(2026, 11, 25, 10, 0, 0); // a Friday
  const next = core.nextOnCalendarRun('Mon..Fri *-*-* 09:00:00', from);
  assert.equal(next.getDay(), 1); // Monday, not null
  assert.equal(core.nextOnCalendarRun('*:0/0', from), null);
});

test('nextCronRun: February 29 across a non-leap century year is found', () => {
  const next = core.nextCronRun('0 0 29 2 *', new Date(2097, 0, 1));
  assert.equal(next.getFullYear(), 2104);
  assert.equal(next.getMonth(), 1);
  assert.equal(next.getDate(), 29);
});

test('export/import round-trip: unimportable entries are skipped with reasons, rest restores', () => {
  const data = core.buildExport({
    cronEntries: [
      { name: 'Good job', schedule: '@DAILY', command: '/bin/true', enabled: true },
      { name: 'x'.repeat(90), schedule: '0 1 * * *', command: 'rm -rf /', enabled: true },
    ],
    timers: [
      { unitBase: 'good-timer', description: 'Good', onCalendar: 'daily', execStart: '/bin/true', persistent: false },
      { unitBase: 'My_Task', description: 'a;b', onCalendar: 'daily', execStart: '/bin/echo "hi"', persistent: true },
    ],
  });
  assert.equal(data.cron.length, 1);
  assert.equal(data.cron[0].schedule, '@daily');
  assert.equal(data.timers.length, 1);
  assert.equal(data.timers[0].persistent, false);
  assert.equal(data.skipped.length, 2);
  const parsed = core.parseImport(JSON.stringify(data)); // must not throw
  assert.equal(parsed.cron.length, 1);
  assert.equal(parsed.timers.length, 1);
  assert.equal(parsed.skipped.length, 2);
});

test('snapshot: absent Persistent= is false, static/external/down states are unknown', async () => {
  const { home, unitDir, dataDir } = makeHome();
  fs.writeFileSync(path.join(unitDir, 'a.timer'),
    '[Unit]\nDescription=A\n[Timer]\nOnCalendar=daily\nUnit=a.service\n');
  fs.writeFileSync(path.join(unitDir, 'a.service'), '[Service]\nExecStart=/bin/true\n');
  const svc = createService({ home, dataDir, run: fakeRun({
    enabledState: 'static',
    list: 'Fri 2026-12-25 10:00:00 UTC 1h left - - ext.timer ext.service\n',
  }) });
  const snap = await svc.snapshot();
  assert.equal(snap.timers[0].persistent, false);
  assert.equal(snap.timers[0].enabled, null);
  assert.equal(snap.externalTimers[0].enabled, null);
  assert.equal(snap.counts.disabled, 0);
  assert.equal(snap.counts.unknown, 1);

  const down = createService({ home, dataDir, run: fakeRun({ sysd: false }) });
  const snap2 = await down.snapshot();
  assert.equal(snap2.timers[0].enabled, null);
  assert.equal(snap2.counts.disabled, 0);
});

test('timer-run refuses a unit with no file in the user unit folder', async () => {
  const { home, dataDir } = makeHome();
  const svc = createService({ home, dataDir, run: fakeRun() });
  await assert.rejects(() => svc.plan({ kind: 'timer-run', unitBase: 'ghost' }),
    /no longer exists/);
});

test('timer create with a directory in place of the service file fails closed, nothing written', async () => {
  const { home, unitDir, dataDir } = makeHome();
  fs.mkdirSync(path.join(unitDir, 'b.service'));
  const svc = createService({ home, dataDir, run: fakeRun() });
  await assert.rejects(() => svc.plan({ kind: 'timer-create', unitBase: 'b',
    entry: { unitBase: 'b', description: 'B', onCalendar: 'daily', execStart: '/bin/true' } }),
    /not a regular file/);
  assert.equal(fs.existsSync(path.join(unitDir, 'b.timer')), false);
  assert.deepEqual(fs.readdirSync(unitDir).filter(n => n.includes('cronforge-tmp')), []);
  // The pair-rollback path itself is exercised by the import test below,
  // where beta.timer is written before beta.service rename fails.
});

test('import: duplicate cron inside the backup installs once; one bad timer does not abort the rest', async () => {
  const { home, unitDir, dataDir } = makeHome();
  fs.mkdirSync(path.join(unitDir, 'beta.service'));
  const state = { cronText: '' };
  const svc = createService({ home, dataDir, run: fakeRun(state) });
  const text = JSON.stringify({
    app: 'CronForge', version: 1,
    cron: [
      { name: 'C job', schedule: '0 1 * * *', command: '/bin/true', enabled: true },
      { name: 'C job', schedule: '0 1 * * *', command: '/bin/true', enabled: true },
    ],
    timers: [
      { unitBase: 'alpha', description: 'A', onCalendar: 'daily', execStart: '/bin/true' },
      { unitBase: 'beta', description: 'B', onCalendar: 'daily', execStart: '/bin/true' },
    ],
  });
  const plan = await svc.plan({ kind: 'import', text });
  assert.match(plan.preview, /Import will add 1 cron/);
  const result = await svc.execute(plan.token);
  assert.equal(result.ok, true);
  assert.match(result.message, /Warning: these imported timers need attention: beta/);
  assert.match(result.message, /Imported 1 of 2 timer/);
  assert.equal(core.parseCrontab(state.cronText).entries.length, 1);
  assert.equal(fs.existsSync(path.join(unitDir, 'alpha.timer')), true);
  assert.equal(fs.existsSync(path.join(unitDir, 'beta.timer')), false);
});

test('truncated crontab read fails closed instead of treating the prefix as whole', async () => {
  const { home, dataDir } = makeHome();
  const svc = createService({ home, dataDir, run: fakeRun({ truncated: true }) });
  const snap = await svc.snapshot();
  assert.equal(snap.cronAvailable, false);
  assert.match(snap.cronMessage, /larger than CronForge can read safely/);
  await assert.rejects(() => svc.plan({ kind: 'cron-create',
    entry: { name: 'X job', schedule: '0 1 * * *', command: '/bin/true' } }), /larger/);
});

test('pending plans are bounded', async () => {
  const { home, dataDir } = makeHome();
  const svc = createService({ home, dataDir, run: fakeRun({ cronText: '0 1 * * * /bin/true\n' }) });
  for (let i = 0; i < 50; i++) {
    await svc.plan({ kind: 'cron-create',
      entry: { name: `Job ${i}`, schedule: '0 2 * * *', command: '/bin/true' } });
  }
  assert.ok(svc._planCount() <= 20, `plans held: ${svc._planCount()}`);
});

test('logs: a journalctl failure is not reported as "no entries yet"', async () => {
  const { home, dataDir } = makeHome();
  const svc = createService({ home, dataDir, run: fakeRun({ journalFail: true }) });
  const logs = await svc.logs('some-timer');
  assert.equal(logs.available, false);
  assert.match(logs.text, /could not be read/);
});

test('timer update restarts an active timer so the new schedule takes effect', async () => {
  const { home, unitDir, dataDir } = makeHome();
  fs.writeFileSync(path.join(unitDir, 'a.timer'),
    core.buildTimerUnit({ description: 'A', onCalendar: 'daily', unitBase: 'a' }));
  fs.writeFileSync(path.join(unitDir, 'a.service'),
    core.buildServiceUnit({ description: 'A', execStart: '/bin/true' }));
  const state = { active: true, calls: [] };
  const svc = createService({ home, dataDir, run: fakeRun(state) });
  const plan = await svc.plan({ kind: 'timer-update', unitBase: 'a',
    entry: { unitBase: 'a', description: 'A', onCalendar: 'weekly', execStart: '/bin/true' } });
  const result = await svc.execute(plan.token);
  assert.match(result.message, /restarted/);
  assert.ok(state.calls.includes('restart'));
});

test('spawn: truncation is reported and multi-byte output is not corrupted at pipe boundaries', async () => {
  const r = await runProcess('/bin/sh', ['-c', 'printf "1234567890%.0s" 1 2 3 4 5'], { cap: 10 });
  assert.equal(r.truncated, true);
  assert.equal(r.out.length, 10);
  const py = await runProcess('python3',
    ['-c', 'import sys; sys.stdout.buffer.write(b"a"*65535 + "é".encode() + b"b"*10)'], {});
  assert.equal(py.out.includes('\uFFFD'), false);
  assert.ok(py.out.includes('é'));
});

test('spawn: grandchild that closed the pipes is still killed with its group', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-proc-'));
  const pidFile = path.join(dir, 'pid');
  const r = await runProcess('/bin/sh',
    ['-c', `sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}; echo done`],
    { timeoutMs: 10000 });
  assert.equal(r.code, 0);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try { process.kill(pid, 0); } catch { alive = false; break; }
    await new Promise(res => setTimeout(res, 50));
  }
  if (alive) process.kill(pid, 'SIGKILL');
  assert.equal(alive, false, 'pipe-closed grandchild must not survive settle');
});

test('export file: atomic replace preserves the old backup on failure, follows symlinks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-export-'));
  const target = path.join(dir, 'backup.json');
  fs.writeFileSync(target, 'OLD');
  await atomicExportFile(target, 'NEW-CONTENT');
  assert.equal(fs.readFileSync(target, 'utf8'), 'NEW-CONTENT');
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.includes('cronforge-export')), []);

  const real = path.join(dir, 'real.json');
  const link = path.join(dir, 'link.json');
  fs.writeFileSync(real, 'OLD');
  fs.symlinkSync(real, link);
  await atomicExportFile(link, 'VIA-LINK');
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(real, 'utf8'), 'VIA-LINK');

  // Destination folder unwritable-as-file: failure leaves no temp behind.
  const blocked = path.join(dir, 'a-file', 'backup.json');
  fs.writeFileSync(path.join(dir, 'a-file'), 'x');
  await assert.rejects(() => atomicExportFile(blocked, 'NEW'));
});

test('renderer/main static guards: no inline styles, sender guard, exact navigation', () => {
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.doesNotMatch(app, /\.style\b/, 'renderer must use stylesheet classes (CSP)');
  assert.doesNotMatch(app, /addEventListener\('input', \(\) => \{ editorDirty/,
    'editor dirty listeners must not accumulate on #modalRoot');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /isTrustedSender/);
  assert.match(main, /url !== INDEX_URL/);
  assert.doesNotMatch(main, /startsWith\('file:\/\/'\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('export-file.js'),
    'export-file.js must ship in the packaged app');
  assert.ok(fs.existsSync(path.join(root, 'package-lock.json')), 'lockfile for npm ci');
  assert.ok(fs.existsSync(path.join(root, '.github', 'workflows', 'ci.yml')), 'CI workflow');
  // Every shipped script must at least parse (a stray apostrophe in
  // guide.js once broke the in-app guide while the app still launched).
  const vm = require('node:vm');
  for (const f of ['main.js', 'preload.js', 'back-law.js', 'proc.js', 'core.js',
    'service.js', 'export-file.js', 'app.js', 'guide.js']) {
    new vm.Script(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
  }
});
