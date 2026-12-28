import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');

test('fresh9: rm guard sees through glued shell operators', () => {
  for (const bad of [
    'rm -rf /;echo hi', 'rm -rf /&&echo hi', 'rm -rf /||echo hi',
    'echo hi;rm -rf /', 'true&&rm -rf /', '(rm -rf /)',
    'rm -rf /|cat', 'rm -rf /&', 'rm -rf /*;echo hi',
    'sudo rm -rf /;echo hi', 'rm -rf ~;echo hi', 'rm -rf $HOME;echo hi',
    'x=$(rm -rf /)', 'rm -rf /etc;echo hi', 'rm${IFS}-rf${IFS}/',
    'rm -rf /{etc,home}', "'rm' -rf /", 'rm -rf ./build>/tmp/x;rm -rf /',
    'rm -rf / >/tmp/log;echo hi',
  ]) assert.throws(() => core.validateCronCommand(bad), /rejected for safety/, bad);
  for (const ok of [
    'rm -rf ./build;echo done', 'rm -rf ./build&&echo done',
    'echo rm -rf is dangerous', "echo 'rm -rf /'",
    'rm -rf /tmp/build;echo done', 'rm -f /tmp/app.log',
    'rm -rf ./build >/tmp/log 2>&1',
  ]) assert.equal(core.validateCronCommand(ok), ok);
});

test('fresh9: DST nonexistent time is skipped, ambiguous uses first occurrence', () => {
  // systemd-analyze: 2026-03-08 02:30 America/New_York never elapses;
  // next is 2026-03-09. 2026-11-01 01:30 elapses at EDT (05:30Z) only.
  assert.equal(
    core.nextOnCalendarRun('*-*-* 02:30:00 America/New_York', new Date('2026-03-08T05:00:00Z')).toISOString(),
    '2026-03-09T06:30:00.000Z');
  assert.equal(
    core.nextOnCalendarRun('*-*-* 01:30:00 America/New_York', new Date('2026-11-01T04:00:00Z')).toISOString(),
    '2026-11-01T05:30:00.000Z');
  assert.equal(
    core.nextOnCalendarRun('*-*-* 01:30:00 America/New_York', new Date('2026-11-01T05:31:00Z')).toISOString(),
    '2026-11-02T06:30:00.000Z');
  assert.deepEqual(
    core.timerRunsBetween('*-*-* 02:30:00 America/New_York',
      new Date('2026-03-07T00:00:00Z'), new Date('2026-03-10T00:00:00Z')).runs.map(d => d.toISOString()),
    ['2026-03-07T07:30:00.000Z', '2026-03-09T06:30:00.000Z']);
  assert.deepEqual(
    core.timerRunsBetween('*-*-* 01:30:00 America/New_York',
      new Date('2026-10-31T00:00:00Z'), new Date('2026-11-03T00:00:00Z')).runs.map(d => d.toISOString()),
    ['2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']);
});

test('fresh9: dense DST day does not block and counts the gap exactly', () => {
  const started = Date.now();
  const r = core.timerRunsBetween('*-*-* *:*:* America/New_York',
    new Date('2026-03-08T17:00:00Z'), new Date('2026-04-07T00:00:00Z'));
  assert.equal(r.runs.length, 1500);
  assert.equal(r.truncated, true);
  assert.equal(r.runs[0].toISOString(), '2026-03-08T17:00:01.000Z');
  assert.ok(Date.now() - started < 400, `dense DST took ${Date.now() - started}ms`);
  // Spring-forward day has 23 hours of wall times; fall-back day 24
  // (the repeated hour elapses once, at its first occurrence).
  assert.equal(core.timerRunsBetween('2026-03-08 *:*:* America/New_York',
    new Date('2026-03-08T00:00:00Z'), new Date('2026-03-09T12:00:00Z'), 100000).runs.length, 82800);
  assert.equal(core.timerRunsBetween('2026-11-01 *:*:* America/New_York',
    new Date('2026-11-01T00:00:00Z'), new Date('2026-11-02T12:00:00Z'), 100000).runs.length, 86400);
  // A window starting before the gap keeps the runs before it.
  const before = core.timerRunsBetween('2026-03-08 *:*:* America/New_York',
    new Date('2026-03-08T06:30:00Z'), new Date('2026-03-08T12:00:00Z'), 100000);
  assert.equal(before.runs.length, 19800);
  assert.equal(before.runs[0].toISOString(), '2026-03-08T06:30:01.000Z');
});
