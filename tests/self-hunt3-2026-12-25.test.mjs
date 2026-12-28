/* Third self bug-hunt regressions (2026-12-25, fresh2 DO NOT SEND):
   step=0 variants, crontab ownership/permission checks, invalid
   entries never silently deleted or omitted, % handling, PATH trust,
   plus adjacent classes verified by probe before fixing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const proc = require('../proc.js');
const { createService } = require('../service.js');
const root = path.join(import.meta.dirname, '..');

function fakeRun(state = {}) {
  return async (cmd, args) => {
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
      if (args[1] === 'is-enabled') {
        return { code: 0, out: `${state.enabledState || 'enabled'}\n`, err: '' };
      }
      if (args[1] === 'is-active') {
        return state.activeUnknown
          ? { code: 1, out: '', err: 'Failed to connect to bus' }
          : { code: 3, out: 'inactive\n', err: '' };
      }
      (state.calls ||= []).push(args.slice(1).join(' '));
      return { code: 0, out: '', err: '' };
    }
    return { code: 0, out: '', err: '' };
  };
}
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-hunt3-'));
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  return { home, unitDir, dataDir: path.join(home, 'data') };
}
function writePair(unitDir, base) {
  fs.writeFileSync(path.join(unitDir, `${base}.timer`),
    `[Unit]\nDescription=${base}\n\n[Timer]\nOnCalendar=daily\nPersistent=false\nUnit=${base}.service\n\n[Install]\nWantedBy=timers.target\n`);
  fs.writeFileSync(path.join(unitDir, `${base}.service`),
    `[Unit]\nDescription=${base}\n\n[Service]\nType=oneshot\nExecStart=/bin/true\n`);
}

test('step=0 is refused in every cron and OnCalendar position, never explained as real', () => {
  for (const expr of ['*/0 * * * *', '0-59/0 * * * *', '*/00 * * * *',
    '* */0 * * *', '* * */0 * *', '* * * */0 *', '* * * * */0']) {
    assert.equal(core.isValidCronExpression(expr), false, expr);
  }
  for (const v of ['*:*/0', '*:00/0', '*-*-* *:*/0', '*-*/0-* 02:00',
    '*-*-*/0 02:00', '*-*-* 02:00/0', '*-*-* */0:00']) {
    assert.throws(() => core.validateOnCalendar(v), /step/, v);
  }
  // Hand-written invalid forms already in a unit file: honest generic
  // explanation and no next run, never "every 0 minutes" / "25:99".
  assert.doesNotMatch(core.explainOnCalendar('*:00/0'), /every 0/);
  assert.doesNotMatch(core.explainOnCalendar('*:00/99'), /every 99/);
  assert.doesNotMatch(core.explainOnCalendar('Mon *-*-99 25:99'), /Runs every Monday/);
  assert.equal(core.nextOnCalendarRun('*:00/0'), null);
});

test('unescaped % in a cron command is refused with the escape named; \\% is accepted', () => {
  assert.throws(() => core.validateCronCommand('/bin/date +%Y-%m-%d'), /unescaped %/);
  assert.throws(() => core.validateCronCommand("echo '100%'"), /unescaped %/);
  assert.equal(core.validateCronCommand('/bin/date +\\%Y-\\%m'), '/bin/date +\\%Y-\\%m');
  // Export skips (disclosed) rather than restoring a rewritten command.
  const data = core.buildExport({ timers: [], cronEntries: [
    { name: 'D', schedule: '0 9 * * *', command: '/bin/date +%Y', enabled: true }] });
  assert.equal(data.cron.length, 0);
  assert.match(data.skipped[0].reason, /unescaped %/);
});

test('invalid and environment crontab lines survive every mutation verbatim', () => {
  const text = ['# comment', 'PATH=/usr/local/bin:/usr/bin', 'SECRET_TOKEN=abc',
    '*/0 * * * * /bin/echo bad-step', '99 99 * * * /bin/echo bad',
    '@bogus /bin/echo x', 'not a cron line', '0 9 * * * /bin/true', ''].join('\n');
  const parsed = core.parseCrontab(text);
  assert.deepEqual(parsed.otherLines.map(o => o.kind),
    ['env', 'env', 'other', 'other', 'other', 'other']);
  assert.equal(parsed.otherLines[0].envName, 'PATH');
  // No raw text (and no secret value) is carried in otherLines.
  assert.ok(!JSON.stringify(parsed.otherLines).includes('abc'));
  const entry = { name: 'New', schedule: '0 10 * * *', command: '/bin/true', enabled: true };
  for (const mutated of [
    core.applyCronMutation(text, { kind: 'create', entry }),
    core.applyCronMutation(text, { kind: 'delete', lineIndex: 7 }),
    core.applyCronMutation(text, { kind: 'toggle', lineIndex: 7, enabled: false }),
    core.applyCronMutation(text, { kind: 'update', lineIndex: 7, entry }),
  ]) {
    for (const line of text.split('\n').slice(0, 7)) {
      assert.ok(mutated.includes(line), `lost line: ${line}`);
    }
  }
});

test('export carries allowlisted env, lists other env/invalid lines as skipped, no secret', async () => {
  const { home, dataDir } = makeHome();
  const state = { cronText: 'PATH=/opt/bin\nSECRET_TOKEN=abc123\n*/0 * * * * /bin/true\n0 9 * * * /bin/true\n' };
  const svc = createService({ home, dataDir, run: fakeRun(state) });
  const snap = await svc.snapshot();
  assert.equal(snap.cronOtherCount, 3);
  const exported = await svc.exportData();
  assert.ok(!exported.includes('abc123'), 'secret value leaked into backup');
  const data = JSON.parse(exported);
  assert.equal(data.cron.length, 1);
  assert.deepEqual(data.cronEnv, [{ name: 'PATH', value: '/opt/bin' }]);
  assert.equal(data.skipped.length, 2);
  assert.match(data.skipped[0].label, /SECRET_TOKEN= assignment/);
  assert.match(data.skipped[1].label, /crontab line 3/);
});

test('orphan CronForge name comments cannot rename the next entry', () => {
  const text = '# CronForge name: First\n# CronForge name: Second\n' +
    '0 9 * * * /bin/true\n0 10 * * * /bin/false\n';
  const after = core.applyCronMutation(text, { kind: 'delete', lineIndex: 2 });
  assert.equal(after, '0 10 * * * /bin/false\n');
  assert.equal(core.parseCrontab(after).entries[0].name, 'false');
});

test('toggle round-trips the exact line and trailing blank lines are preserved', () => {
  const text = '  0 9 * * * /bin/echo  "a  b"\n\n\n';
  const off = core.applyCronMutation(text, { kind: 'toggle', lineIndex: 0, enabled: false });
  const on = core.applyCronMutation(off, { kind: 'toggle', lineIndex: 0, enabled: true });
  assert.equal(on, text);
  const deleted = core.applyCronMutation('0 9 * * * /bin/true\n\n\n',
    { kind: 'delete', lineIndex: 0 });
  assert.equal(deleted, '\n\n'); // the two blank lines remain
});

test('helper resolution trusts only root-owned, non-writable locations', () => {
  const stat = (uid, mode, isDir) => ({
    uid, mode, isDirectory: () => isDir, isFile: () => !isDir });
  const files = {
    '/usr/bin': stat(0, 0o755, true),
    '/usr/bin/crontab': stat(0, 0o2755, false),
    '/tmp/evil': stat(1000, 0o755, true),
    '/tmp/evil/crontab': stat(1000, 0o755, false),
    '/opt/bin': stat(0, 0o777, true),
    '/opt/bin/systemctl': stat(0, 0o755, false),
    '/bin': stat(0, 0o755, true),
    '/bin/sh': stat(0, 0o755, false),
  };
  const statSync = p => {
    if (!files[p]) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
    return files[p];
  };
  // A planted crontab first in PATH never wins over the system one.
  assert.equal(proc.resolveHelperCommand('crontab',
    { env: { PATH: '/tmp/evil:/usr/bin' }, statSync }), '/usr/bin/crontab');
  // Only an untrusted copy exists: fail closed.
  assert.equal(proc.resolveHelperCommand('systemctl',
    { env: { PATH: '/opt/bin' }, statSync }), null);
  assert.equal(proc.resolveHelperCommand('/bin/sh', { statSync }), '/bin/sh');
  assert.equal(proc.resolveHelperCommand('/tmp/evil/crontab', { statSync }), null);
  const env = proc.safeHelperEnv({ PATH: '/tmp/evil', LD_PRELOAD: 'x',
    XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/home/u' });
  assert.equal(env.PATH, '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
  assert.equal(env.LD_PRELOAD, undefined);
  assert.equal(env.XDG_RUNTIME_DIR, '/run/user/1000');
  assert.deepEqual(proc.cronRunEnv('/home/u', { USER: 'u', PATH: '/tmp', SECRET: 'x' }),
    { HOME: '/home/u', PATH: '/usr/bin:/bin', SHELL: '/bin/sh', USER: 'u' });
});

test('symlinked, other-owned and world-writable unit files are shown unreadable, never overwritten', async () => {
  const { home, unitDir, dataDir } = makeHome();
  writePair(unitDir, 'linked');
  fs.unlinkSync(path.join(unitDir, 'linked.timer'));
  const outside = path.join(home, 'outside.timer');
  fs.writeFileSync(outside, '[Timer]\nOnCalendar=daily\n');
  fs.symlinkSync(outside, path.join(unitDir, 'linked.timer'));
  writePair(unitDir, 'loose');
  fs.chmodSync(path.join(unitDir, 'loose.timer'), 0o666);
  const svc = createService({ home, dataDir, run: fakeRun({}) });
  const snap = await svc.snapshot();
  for (const base of ['linked', 'loose']) {
    const t = snap.timers.find(x => x.unitBase === base);
    assert.equal(t.unreadable, true, base);
    await assert.rejects(() => svc.plan({ kind: 'timer-delete', unitBase: base }),
      /symbolic link|world-writable/);
  }
  assert.equal(fs.readFileSync(outside, 'utf8'), '[Timer]\nOnCalendar=daily\n');
  // Other-owner simulation via the injected uid.
  writePair(unitDir, 'owned');
  const foreign = createService({ home, dataDir, run: fakeRun({}), uid: 999999 });
  const snap2 = await foreign.snapshot();
  assert.equal(snap2.timers.find(x => x.unitBase === 'owned').unreadable, true);
});

test('world-writable unit/data folders refuse writes; backup folder is tightened to 0700', async () => {
  const { home, unitDir, dataDir } = makeHome();
  fs.chmodSync(unitDir, 0o777);
  const svc = createService({ home, dataDir, run: fakeRun({ cronText: '' }) });
  const badPlan = await svc.plan({ kind: 'timer-create', unitBase: 'x',
    entry: { unitBase: 'x', description: 'X', onCalendar: 'daily',
      execStart: '/bin/true' } });
  await assert.rejects(() => svc.execute(badPlan.token), /world-writable/);
  assert.equal(fs.existsSync(path.join(unitDir, 'x.timer')), false);
  fs.chmodSync(unitDir, 0o755);
  // A loose pre-existing backup folder is tightened before backups land.
  fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  fs.chmodSync(path.join(dataDir, 'backups'), 0o755);
  const plan = await svc.plan({ kind: 'cron-create',
    entry: { name: 'N', schedule: '0 9 * * *', command: '/bin/true' } });
  await svc.execute(plan.token);
  assert.equal(fs.statSync(path.join(dataDir, 'backups')).mode & 0o777, 0o700);
});

test('snapshot caps listed cron entries at 5000 and discloses the remainder', async () => {
  const { home, dataDir } = makeHome();
  const lines = [];
  for (let i = 0; i < 5005; i++) lines.push(`${i % 60} ${i % 24} * * * /bin/true`);
  const state = { cronText: lines.join('\n') + '\n' };
  const svc = createService({ home, dataDir, run: fakeRun(state) });
  const snap = await svc.snapshot();
  assert.equal(snap.cronEntries.length, 5000);
  assert.equal(snap.cronTruncatedCount, 5);
  assert.equal(snap.counts.cron, 5005);
  const data = JSON.parse(await svc.exportData());
  assert.ok(data.skipped.some(s => /more cron schedules/.test(s.label)));
});

test('timer toggle verifies the resulting state; indeterminate is-active is disclosed', async () => {
  const { home, unitDir, dataDir } = makeHome();
  writePair(unitDir, 'daily');
  // systemctl claims success but the timer stays enabled.
  const lying = createService({ home, dataDir,
    run: fakeRun({ enabledState: 'enabled' }) });
  const plan = await lying.plan({ kind: 'timer-toggle', unitBase: 'daily', enabled: false });
  await assert.rejects(() => lying.execute(plan.token), /now "enabled", not disabled/);
  // Update while is-active cannot be determined: no false "restarted"
  // or plain-saved claim.
  const unknown = createService({ home, dataDir,
    run: fakeRun({ activeUnknown: true, enabledState: 'enabled' }) });
  const plan2 = await unknown.plan({ kind: 'timer-update', unitBase: 'daily',
    entry: { unitBase: 'daily', description: 'daily', onCalendar: 'weekly',
      execStart: '/bin/true' } });
  const result = await unknown.execute(plan2.token);
  assert.match(result.message, /could not confirm whether it was running/);
});

test('renderer/main disclose other lines and cap import reads', () => {
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  assert.match(app, /cronInvalidCount/);
  assert.match(app, /cronEnv/);
  assert.match(app, /cronTruncatedCount/);
  assert.match(app, /unescaped % is refused/);
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /resolveHelperCommand/);
  assert.match(main, /cronRunEnv\(HOME\)/);
  assert.match(main, /total > 2_000_000/);
});
