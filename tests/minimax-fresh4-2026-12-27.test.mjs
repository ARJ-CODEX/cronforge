import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('B1 valid systemd calendar forms are accepted and computed', () => {
  for (const s of ['*-*-* 02:00 UTC', '*-*-* 02:00 Asia/Tehran',
    '*-*-* 02:00:00.500', '*-*~1 02:00', '*-*~1,7 02:00',
    '*-*~1..3 02:00', 'daily UTC', 'Mon *-*-* 09:00 Europe/Berlin'])
    assert.equal(core.validateOnCalendar(s), s);
  const from = new Date('2026-12-27T00:00:00Z');
  assert.equal(core.nextOnCalendarRun('*-*-* 02:00 UTC', from).toISOString(),
    '2026-12-27T02:00:00.000Z');
  assert.equal(core.nextOnCalendarRun('*-*-* 02:00 Asia/Tehran', from).toISOString(),
    '2026-12-27T22:30:00.000Z');
  assert.equal(core.nextOnCalendarRun('*-*-* 02:00:00.500', from).getMilliseconds(), 500);
  assert.equal(core.nextOnCalendarRun('*-02~1 02:00', from).getDate(), 28);
  assert.match(core.explainOnCalendar('*-*~1 02:00'), /last day of the month/);
  assert.match(core.explainOnCalendar('daily UTC'), /UTC timezone/);
  assert.throws(() => core.validateOnCalendar('*-*~29'), /not in a form/);
  assert.throws(() => core.validateOnCalendar('*-*~1/2'), /not in a form/);
  assert.throws(() => core.validateOnCalendar('*-*-* 02:00 Invalid/Zone'), /not in a form|timezone/);
});

test('B2 years beyond 2199 are refused like systemd', () => {
  assert.equal(core.validateOnCalendar('2199-12-31'), '2199-12-31');
  assert.throws(() => core.validateOnCalendar('2200-01-01'), /beyond 2199/);
  assert.throws(() => core.validateOnCalendar('2198..2200-01-01'), /beyond 2199/);
  assert.equal(core.nextOnCalendarRun('2200-01-01'), null);
});

test('B3 unknown enabled state is never silently switched on', () => {
  const service = read('service.js');
  assert.match(service, /if \(t\.enabled !== true\) continue;/);
  assert.match(service, /restored not enabled: its enabled status was unknown/);
  assert.doesNotMatch(service, /t\.enabled === false \? 'restored disabled, not enabled' : 'enabled and started/);
  assert.match(read('app.js'), /Enable \(status unknown\)/);
});

test('B4 primary button gradient meets WCAG AA contrast', () => {
  const css = read('style.css');
  const red2 = css.match(/--red2:(#[0-9a-f]{6})/i)[1];
  const lum = h => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
      .map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  assert.ok((lum('#fff8ec') + 0.05) / (lum(red2) + 0.05) >= 4.5,
    `contrast of #fff8ec on ${red2}`);
});
