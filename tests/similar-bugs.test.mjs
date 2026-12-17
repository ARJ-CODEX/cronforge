import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runProcess } = require('../proc.js');
const root = path.join(import.meta.dirname, '..');

async function assertDead(pid) {
  for (let i = 0; i < 40; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise(r => setTimeout(r, 50));
  }
  assert.fail(`grandchild ${pid} still alive (orphaned)`);
}

test('spawn: grandchild holding pipes cannot hang the wrapper or survive it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-test-'));
  const pidFile = path.join(dir, 'pid');
  const start = Date.now();
  const r = await runProcess('/bin/sh',
    ['-c', `sleep 30 & echo $! > ${pidFile}; echo started; exit 3`],
    { timeoutMs: 10000 });
  assert.equal(r.code, 3);
  assert.match(r.out, /started/);
  assert.ok(Date.now() - start < 5000, 'settled promptly despite open pipes');
  await assertDead(Number(fs.readFileSync(pidFile, 'utf8')));
});

test('spawn: timeout kills the whole process group, settles bounded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-test-'));
  const pidFile = path.join(dir, 'pid');
  const start = Date.now();
  const r = await runProcess('/bin/sh',
    ['-c', `sleep 30 & echo $! > ${pidFile}; wait`],
    { timeoutMs: 500 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - start < 6000, 'timeout path is bounded');
  await assertDead(Number(fs.readFileSync(pidFile, 'utf8')));
});

test('CSP: strict style-src kept, no inline style attributes in renderer', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /style-src 'self'/);
  assert.doesNotMatch(html, /unsafe-inline/);
  for (const f of ['app.js', 'guide.js', 'index.html']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /\sstyle="/, `${f} must use stylesheet classes, not style attributes`);
  }
});

const { createService } = require('../service.js');
const core = require('../core.js');

function fakeRun(state) {
  return async (cmd, args) => {
    if (cmd === 'crontab') {
      if (args[0] === '-l') return state.cronText
        ? { code: 0, out: state.cronText, err: '' }
        : { code: 1, out: '', err: 'no crontab for user' };
      state.cronText = state.corruptOnInstall
        ? fs.readFileSync(args[0], 'utf8').split('\n')[0] + '\n'
        : fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    if (cmd === 'systemctl') {
      if (args[1] === 'is-system-running') return { code: 0, out: 'running\n', err: '' };
      return { code: 0, out: '', err: '' };
    }
    return { code: 0, out: '', err: '' };
  };
}

test('path guard: symlinked systemd user folder is refused for writes', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-outside-'));
  fs.mkdirSync(path.join(home, '.config', 'systemd'), { recursive: true });
  fs.symlinkSync(outside, path.join(home, '.config', 'systemd', 'user'));
  const service = createService({
    home, dataDir: path.join(home, 'data'), run: fakeRun({ cronText: '' }),
  });
  const plan = await service.plan({ kind: 'timer-create', unitBase: 'evil-timer',
    entry: { unitBase: 'evil-timer', description: 'Evil', onCalendar: 'daily',
      execStart: '/bin/true' } });
  await assert.rejects(() => service.execute(plan.token), /symbolic link|outside/);
  assert.equal(fs.existsSync(path.join(outside, 'evil-timer.timer')), false);
});

test('read-back: a crontab install that silently drops lines is reported', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  fs.mkdirSync(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
  const state = { cronText: '0 1 * * * /bin/true\n', corruptOnInstall: true };
  const service = createService({
    home, dataDir: path.join(home, 'data'), run: fakeRun(state),
  });
  const plan = await service.plan({ kind: 'cron-create',
    entry: { name: 'Second job', schedule: '0 2 * * *', command: '/bin/true' } });
  await assert.rejects(() => service.execute(plan.token), /could not be verified/);
});

test('read-back: import verifies every timer pair, not only the first', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  const state = { cronText: '' };
  const service = createService({
    home, dataDir: path.join(home, 'data'), run: fakeRun(state),
  });
  const timers = ['alpha-job', 'beta-job', 'gamma-job'].map(unitBase => ({
    unitBase, description: unitBase, onCalendar: 'daily',
    execStart: '/bin/true', workingDirectory: '', persistent: true,
  }));
  const text = JSON.stringify(core.buildExport({ cronEntries: [], timers }));
  const plan = await service.plan({ kind: 'import', text });
  const result = await service.execute(plan.token);
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.message, /Warning/);
  for (const t of timers) {
    assert.equal(fs.readFileSync(path.join(unitDir, `${t.unitBase}.timer`), 'utf8'),
      core.buildTimerUnit(t));
    assert.equal(fs.readFileSync(path.join(unitDir, `${t.unitBase}.service`), 'utf8'),
      core.buildServiceUnit(t));
  }
});
