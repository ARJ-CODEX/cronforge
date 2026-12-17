'use strict';
/* CronForge overflow-audit stub by A.R.J (2026-12-17). Hostile seeded data:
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
      workingDirectory: PATH, persistent: true,
      nextRun: new Date(Date.now() + 9999 * 86400000).toISOString() },
  ],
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
