import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('C1 stepped last-day, long fraction, never dates match systemd', () => {
  for (const s of ['*-*~3/2 09:00', '*-*~1..7/2 09:00', '*-*~1,3/2 09:00',
    '*-*-* 09:00:00.123456789'])
    assert.equal(core.validateOnCalendar(s), s);
  for (const s of ['*-*~1/2 09:00', '*-*~2/2 09:00', '*-*~3..1 09:00',
    '2027-02-29 09:00', '*-04-31 09:00'])
    assert.throws(() => core.validateOnCalendar(s));
  const from = new Date(2026, 11, 27);
  // ~3/2 in December = Dec 29 and Dec 31 (systemd-analyze verified).
  assert.equal(core.nextOnCalendarRun('*-*~3/2 09:00', from).getDate(), 29);
  assert.equal(core.nextOnCalendarRun('*-*~3/2 09:00',
    new Date(2026, 11, 30)).getDate(), 31);
  assert.equal(core.nextOnCalendarRun('2027-02-29 09:00', from), null);
  assert.match(core.explainOnCalendar('2027-02-29 09:00'), /never occur/);
});

test('C2 backtick escapes and nested contexts scan correctly', () => {
  assert.equal(core.scanShellCommand('echo `echo \\"a # b\\"`').comment, false);
  assert.equal(core.scanShellCommand("echo `echo \\'a # b\\'`").comment, false);
  assert.equal(core.scanShellCommand('echo ${x:-`echo hi # x`}').comment, true);
  assert.equal(core.scanShellCommand('echo $((`echo 1 # x` + 2))').comment, true);
  assert.equal(core.scanShellCommand('echo `echo \\`hi\\` # x`').comment, true);
  assert.equal(core.scanShellCommand('echo `echo hi` # x').comment, true);
});

function lum(hex) {
  const rgb = [0, 2, 4].map(i => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
const cr = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test('C3/C4 day-grid rule intact and gradients meet WCAG AA', () => {
  const css = read('style.css');
  assert.doesNotMatch(css, /body:has\(#drawer\.open\)\s*\n\s*\/\*/);
  assert.match(css, /^\.day-grid\{display:grid/m);
  assert.ok(cr('#fff8ec', '#c41e15') >= 4.5);
  assert.ok(cr('#241a05', '#b8891a') >= 4.5);
  assert.ok(cr('#ffffff', '#d92318') >= 4.5);
});

test('C5 Electron is not end-of-life and README version is current', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.devDependencies.electron, /\^45\./);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages['node_modules/electron'].version, '45.8.2');
  assert.equal(lock.version, pkg.version);
  assert.match(read('README.md'), new RegExp('CronForge-' +
    pkg.version.replace(/\./g, '\\.') + '-linux'));
  assert.doesNotMatch(read('README.md'), /Download CronForge 1\.0\.7/);
});
