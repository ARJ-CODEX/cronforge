/* Paid-feature batch3 (1.0.6) heavy tests. Techniques named per area:
   ISTQB equivalence partitioning + boundary values (env, delay, caps),
   decision tables (lock x notify, persistent x notify), state transition
   (plan -> execute, single-use, stale fingerprint), property/fuzz
   round-trips (wrap/unwrap, env serialize/parse, prev/next run),
   OWASP-style injection rejection, contract round-trip (export/import),
   measured performance budget (30-day analysis). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');
const root = path.join(import.meta.dirname, '..');

/* ---------- environment editor: equivalence + boundaries + injection ---------- */
test('env validation: valid classes pass, hostile classes refused', () => {
  for (const [name, value] of [
    ['PATH', '/usr/local/bin:/usr/bin:/bin'], ['SHELL', '/bin/bash'],
    ['MAILTO', ''], ['MAILTO', 'user+tag@example.com'],
    ['TZ', 'Europe/Berlin'], ['LANG', 'en_US.UTF-8'], ['HOME', '/home/user'],
    ['MY_FLAG', 'a b c'], ['EMPTY', ''],
  ]) assert.equal(core.validateEnvValue(name, value), value, `${name}=${value}`);
  for (const [name, value] of [
    ['PATH', 'relative/bin:/usr/bin'], ['PATH', '/usr/bin::/bin'],
    ['PATH', '/usr/bin:'], ['SHELL', 'bash'], ['MAILTO', 'not-an-email'],
    ['X', '$(id)'], ['X', '`id`'], ['X', 'a;b'], ['X', 'a|b'], ['X', 'a&b'],
    ['X', '100%'], ['X', '"quoted"'], ['X', "it's"], ['X', 'a\\b'],
    ['X', 'line1\nPATH=/evil'], ['X', 'a'.repeat(1001)],
  ]) assert.throws(() => core.validateEnvValue(name, value), /.+/, `${name}=${value}`);
  for (const bad of ['', '1PATH', 'PA TH', 'PATH;id', 'a'.repeat(65), 'PATH\nX=1']) {
    assert.throws(() => core.validateEnvName(bad), /Environment name/);
  }
  assert.equal(core.validateEnvName('a'.repeat(64)), 'a'.repeat(64));
});

test('env serialize/parse round-trip property over generated values', () => {
  const values = ['', 'x', '/usr/bin:/bin', 'a b', 'Europe/Berlin',
    'en_US.UTF-8', 'user@example.com', 'a=b', 'x+y-z_1.2'];
  for (const value of values) {
    const line = core.serializeEnvAssignment('TEST_VAR', value);
    const parsed = core.parseEnvAssignmentLine(line);
    assert.equal(parsed.valid, true, line);
    assert.equal(parsed.value, value, line);
  }
  assert.equal(core.serializeEnvAssignment('MAILTO', ''), 'MAILTO=""');
  assert.equal(core.parseEnvAssignmentLine('MAILTO=""').value, '');
  assert.equal(core.parseEnvAssignmentLine("TZ='Europe/Berlin'").value, 'Europe/Berlin');
  assert.equal(core.parseEnvAssignmentLine('not env'), null);
});

test('env mutation: create at top, update in place, delete, duplicates, stale', () => {
  const text = '# CronForge name: Job\n0 9 * * * /bin/true\nPATH=/usr/bin\n30 2 * * * /bin/true\n';
  const parsed = core.parseCrontab(text);
  assert.equal(parsed.envEntries.length, 1);
  assert.equal(parsed.envEntries[0].appliesTo, 1);
  assert.equal(parsed.envEntries[0].entriesBefore, 1);
  const created = core.applyEnvMutation(text,
    { kind: 'create', name: 'MAILTO', value: 'user@example.com' });
  assert.ok(created.startsWith('MAILTO=user@example.com\n# CronForge name: Job\n'));
  assert.equal(core.parseCrontab(created).envEntries[0].appliesTo, 2);
  assert.throws(() => core.applyEnvMutation(text,
    { kind: 'create', name: 'PATH', value: '/bin' }), /already set/);
  const updated = core.applyEnvMutation(text,
    { kind: 'update', lineIndex: 2, name: 'PATH', value: '/usr/bin:/bin',
      expectedRaw: 'PATH=/usr/bin' });
  assert.equal(updated.split('\n')[2], 'PATH=/usr/bin:/bin');
  assert.throws(() => core.applyEnvMutation(text,
    { kind: 'update', lineIndex: 2, name: 'PATH', value: '/bin',
      expectedRaw: 'PATH=/changed' }), /changed since/);
  const deleted = core.applyEnvMutation(text,
    { kind: 'delete', lineIndex: 2, expectedRaw: 'PATH=/usr/bin' });
  assert.ok(!deleted.includes('PATH='));
  assert.equal(core.parseCrontab(deleted).entries.length, 2);
  // Empty crontab boundary.
  assert.equal(core.applyEnvMutation('',
    { kind: 'create', name: 'TZ', value: 'Europe/Berlin' }), 'TZ=Europe/Berlin\n');
});

test('timer environment: parse/build round-trip, reset, duplicates, caps', () => {
  const service = core.buildServiceUnit({ description: 'Job',
    execStart: '/bin/true', unitBase: 'job',
    environment: [{ name: 'PATH', value: '/usr/bin:/bin' },
      { name: 'GREETING', value: 'hello world' }] });
  assert.match(service, /Environment="PATH=\/usr\/bin:\/bin"/);
  assert.deepEqual(core.parseServiceEnvironment(service).list, [
    { name: 'PATH', value: '/usr/bin:/bin' },
    { name: 'GREETING', value: 'hello world' }]);
  // systemd reset semantics: empty Environment= clears earlier values.
  const reset = '[Service]\nEnvironment="A=1"\nEnvironment=\nEnvironment="B=2"\n';
  assert.deepEqual(core.parseServiceEnvironment(reset).list,
    [{ name: 'B', value: '2' }]);
  assert.equal(core.parseServiceEnvironment(
    '[Service]\nEnvironment="A=%h"\n').valid, false);
  assert.throws(() => core.validateEnvironmentList(
    [{ name: 'A', value: '1' }, { name: 'A', value: '2' }]), /twice/);
  assert.throws(() => core.validateEnvironmentList(
    Array.from({ length: 33 }, (_, i) => ({ name: `V${i}`, value: 'x' }))),
    /maximum 32/);
  assert.equal(core.validateEnvironmentList(
    Array.from({ length: 32 }, (_, i) => ({ name: `V${i}`, value: 'x' }))).length, 32);
  assert.deepEqual(core.parseEnvironmentText('PATH=/usr/bin\n\nTZ=Europe/Berlin'),
    [{ name: 'PATH', value: '/usr/bin' }, { name: 'TZ', value: 'Europe/Berlin' }]);
  assert.throws(() => core.parseEnvironmentText('not-an-assignment'), /NAME=value/);
});

/* ---------- overlap lock + failure notify wrappers: decision table ---------- */
test('wrap/unwrap decision table lock x notify, exact round-trip', () => {
  const cmd = "/usr/bin/rsync -a ~/a/ ~/b/ && echo 'done ok'";
  for (const lock of [false, true]) for (const notify of [false, true]) {
    const wrapped = core.wrapCronCommand(cmd, { name: 'My Job', lock, notify });
    const back = core.unwrapCronCommand(wrapped);
    assert.equal(back.command, cmd, `lock=${lock} notify=${notify}`);
    assert.equal(back.lock, lock);
    assert.equal(back.notify, notify);
    if (lock) assert.match(wrapped, /flock -n "\$HOME\/\.cronforge-my-job\.lock"/);
    if (notify) assert.match(wrapped, /notify-send --urgency=critical/);
    core.validateCronCommand(wrapped); // wrapped line stays a valid cron command
  }
  assert.equal(core.unwrapCronCommand('/bin/true').lock, false);
});

test('wrap refuses commands it cannot wrap honestly', () => {
  for (const bad of ['/bin/true # comment', '/bin/true &', '/bin/true &&',
    '/bin/true ||', '/bin/true |', 'exec /bin/true', '/bin/true \\']) {
    assert.throws(() => core.wrapCronCommand(bad, { name: 'Job', lock: true }),
      /.+/, bad);
    assert.throws(() => core.wrapCronCommand(bad, { name: 'Job', notify: true }),
      /.+/, bad);
    // Unwrapped, the same command is the user's own shell line.
    assert.equal(core.wrapCronCommand(bad, { name: 'Job' }),
      core.validateCronCommand(bad));
  }
  // # inside quotes is not a comment.
  assert.ok(core.wrapCronCommand("/bin/echo '#tag'", { name: 'Job', lock: true }));
});

test('wrapped commands really run: lock blocks overlap, notify preserves exit code', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-wrap-'));
  const env = { ...process.env, HOME: home, PATH: '/usr/bin:/bin' };
  // Notify wrapper around a failing command exits 1 even though
  // notify-send is absent here (its failure must not mask the job's).
  const notifyWrapped = core.wrapCronCommand('/bin/false',
    { name: 'Failing job', notify: true });
  const failed = spawnSync('/bin/sh', ['-c', notifyWrapped], { env });
  assert.equal(failed.status, 1);
  const okWrapped = core.wrapCronCommand('/bin/true',
    { name: 'Good job', notify: true });
  assert.equal(spawnSync('/bin/sh', ['-c', okWrapped], { env }).status, 0);
  // Lock: hold the lock, second start must exit at once with failure,
  // and the job body must not run.
  const marker = path.join(home, 'ran');
  const lockWrapped = core.wrapCronCommand(`/bin/touch ${marker}`,
    { name: 'Locked job', lock: true });
  const lockFile = path.join(home, '.cronforge-locked-job.lock');
  const holder = spawnSync('/usr/bin/flock', ['-n', lockFile, '/bin/sleep', '0.1'],
    { env });
  assert.equal(holder.status, 0);
  // Run holder in background via sh, then try the wrapped job.
  const bg = spawnSync('/bin/sh', ['-c',
    `/usr/bin/flock -n "$HOME/.cronforge-locked-job.lock" /bin/sleep 2 & ` +
    `sleep 0.3; ${lockWrapped}; echo "wrapped-exit:$?"`], { env, timeout: 10000 });
  assert.match(String(bg.stdout), /wrapped-exit:1/);
  assert.equal(fs.existsSync(marker), false, 'locked job body must not run');
  // After the holder finishes the same wrapped command runs.
  execFileSync('/bin/sleep', ['2']);
  assert.equal(spawnSync('/bin/sh', ['-c', lockWrapped], { env }).status, 0);
  assert.equal(fs.existsSync(marker), true);
});

/* ---------- calendar, collisions, health ---------- */
const cronItem = (id, name, schedule, command = '/bin/true >> ~/x.log', extra = {}) => ({
  id, type: 'cron', name, schedule, command, enabled: true,
  nextRun: new Date(2026, 11, 28, 2, 30).toISOString(), ...extra });
const timerItem = (id, name, onCalendar, extra = {}) => ({
  id, type: 'timer', unitBase: id, name, onCalendar,
  execStart: '/bin/true', enabled: true, persistent: true,
  notifyOnFailure: true, randomizedDelaySec: 0, environment: [],
  nextRun: new Date(2026, 11, 28, 2, 30).toISOString(), ...extra });

test('30-day calendar counts runs and same-minute collisions exactly', () => {
  const from = new Date(2026, 11, 27, 0, 0, 0);
  const a = core.analyzeSchedules([
    cronItem('a', 'Alpha', '30 2 * * *'),
    cronItem('b', 'Beta', '30 2 * * *', '/bin/false >> ~/y.log'),
    cronItem('c', 'Gamma', '0 9 * * 1'),
    { ...cronItem('d', 'Off', '30 2 * * *'), enabled: false },
    cronItem('e', 'Boot', '@reboot'),
    timerItem('f', 'Timer', '*-*-* 02:30:00'),
  ], { from, cronEnv: [{ name: 'PATH', value: '/usr/bin:/bin', valid: true, appliesTo: 5, entriesBefore: 0 }] });
  assert.equal(a.calendar.days.length, 30);
  assert.equal(a.calendar.considered, 4);
  assert.equal(a.calendar.skippedDisabled, 1);
  assert.equal(a.calendar.skippedUnknown, 1);
  // Alpha+Beta+Timer collide daily at 02:30 for 30 days.
  assert.equal(a.calendar.collisionTotal, 30);
  assert.equal(a.calendar.collisions[0].count, 3);
  assert.deepEqual(a.calendar.collisions[0].names.sort(), ['Alpha', 'Beta', 'Timer']);
  // 30+30+30 daily runs + Mondays in window.
  assert.ok(a.calendar.totalRuns >= 90 && a.calendar.totalRuns <= 95,
    `totalRuns=${a.calendar.totalRuns}`);
  assert.equal(a.calendar.days[0].collisionMinutes, 1);
});

test('calendar caps are disclosed: frequent schedule and item cap', () => {
  const from = new Date(2026, 11, 27, 0, 0, 0);
  const frequent = core.analyzeSchedules(
    [cronItem('m', 'Minutely', '* * * * *')], { from });
  assert.equal(frequent.calendar.truncatedCount, 1);
  assert.deepEqual(frequent.calendar.truncatedItems, ['Minutely']);
  assert.equal(frequent.calendar.totalRuns, 1500);
  const many = Array.from({ length: 205 }, (_, i) =>
    cronItem(`j${i}`, `Job ${i}`, '0 3 * * *', `/bin/true ${i} >> ~/x.log`));
  const capped = core.analyzeSchedules(many, { from });
  assert.equal(capped.calendar.considered, 200);
  assert.equal(capped.calendar.skippedOverCap, 5);
});

test('health check finds each problem class with a fix, score bounded', () => {
  const from = new Date(2026, 11, 27, 12, 0, 0);
  const items = [
    cronItem('never', 'Never', '0 0 30 2 *', '/bin/true', { nextRun: null }),
    cronItem('freq', 'Frequent', '*/2 * * * *', 'rsync -a a b'),
    cronItem('daily', 'Daily', '30 2 * * *', '/bin/true'),
    { ...cronItem('dup1', 'Dup one', '0 5 * * *'), },
    { ...cronItem('dup2', 'Dup two', '0 5 * * *'), },
    timerItem('failed', 'Failed timer', 'daily',
      { lastResult: 'exit-code', lastExitStatus: '3',
        lastStart: new Date(2026, 11, 27, 1, 0).toISOString(),
        persistent: false, notifyOnFailure: false }),
    { ...timerItem('off', 'Off timer', 'daily'), enabled: false },
  ];
  const a = core.analyzeSchedules(items, { from, cronEnv: [
    { name: 'PATH', value: '/opt/bin', valid: true, appliesTo: 1, entriesBefore: 2 },
    { name: 'PATH', value: '/usr/bin', valid: true, appliesTo: 0, entriesBefore: 5 },
    { name: 'MAILTO', value: '', valid: true, appliesTo: 3, entriesBefore: 0 },
  ] });
  const codes = new Set(a.issues.map(i => i.code));
  for (const code of ['never-runs', 'overlap-risk', 'relative-program',
    'cron-no-catchup', 'duplicate', 'last-run-failed', 'timer-no-catchup',
    'no-failure-notify', 'disabled', 'env-duplicate', 'env-position',
    'env-path', 'env-mailto-off']) {
    assert.ok(codes.has(code), `missing health code ${code}: ${[...codes]}`);
  }
  assert.equal(a.failedCount, 1);
  assert.ok(a.score >= 0 && a.score < 100);
  assert.ok(a.issues.every(i => i.message && i.severity));
  assert.equal(a.issues[0].severity, 'error');
});

test('healthy schedules score high; notify/flock missing helpers warned', () => {
  const from = new Date(2026, 11, 27, 12, 0, 0);
  const locked = core.wrapCronCommand('/bin/true >> ~/x.log',
    { name: 'Good', lock: true, notify: true });
  const a = core.analyzeSchedules([
    cronItem('good', 'Good', '*/10 * * * *', locked),
    timerItem('tgood', 'Good timer', '*-*-* 04:00:00', { randomizedDelaySec: 300 }),
  ], { from, cronEnv: [{ name: 'PATH', value: '/usr/bin:/bin', valid: true, appliesTo: 1, entriesBefore: 0 }],
    notifySendAvailable: true, flockAvailable: true, notifyTemplateState: 'ok' });
  assert.equal(a.counts.error, 0);
  assert.equal(a.counts.warning, 0);
  assert.ok(a.score >= 95, `score=${a.score} issues=${JSON.stringify(a.issues)}`);
  const missing = core.analyzeSchedules([
    cronItem('good', 'Good', '*/10 * * * *', locked),
    timerItem('tgood', 'Good timer', '*-*-* 04:00:00'),
  ], { from, notifySendAvailable: false, flockAvailable: false,
    notifyTemplateState: 'missing' });
  const codes = new Set(missing.issues.map(i => i.code));
  assert.ok(codes.has('flock-missing'));
  assert.ok(codes.has('notify-missing'));
});

test('prev/next run property: prev < from < next and prev is a real run', () => {
  const exprs = ['30 2 * * *', '*/15 9-17 * * 1-5', '0 0 29 2 *',
    '0 0 15 * 1', '0 9 * * 0', '@daily', '0 0 1 1 *'];
  for (const expr of exprs) {
    for (const from of [new Date(2026, 11, 27, 12, 34, 56),
      new Date(2027, 0, 1, 0, 0, 0), new Date(2028, 1, 28, 23, 59)]) {
      const prev = core.prevCronRun(expr, from);
      const next = core.nextCronRun(expr, from);
      assert.ok(prev && prev < from, `${expr} prev`);
      assert.ok(next && next > from, `${expr} next`);
      // The run after prev is either from itself (when from is exactly
      // a run time) or the next run: nothing runs between prev and from.
      const afterPrev = core.nextCronRun(expr, prev);
      assert.ok(afterPrev.getTime() === from.getTime() ||
        afterPrev.getTime() === next.getTime(), `${expr} afterPrev`);
    }
  }
  assert.equal(core.prevCronRun('@reboot'), null);
  assert.equal(core.prevCronRun('0 0 30 2 *'), null);
});

test('analysis performance budget: 200 daily schedules well under 2s', () => {
  const items = Array.from({ length: 200 }, (_, i) =>
    cronItem(`p${i}`, `Perf ${i}`, `${i % 60} ${i % 24} * * *`,
      `/bin/true ${i} >> ~/x.log`));
  const start = performance.now();
  const a = core.analyzeSchedules(items, { from: new Date(2026, 11, 27) });
  const ms = performance.now() - start;
  // 200 daily schedules x 30 days, minus the two midnight schedules
  // whose run at exactly `from` is not in the future window.
  assert.equal(a.calendar.totalRuns, 5998);
  assert.ok(ms < 2000, `analysis took ${ms}ms`);
});

/* ---------- export/import contract round-trip ---------- */
test('export/import round-trips env, notify, lock, delay; secrets never exported', () => {
  const wrapped = core.wrapCronCommand('/bin/true >> ~/x.log',
    { name: 'Locked', lock: true, notify: true });
  const data = core.buildExport({
    cronEntries: [{ name: 'Locked', schedule: '*/10 * * * *',
      command: wrapped, enabled: true }],
    timers: [{ unitBase: 'job', description: 'Job', onCalendar: 'daily',
      execStart: '/bin/true', persistent: true, randomizedDelaySec: 120,
      environment: [{ name: 'PATH', value: '/usr/bin:/bin' }],
      notifyOnFailure: true, enabled: false }],
    cronEnv: [
      { name: 'PATH', value: '/usr/bin:/bin', valid: true },
      { name: 'API_TOKEN', value: 'should-not-travel', valid: true },
    ],
    cronOtherLines: [{ lineIndex: 9, kind: 'other', envName: '' }],
  });
  const text = JSON.stringify(data);
  assert.ok(!text.includes('should-not-travel'));
  assert.deepEqual(data.cronEnv, [{ name: 'PATH', value: '/usr/bin:/bin' }]);
  assert.ok(data.skipped.some(s => /API_TOKEN/.test(s.label)));
  const parsed = core.parseImport(text);
  assert.equal(parsed.cron[0].command, wrapped);
  assert.equal(core.unwrapCronCommand(parsed.cron[0].command).lock, true);
  assert.deepEqual(parsed.timers[0].environment,
    [{ name: 'PATH', value: '/usr/bin:/bin' }]);
  assert.equal(parsed.timers[0].notifyOnFailure, true);
  assert.equal(parsed.timers[0].randomizedDelaySec, 120);
  assert.equal(parsed.timers[0].enabled, false);
  assert.deepEqual(parsed.cronEnv, [{ name: 'PATH', value: '/usr/bin:/bin' }]);
  // Hostile backup: non-allowlisted env and hostile timer env refused.
  const hostile = JSON.parse(text);
  hostile.cronEnv = [{ name: 'API_TOKEN', value: 'x' }];
  assert.throws(() => core.parseImport(JSON.stringify(hostile)), /does not restore/);
  const hostile2 = JSON.parse(text);
  hostile2.timers[0].environment = [{ name: 'X', value: '$(id)' }];
  assert.throws(() => core.parseImport(JSON.stringify(hostile2)), /.+/);
  // Old backup without new fields still imports.
  const old = { app: 'CronForge', version: 1,
    cron: [{ name: 'Old', schedule: '0 9 * * *', command: '/bin/true', enabled: true }],
    timers: [{ unitBase: 'old', description: 'Old', onCalendar: 'daily',
      execStart: '/bin/true' }] };
  const oldParsed = core.parseImport(JSON.stringify(old));
  assert.deepEqual(oldParsed.cronEnv, []);
  assert.deepEqual(oldParsed.timers[0].environment, []);
  assert.equal(oldParsed.timers[0].notifyOnFailure, false);
});

/* ---------- service: plans, state transitions, stale data ---------- */
function makeFake({ cronText = '0 9 * * * /bin/true\n', notifySendAvailable = true,
  flockAvailable = true, showOutput = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-batch3-'));
  const dataDir = path.join(home, '.local', 'share', 'cronforge');
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  const state = { cronText, enabled: new Set(), calls: [] };
  const run = async (cmd, args) => {
    state.calls.push([cmd, ...args]);
    if (cmd === 'crontab') {
      if (args[0] === '-l') return state.cronText
        ? { code: 0, out: state.cronText, err: '' }
        : { code: 1, out: '', err: 'no crontab for user' };
      state.cronText = fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'systemctl') {
      const verb = args[1];
      if (verb === 'is-system-running') return { code: 0, out: 'running\n', err: '' };
      if (verb === 'list-timers') return { code: 0, out: '', err: '' };
      if (verb === 'show') return showOutput
        ? { code: 0, out: showOutput, err: '' }
        : { code: 1, out: '', err: 'no show in fake' };
      if (verb === 'is-enabled') return { code: 0,
        out: state.enabled.has(args[2]) ? 'enabled\n' : 'disabled\n', err: '' };
      if (verb === 'is-active') return { code: 3, out: 'inactive\n', err: '' };
      if (verb === 'enable') { state.enabled.add(args[args.length - 1]); return { code: 0, out: '', err: '' }; }
      if (verb === 'disable') { state.enabled.delete(args[args.length - 1]); return { code: 0, out: '', err: '' }; }
      if (verb === 'daemon-reload' || verb === 'start' || verb === 'restart') {
        return { code: 0, out: '', err: '' };
      }
    }
    if (cmd === 'journalctl') return { code: 0, out: 'log line\n', err: '' };
    return { code: -1, out: '', err: 'ENOENT ' + cmd };
  };
  const service = createService({ home, dataDir, run,
    notifySendAvailable, flockAvailable });
  return { home, dataDir, unitDir, state, service };
}

test('service env plans: preview, execute, single-use, stale refusal', async () => {
  const { state, service } = makeFake();
  const plan = await service.plan({ kind: 'cron-env-create',
    name: 'PATH', value: '/usr/local/bin:/usr/bin:/bin' });
  assert.match(plan.preview, /PATH=\/usr\/local\/bin:\/usr\/bin:\/bin/);
  assert.match(plan.preview, /top of your user crontab/);
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.ok(state.cronText.startsWith('PATH=/usr/local/bin:/usr/bin:/bin\n'));
  await assert.rejects(service.execute(plan.token), /already been used/);
  const snap = await service.snapshot();
  assert.equal(snap.cronEnv[0].name, 'PATH');
  assert.equal(snap.cronEnv[0].appliesTo, 1);
  assert.ok(snap.analysis);
  // Stale: plan an update, change crontab behind its back, execute refuses.
  const stale = await service.plan({ kind: 'cron-env-update', lineIndex: 0,
    name: 'PATH', value: '/usr/bin:/bin' });
  state.cronText = 'PATH=/opt/bin\n' + state.cronText.split('\n').slice(1).join('\n');
  await assert.rejects(service.execute(stale.token), /changed after the preview/);
  // Duplicate create refused at plan time.
  await assert.rejects(service.plan({ kind: 'cron-env-create',
    name: 'PATH', value: '/bin' }), /already set/);
});

test('service cron lock/notify: wrapped in preview, helper-missing refused', async () => {
  const { state, service } = makeFake();
  const plan = await service.plan({ kind: 'cron-create', entry: {
    name: 'Locked job', schedule: '*/10 * * * *', command: '/bin/true',
    lock: true, notify: true } });
  assert.match(plan.preview, /flock -n/);
  assert.match(plan.preview, /notify-send/);
  await service.execute(plan.token);
  const snap = await service.snapshot();
  const item = snap.cronEntries.find(e => e.name === 'Locked job');
  assert.equal(item.lock, true);
  assert.equal(item.notify, true);
  assert.equal(item.innerCommand, '/bin/true');
  const noNotify = makeFake({ notifySendAvailable: false });
  await assert.rejects(noNotify.service.plan({ kind: 'cron-create', entry: {
    name: 'Job', schedule: '0 9 * * *', command: '/bin/true', notify: true } }),
    /libnotify-bin/);
  const noFlock = makeFake({ flockAvailable: false });
  await assert.rejects(noFlock.service.plan({ kind: 'cron-create', entry: {
    name: 'Job', schedule: '0 9 * * *', command: '/bin/true', lock: true } }),
    /util-linux/);
  assert.equal(state.cronText.includes('Locked job'), true);
});

test('service timer notify+env+delay: template created once, never overwritten', async () => {
  const { unitDir, service } = makeFake();
  const entry = { unitBase: 'job', description: 'Job', onCalendar: 'daily',
    execStart: '/bin/true', persistent: true, randomizedDelaySec: 60,
    environmentText: 'PATH=/usr/bin:/bin', notifyOnFailure: true };
  const plan = await service.plan({ kind: 'timer-create', unitBase: 'job', entry });
  assert.match(plan.preview, /OnFailure=cronforge-notify@job\.service/);
  assert.match(plan.preview, /Environment="PATH=\/usr\/bin:\/bin"/);
  assert.match(plan.preview, /cronforge-notify@\.service \(shared/);
  await service.execute(plan.token);
  const template = fs.readFileSync(path.join(unitDir, 'cronforge-notify@.service'), 'utf8');
  assert.equal(template, core.buildNotifyTemplateUnit());
  const snap = await service.snapshot();
  const timer = snap.timers.find(t => t.unitBase === 'job');
  assert.equal(timer.notifyOnFailure, true);
  assert.deepEqual(timer.environment, [{ name: 'PATH', value: '/usr/bin:/bin' }]);
  assert.equal(timer.randomizedDelaySec, 60);
  assert.deepEqual(timer.extraDirectives, []);
  // A different existing template is never overwritten: plan refuses.
  fs.writeFileSync(path.join(unitDir, 'cronforge-notify@.service'),
    '[Service]\nExecStart=/bin/true\n');
  await assert.rejects(service.plan({ kind: 'timer-update', unitBase: 'job',
    entry }), /will not overwrite/);
  assert.match(fs.readFileSync(path.join(unitDir, 'cronforge-notify@.service'), 'utf8'),
    /ExecStart=\/bin\/true/);
  // Health sees the broken template state.
  const snap2 = await service.snapshot();
  assert.equal(snap2.notifyTemplateState, 'present with different content');
  assert.ok(snap2.analysis.issues.some(i => i.code === 'notify-template'));
});

test('service snapshot reads last failure from systemctl show', async () => {
  const { unitDir, service } = makeFake({ showOutput: [
    'Id=job.service', 'Result=exit-code', 'ExecMainStatus=3',
    'ExecMainStartTimestamp=Sun 2026-12-27 01:00:00 UTC', '',
    'Id=job.timer', 'LastTriggerUSec=Sun 2026-12-27 01:00:00 UTC',
    'UnitFileState=enabled', '',
  ].join('\n') });
  fs.writeFileSync(path.join(unitDir, 'job.timer'),
    core.buildTimerUnit({ description: 'Job', onCalendar: 'daily', unitBase: 'job' }));
  fs.writeFileSync(path.join(unitDir, 'job.service'),
    core.buildServiceUnit({ description: 'Job', execStart: '/bin/true', unitBase: 'job' }));
  const snap = await service.snapshot();
  const timer = snap.timers.find(t => t.unitBase === 'job');
  assert.equal(timer.enabled, true);
  assert.equal(timer.lastResult, 'exit-code');
  assert.equal(timer.lastExitStatus, '3');
  assert.ok(timer.lastStart);
  assert.equal(snap.analysis.failedCount, 1);
});

test('service import restores env at top and notify timer with template', async () => {
  const { state, unitDir, service } = makeFake({ cronText: '0 9 * * * /bin/true\n' });
  const backup = JSON.stringify(core.buildExport({
    cronEntries: [], timers: [{ unitBase: 'job', description: 'Job',
      onCalendar: 'daily', execStart: '/bin/true', persistent: true,
      environment: [], notifyOnFailure: true, enabled: true }],
    cronEnv: [{ name: 'TZ', value: 'Europe/Berlin', valid: true }],
  }));
  const plan = await service.plan({ kind: 'import', text: backup });
  assert.match(plan.preview, /TZ=Europe\/Berlin/);
  assert.match(plan.preview, /cronforge-notify@/);
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.ok(state.cronText.startsWith('TZ=Europe/Berlin\n'));
  assert.ok(fs.existsSync(path.join(unitDir, 'cronforge-notify@.service')));
  assert.ok(fs.existsSync(path.join(unitDir, 'job.timer')));
});

/* ---------- templates, docs, version, links: static contract ---------- */
test('templates carry lock/notify/persistent and stay valid', () => {
  assert.equal(core.TEMPLATES.length, 7);
  const byId = Object.fromEntries(core.TEMPLATES.map(t => [t.id, t]));
  assert.equal(byId['locked-backup'].lock, true);
  assert.equal(byId['failure-alert'].notify, true);
  assert.equal(byId['catch-up-task'].persistent, true);
  assert.equal(byId['catch-up-task'].notify, true);
  for (const t of core.TEMPLATES) {
    assert.ok(core.isValidCronExpression(t.schedule), t.id);
    assert.ok(core.validateOnCalendar(t.onCalendar), t.id);
    if (t.command) {
      const wrapped = core.wrapCronCommand(t.command,
        { name: t.name || 'Job', lock: t.lock, notify: t.notify });
      assert.equal(core.unwrapCronCommand(wrapped).command, t.command, t.id);
    }
  }
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  for (const t of core.TEMPLATES) assert.ok(app.includes(`id:'${t.id}'`), t.id);
});

test('version 1.0.13 everywhere, guide covers new features, credit text absent', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.13');
  for (const file of ['README.md', 'GUIDE.md', 'CHANGELOG.md', 'RELEASE_NOTES.md', 'app.js']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(text.includes('1.0.13'), file);
  }
  const guide = fs.readFileSync(path.join(root, 'GUIDE.md'), 'utf8');
  const guideJs = fs.readFileSync(path.join(root, 'guide.js'), 'utf8');
  for (const topic of ['Health view', '30 days', 'collision',
    'failure notification', 'Environment', 'Overlap lock', 'Persistent']) {
    assert.ok(guide.includes(topic), `GUIDE ${topic}`);
    assert.ok(guideJs.includes(topic), `guide.js ${topic}`);
  }
  for (const file of ['index.html', 'app.js', 'README.md', 'GUIDE.md',
    'CHANGELOG.md', 'RELEASE_NOTES.md', 'package.json']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(!/by A\.R\.J/i.test(text), `${file} must not contain credit text`);
  }
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal((html.match(/class="arj-links"/g) || []).length, 1);
  assert.match(html, /© A\.R\.J/);
});
