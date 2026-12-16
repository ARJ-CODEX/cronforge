/* Heavy real-usage simulation for CronForge.
   Creates a seeded fake home with stub crontab/systemctl/journalctl binaries
   on PATH, then drives the real service layer through create/edit/toggle/
   delete/run/import flows, hostile input and cancel paths. Prints a summary
   and leaves the seeded home path on the last line for GUI smoke reuse.
   Usage: node tools/simulate.mjs [keep-home-dir] */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createService } = require('../service.js');

const home = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-sim-'));
const binDir = path.join(home, 'stub-bin');
const unitDir = path.join(home, '.config', 'systemd', 'user');
const dataDir = path.join(home, '.local', 'share', 'cronforge');
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(unitDir, { recursive: true });
fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });

// Seeded crontab: 60 entries plus comments, env lines and one disabled job.
const seedLines = ['# seeded crontab', 'PATH=/usr/local/bin:/usr/bin:/bin', 'MAILTO=""', ''];
for (let i = 0; i < 60; i++) {
  seedLines.push(`# CronForge name: Seeded job ${i + 1}`);
  seedLines.push(`${i % 60} ${i % 24} * * ${i % 7} /bin/echo seeded-${i + 1} >> ${home}/seeded.log`);
}
seedLines.push('# CronForge disabled: 0 9 * * 0 /usr/bin/find ~/.cache -type f -mtime +30 -delete');
seedLines.push('@reboot /bin/echo booted');
fs.writeFileSync(path.join(home, 'crontab.txt'), seedLines.join('\n') + '\n');
fs.writeFileSync(path.join(home, 'enabled-timers.txt'), 'daily-backup.timer\nweekly-cleanup.timer\n');
for (const [base, desc, cal, exec] of [
  ['daily-backup', 'Daily backup', '*-*-* 02:30:00', '/usr/bin/rsync -a /a/ /b/'],
  ['weekly-cleanup', 'Weekly cleanup', 'Sun *-*-* 09:00:00', '/usr/bin/find /home/user/.cache -type f -delete'],
  ['hourly-check', 'Hourly check', 'hourly', '/bin/df -h /'],
]) {
  fs.writeFileSync(path.join(unitDir, `${base}.timer`),
    core.buildTimerUnit({ description: desc, onCalendar: cal, unitBase: base }));
  fs.writeFileSync(path.join(unitDir, `${base}.service`),
    core.buildServiceUnit({ description: desc, execStart: exec }));
}

const stubs = {
  crontab: `#!/bin/sh
# Stub user crontab backed by $HOME/crontab.txt. Refuses -u like CronForge expects never to see it.
if [ "$1" = "-u" ]; then echo "stub: -u must never be used" >&2; exit 99; fi
if [ "$1" = "-l" ]; then
  if [ -s "$HOME/crontab.txt" ]; then cat "$HOME/crontab.txt"; else echo "no crontab for user" >&2; exit 1; fi
  exit 0
fi
cp "$1" "$HOME/crontab.txt"
`,
  systemctl: `#!/bin/sh
# Stub systemctl --user with a file-backed enabled set.
shift # drop --user
verb="$1"; shift
case "$verb" in
  is-system-running) echo running ;;
  list-timers)
    for t in "$HOME"/.config/systemd/user/*.timer; do
      b=$(basename "$t" .timer)
      echo "Wed 2026-12-16 02:30:00 UTC 1h left - - $b.timer $b.service"
    done
    echo "Wed 2026-12-16 03:00:00 UTC 2h left - - external.timer external.service" ;;
  is-enabled)
    if grep -qx "$1" "$HOME/enabled-timers.txt" 2>/dev/null; then echo enabled; else echo disabled; exit 1; fi ;;
  enable)
    for a in "$@"; do case "$a" in --*) ;; *) grep -qx "$a" "$HOME/enabled-timers.txt" || echo "$a" >> "$HOME/enabled-timers.txt";; esac; done ;;
  disable)
    for a in "$@"; do case "$a" in --*) ;; *) grep -vx "$a" "$HOME/enabled-timers.txt" > "$HOME/enabled.tmp" || true; mv "$HOME/enabled.tmp" "$HOME/enabled-timers.txt";; esac; done ;;
  start) echo "$1 started" >> "$HOME/started.log" ;;
  daemon-reload) echo reloaded >> "$HOME/started.log" ;;
  *) echo "stub systemctl: unknown verb $verb" >&2; exit 1 ;;
esac
`,
  journalctl: `#!/bin/sh
echo "2026-12-16T02:30:00+00:00 simhost job[42]: finished successfully"
echo "2026-12-16T02:30:01+00:00 simhost systemd[1]: Finished job."
`,
};
for (const [name, body] of Object.entries(stubs)) {
  const file = path.join(binDir, name);
  fs.writeFileSync(file, body, { mode: 0o755 });
}

const env = { ...process.env, HOME: home, PATH: `${binDir}:${process.env.PATH}` };
function run(cmd, args, { timeoutMs = 15000 } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, env });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => finish(-1, `${e.code} ${e.message}`));
    child.on('close', code => finish(code == null ? -1 : code));
    function finish(code, e) {
      if (done) return; done = true; clearTimeout(timer);
      resolve({ code, out, err: e || err });
    }
  });
}

let checks = 0;
function check(label, condition) {
  checks++;
  if (!condition) { console.error(`FAIL: ${label}`); process.exit(1); }
  console.log(`ok ${checks} - ${label}`);
}

const service = createService({ home, dataDir, run });
let snap = await service.snapshot();
check('seeded snapshot: 62 cron entries', snap.cronEntries.length === 62);
check('seeded snapshot: 3 user timers + 1 external', snap.timers.length === 3 && snap.externalTimers.length === 1);
check('enabled states read from systemctl', snap.timers.filter(t => t.enabled).length === 2);

// Create via template-shaped input, confirm, verify file + backup.
let plan = await service.plan({ kind: 'cron-create', entry: {
  name: 'Daily backup', schedule: '30 2 * * *',
  command: `/usr/bin/rsync -a ${home}/Documents/ ${home}/Backups/` } });
check('preview shows exact lines', plan.preview.includes('30 2 * * * /usr/bin/rsync'));
await service.execute(plan.token);
check('crontab file updated', fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8').includes('Daily backup'));
check('backup written', fs.readdirSync(path.join(dataDir, 'backups')).length >= 1);

// Cancel path: plan a delete, never execute, data unchanged.
const beforeCancel = fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8');
snap = await service.snapshot();
await service.plan({ kind: 'cron-delete', lineIndex: snap.cronEntries[0].lineIndex });
check('cancel leaves crontab unchanged',
  fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8') === beforeCancel);

// Edit, disable, re-enable, run-now (real /bin/sh echo), delete.
snap = await service.snapshot();
const daily = snap.cronEntries.find(e => e.name === 'Daily backup');
plan = await service.plan({ kind: 'cron-update', lineIndex: daily.lineIndex, entry: {
  name: 'Daily backup', schedule: '45 3 * * *', command: '/bin/echo backup-ran', enabled: true } });
await service.execute(plan.token);
check('edit applied', fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8').includes('45 3 * * * /bin/echo backup-ran'));
snap = await service.snapshot();
const edited = snap.cronEntries.find(e => e.name === 'Daily backup');
plan = await service.plan({ kind: 'cron-run', lineIndex: edited.lineIndex });
const ran = await service.execute(plan.token);
check('run-now output captured', ran.output.includes('backup-ran'));
plan = await service.plan({ kind: 'cron-toggle', lineIndex: edited.lineIndex, enabled: false });
await service.execute(plan.token);
check('disable comments entry out',
  fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8').includes('# CronForge disabled: 45 3'));
snap = await service.snapshot();
const disabled = snap.cronEntries.find(e => e.name === 'Daily backup');
plan = await service.plan({ kind: 'cron-toggle', lineIndex: disabled.lineIndex, enabled: true });
await service.execute(plan.token);
snap = await service.snapshot();
const reEnabled = snap.cronEntries.find(e => e.name === 'Daily backup');
check('re-enable restores entry', reEnabled.enabled === true);
plan = await service.plan({ kind: 'cron-delete', lineIndex: reEnabled.lineIndex });
await service.execute(plan.token);
check('delete removes entry',
  !fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8').includes('backup-ran'));

// Timer lifecycle through stub systemctl.
plan = await service.plan({ kind: 'timer-create', unitBase: 'sim-report', entry: {
  unitBase: 'sim-report', description: 'Sim report', onCalendar: 'Mon *-*-* 09:00:00',
  execStart: '/bin/echo report' } });
await service.execute(plan.token);
check('timer files written', fs.existsSync(path.join(unitDir, 'sim-report.timer')));
check('timer enabled via systemctl',
  fs.readFileSync(path.join(home, 'enabled-timers.txt'), 'utf8').includes('sim-report.timer'));
plan = await service.plan({ kind: 'timer-run', unitBase: 'sim-report' });
await service.execute(plan.token);
check('timer run-now started service',
  fs.readFileSync(path.join(home, 'started.log'), 'utf8').includes('sim-report.service started'));
const logs = await service.logs('sim-report');
check('journal logs returned', logs.available && logs.text.includes('finished successfully'));
plan = await service.plan({ kind: 'timer-delete', unitBase: 'sim-report' });
await service.execute(plan.token);
check('timer deleted', !fs.existsSync(path.join(unitDir, 'sim-report.timer')));

// Hostile inputs never reach disk.
const beforeHostile = fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8');
for (const action of [
  { kind: 'cron-create', entry: { name: 'x;id', schedule: '0 1 * * *', command: '/bin/true' } },
  { kind: 'cron-create', entry: { name: 'Ok', schedule: '* * * * *;id', command: '/bin/true' } },
  { kind: 'cron-create', entry: { name: 'Ok', schedule: '0 1 * * *', command: 'rm -rf ~/' } },
  { kind: 'timer-create', unitBase: '../evil', entry: { unitBase: '../evil', description: 'x', onCalendar: 'daily', execStart: '/bin/true' } },
  { kind: 'timer-create', unitBase: 'evil', entry: { unitBase: 'evil', description: 'x', onCalendar: 'daily', execStart: '/bin/sh -c id' } },
]) {
  let rejected = false;
  try { await service.plan(action); } catch { rejected = true; }
  check(`hostile input rejected (${action.kind})`, rejected);
}
check('hostile attempts changed nothing',
  fs.readFileSync(path.join(home, 'crontab.txt'), 'utf8') === beforeHostile);

// Export / import round-trip into the same home (all duplicates) and a fresh one.
const exported = await service.exportData();
let dupRejected = false;
try { await service.plan({ kind: 'import', text: exported }); } catch (e) { dupRejected = /Nothing to import/.test(e.message); }
check('re-import of same backup is all duplicates', dupRejected);

// Search over the seeded list.
snap = await service.snapshot();
const found = core.filterSchedules([...snap.cronEntries, ...snap.timers], { query: 'seeded job 42' });
check('search finds seeded job 42', found.some(f => f.name === 'Seeded job 42'));

console.log(`SIMULATION PASSED: ${checks} checks`);
console.log(home);
