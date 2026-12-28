'use strict';
/* CronForge overflow-audit stub (2026-12-17). Hostile seeded data:
   long unbroken schedule names/commands/paths, huge counts, long log lines,
   so tools/ui-overflow.js can prove nothing overflows its frame. */
const { contextBridge } = require('electron');
const LONG = 'VeryLongUnbrokenLabelThatMustNeverOverflowItsFrame1234567890';
const PATH = '/home/user/' + 'a-very-long-directory-name/'.repeat(6) +
  'file-name-that-is-also-very-long.txt';
const CMD = '/usr/bin/rsync -a --delete ' + PATH + ' ' + PATH + '.backup --exclude=' + LONG;
const snapshot = () => ({
  cronAvailable: false, cronMessage: LONG + ' ' + PATH,
  systemdAvailable: true, systemdMessage: '',
  userUnitDir: PATH, backupDir: PATH,
  counts: { cron: 12345678, timers: 9876543, enabled: 8765432, disabled: 765432 },
  cronEntries: [
    { id: 'cron-0', type: 'cron', name: LONG, schedule: '59 23 31 12 6',
      command: CMD, explanation: LONG + ' ' + PATH, enabled: true, external: false,
      lineIndex: 0, nextRun: new Date(Date.now() + 9999 * 86400000).toISOString() },
    { id: 'cron-1', type: 'cron', name: 'External ' + LONG, schedule: '@reboot',
      command: CMD, explanation: 'Runs at reboot.', enabled: false, external: true,
      raw: LONG + ' ' + PATH, lineIndex: 1, nextRun: null },
  ],
  timers: [
    { id: 'timer-0', type: 'timer', name: LONG, unitBase: 'very-long-timer-name-that-keeps-going',
      onCalendar: 'Mon..Sun *-*-* 23:59:59', execStart: CMD,
      description: LONG, explanation: LONG, enabled: true, external: false,
      workingDirectory: PATH, persistent: true, notifyOnFailure: true,
      lastResult: 'exit-code', lastExitStatus: '1234567890',
      lastStart: new Date().toISOString(),
      environment: [{ name: 'PATH', value: PATH + ':' + PATH }],
      nextRun: new Date(Date.now() + 9999 * 86400000).toISOString() },
  ],
  cronInvalidCount: 1234567, cronEnvCount: 2,
  cronEnv: [
    { lineIndex: 0, name: 'PATH', value: PATH + ':' + PATH, valid: true,
      appliesTo: 1234567, entriesBefore: 7654321 },
    { lineIndex: 1, name: LONG, value: LONG + PATH, valid: false,
      reason: LONG + ' ' + PATH, appliesTo: 0, entriesBefore: 0 },
  ],
  analysis: {
    score: 42, counts: { error: 1234567, warning: 7654321, info: 9999999 },
    failedCount: 1234567, issueTotal: 9999999, windowDays: 30,
    issues: [
      { severity: 'error', code: 'x', message: LONG + ' ' + PATH + ' ' + CMD,
        fix: LONG + ' ' + PATH, name: LONG, type: 'cron' },
      { severity: 'warning', code: 'y', message: LONG + ' ' + CMD,
        fix: PATH, name: LONG, type: 'timer' },
    ],
    calendar: {
      considered: 1234567, skippedDisabled: 7654321, skippedUnknown: 9999999,
      skippedOverCap: 1234567, totalRuns: 99999999, collisionTotal: 1234567,
      truncatedCount: 1, truncatedItems: [LONG],
      days: Array.from({ length: 30 }, (_, i) => ({
        date: '2026-12-' + String(i + 1).padStart(2, '0'),
        runCount: 9999999, collisionMinutes: 1234567,
        samples: [{ time: new Date().toISOString(), name: LONG + PATH }],
      })),
      collisions: [{ time: new Date().toISOString(), count: 9999999,
        names: [LONG, LONG + PATH], more: 1234567 }],
    },
  },
  externalTimers: [
    { id: 'ext-0', type: 'timer', name: 'System ' + LONG, unitBase: 'system-timer',
      onCalendar: 'daily', execStart: CMD, description: LONG,
      explanation: 'Daily.', enabled: true, external: true, raw: PATH, nextRun: null },
  ],
});
contextBridge.exposeInMainWorld('cronForge', {
  reportExitState: () => {},
  snapshot: async () => ({ ok: true, data: snapshot() }),
  plan: async () => ({ ok: true, data: { token: 'stub-token',
    title: LONG, preview: CMD + '\n' + LONG + '\n' + PATH } }),
  execute: async () => ({ ok: true, data: { message: 'Done. ' + LONG, output: LONG + '\n' + PATH } }),
  logs: async () => ({ ok: true, data: { text: LONG + ' ' + PATH + '\nshort line\n' + CMD } }),
  exportData: async () => ({ ok: true, data: JSON.stringify({ schedules: [LONG, PATH, CMD] }) }),
  exportFile: async () => ({ ok: true, data: { saved: true, path: PATH } }),
  importFile: async () => ({ ok: true, data: { text: '' } }),
  explain: async () => ({ ok: true, data: { explanation: LONG + ' ' + PATH,
    nextRun: new Date(Date.now() + 9999 * 86400000).toISOString() } }),
  openGithub: async () => {},
});
