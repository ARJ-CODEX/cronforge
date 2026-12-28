import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { killChildrenAndWait } = require('../back-law.js');

test('dense OnCalendar calendar is not quadratic', () => {
  const t0 = Date.now();
  const r = core.timerRunsBetween('*-*-* *:*:*',
    new Date(2026, 0, 1), new Date(2026, 0, 31));
  assert.equal(r.runs.length, 1500);
  assert.equal(r.truncated, true);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}ms`);
  const t1 = Date.now();
  const tz = core.timerRunsBetween('*-*-* *:*:* Europe/Berlin',
    new Date(2026, 0, 1), new Date(2026, 0, 31));
  assert.equal(tz.runs.length, 1500);
  assert.ok(Date.now() - t1 < 1500, `tz took ${Date.now() - t1}ms`);
  assert.equal(core.nextOnCalendarRun('*-*-* *:*:*',
    new Date(2026, 0, 1, 23, 59, 58)).getSeconds(), 59);
});

test('explain names restricted hours', () => {
  assert.match(core.explainOnCalendar('*-*-* 09..17:*:00'),
    /every minute during hours 9/);
  assert.match(core.explainOnCalendar('*-*-* 09..17:0/30:00'),
    /every 30 minutes during hours 9/);
  assert.match(core.explainOnCalendar('*-*-* 09,17:*:*'),
    /every second during hours 9, 17/);
  assert.match(core.explainOnCalendar('*-*-* *:*:00'), /every minute\./);
});

test('scanShell sees comments nested inside arithmetic', () => {
  assert.equal(core.scanShellCommand(
    'echo $(( $(echo hi # note) + 1 ))').comment, true);
  assert.equal(core.scanShellCommand(
    'echo $(( ${x:-$(echo hi # note)} + 1 ))').comment, true);
  assert.deepEqual(core.scanShellCommand(
    'echo $(( $(echo 2) + $((3)) + ${x:-1} ))'),
    { comment: false, incomplete: false });
  assert.equal(core.scanShellCommand('echo $(( 2#101 + 1 ))').comment, false);
});

test('rm guard covers bypass spellings, allows local build dirs', () => {
  for (const bad of ['rm -rf --no-preserve-root /', 'rm -rf ${HOME}',
    'rm -rf "$HOME"', 'rm -rf //', 'rm -rf /.', 'rm -rf ..',
    'rm -rf ../', 'rm -rf *', 'rm -rf ~root', 'rm -rf /./etc',
    'rm / -rf', 'rm -rf ${HOME}/', 'rm -rf $HOME/..']) {
    assert.throws(() => core.validateCronCommand(bad), /safety/, bad);
  }
  for (const ok of ['rm -rf ./build', 'rm -rf /tmp/build',
    'rm -f /tmp/app.log', 'echo rm -rf is dangerous']) {
    assert.equal(core.validateCronCommand(ok), ok);
  }
});

test('unit extras see unknown sections and continuations', () => {
  const timer = '[X-Foo]\nDescription=evil\n[Unit]\nDescription=x\n' +
    '[Timer]\nOnCalendar=daily\nUnit=a.service\n[Install]\nWantedBy=timers.target';
  const service = '[Unit]\nDescription=x\n[Service]\nType=oneshot\nExecStart=/bin/true';
  assert.match(core.timerUnitExtras(timer, service, 'a').join(' '), /X-Foo/);
  const cont = '[Unit]\nDescription=x\n[Service]\nType=oneshot\n' +
    'ExecStart=/bin/true \\\n --flag';
  assert.equal(core.parseUnitFile(cont).Service.ExecStart, '/bin/true   --flag');
  const pre = 'Description=evil\n[Unit]\nDescription=x\n[Timer]\n' +
    'OnCalendar=daily\nUnit=a.service';
  assert.ok(core.timerUnitExtras(pre, service, 'a').length > 0);
});

test('back-law kill timeout: signal-killed and survivors stay tracked', async () => {
  const dead = new EventEmitter();
  dead.exitCode = null; dead.signalCode = 'SIGTERM';
  dead.kill = () => { throw new Error('must not signal dead child'); };
  const stubborn = new EventEmitter();
  stubborn.exitCode = null; stubborn.signalCode = null;
  stubborn.kill = () => true; // never exits
  const children = new Set([dead, stubborn]);
  const t0 = Date.now();
  const remaining = await killChildrenAndWait(children, { termMs: 20, killMs: 20 });
  assert.ok(Date.now() - t0 < 500);
  assert.equal(remaining, 1);
  assert.equal(children.has(dead), false);
  assert.equal(children.has(stubborn), true);
});
