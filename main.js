'use strict';
/* CronForge main process. Owner: A.R.J. https://github.com/ARJ-CODEX/cronforge
   Sandboxed renderer, context isolation, narrow validated IPC, argument-array
   process execution only, tracked and timed-out children killed on quit. */
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { installBackLaw, killChildrenAndWait, waitUntil } = require('./back-law');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { runProcess, killTree, resolveHelperCommand, safeHelperEnv, cronRunEnv } = require('./proc');
const { createService } = require('./service');
const { atomicExportFile } = require('./export-file');
const core = require('./core');
const { pathToFileURL } = require('url');
const INDEX_URL = pathToFileURL(path.join(__dirname, 'index.html')).href;

const HOME = os.homedir();
const DATA_DIR = process.env.CRONFORGE_DATA_DIR
  || path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'cronforge');
const children = new Set();
let win = null;

function run(cmd, args, { timeoutMs = 15000, killGroupOnSettle = true, cwd = undefined } = {}) {
  // Helpers (crontab/systemctl/journalctl) are resolved only from
  // trusted root-owned locations with a fixed PATH: an inherited
  // PATH must never decide which binary receives the user's crontab.
  // The one shell command is the user's own confirmed cron line,
  // run with cron's minimal environment instead of the desktop's.
  const resolved = resolveHelperCommand(cmd);
  if (!resolved) {
    return Promise.resolve({ code: -1, out: '', missing: true,
      err: `ENOENT: ${cmd} was not found in a trusted system location`,
      timedOut: false, truncated: false, errTruncated: false });
  }
  const env = cmd === '/bin/sh' ? cronRunEnv(HOME) : safeHelperEnv();
  return runProcess(resolved, args, { timeoutMs, children, env, killGroupOnSettle, cwd });
}

/* IPC sender guard: only this app's own window showing its own
   index.html may call the bridge. Any other frame/page that somehow
   gains the preload gets nothing. */
function isTrustedSender(event) {
  return Boolean(win && !win.isDestroyed() && event &&
    event.sender === win.webContents &&
    event.senderFrame && event.senderFrame.url === INDEX_URL);
}

const service = createService({ home: HOME, dataDir: DATA_DIR, run,
  // Failure notification and overlap locks shell out to these two
  // helpers at job time by their exact /usr/bin paths (the wrapper
  // and template unit hard-code them), so availability must check
  // those exact paths: a copy only in /bin or /usr/local/bin would
  // report "available" while every wrapped job failed to start.
  // Only a trusted root-owned copy counts, and a missing one is
  // disclosed instead of silently never notifying.
  notifySendAvailable: resolveHelperCommand('/usr/bin/notify-send') !== null,
  flockAvailable: resolveHelperCommand('/usr/bin/flock') !== null });

function killChildren() {
  /* Quit path: signal whole process groups. The old unref()ed SIGKILL
     escalation could silently never fire once the app exited, leaving
     grandchildren orphaned; the back-law cleanup is the graceful path,
     this final sweep guarantees nothing survives quit. */
  for (const child of [...children]) killTree(child, 'SIGKILL');
  children.clear();
}

/* Back law (2026-12-17): closing the window asks Stay / Exit first,
   with stronger wording while work is running; a confirmed exit runs
   cleanup and waits for it, leaving no zombie processes. */
let backLawBusy = 0;
function backLawTrack(fn) {
  backLawBusy++;
  return Promise.resolve().then(fn).finally(() => { backLawBusy--; });
}
const backLaw = installBackLaw({
  app, dialog, ipcMain, appName: 'CronForge', isTrustedSender,
  runningDetail: 'A schedule change is being written. Exiting will wait for the write to finish before closing.',
  getRunning: () => backLawBusy > 0,
  cleanup: async () => {
    await waitUntil(() => backLawBusy === 0, 10000);
        await killChildrenAndWait(children);
  },
});
function createWindow() {
  const smokeWidth = Number(process.env.CRONFORGE_SMOKE_WIDTH) || 0;
  win = new BrowserWindow({
    width: smokeWidth || 1180, height: 800, minWidth: 380, minHeight: 560,
    title: 'CronForge', backgroundColor: '#0a0908',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (['https://github.com/ARJ-CODEX', 'https://github.com/ARJ-CODEX/', 'https://github.com/ARJ-CODEX/cronforge', 'https://github.com/ARJ-CODEX/cronforge/', 'https://arj-apps.pages.dev', 'https://arj-apps.pages.dev/', 'https://arj-donate.pages.dev', 'https://arj-donate.pages.dev/'].includes(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  // Only the app's own page may ever load in this window. Allowing any
  // file:// URL would hand the preload bridge to another local page.
  const guardNavigation = (event, url) => {
    if (url !== INDEX_URL) event.preventDefault();
  };
  win.webContents.on('will-navigate', guardNavigation);
  win.webContents.on('will-redirect', guardNavigation);
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  backLaw.guard(win);
  win.loadFile(path.join(__dirname, 'index.html'));
  const shot = process.env.CRONFORGE_SMOKE_SCREENSHOT;
  if (shot) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise(r => setTimeout(r, 4000));
      try {
        const metrics = await win.webContents.executeJavaScript(`(() => {
          const de = document.documentElement;
          const overflowX = de.scrollWidth > de.clientWidth + 1;
          const cards = document.querySelectorAll('.card').length;
          const title = document.title;
          const bodyText = document.body.innerText.slice(0, 4000);
          const first = document.querySelector('.card');
          const rect = first ? first.getBoundingClientRect() : null;
          const cs = first ? getComputedStyle(first) : null;
          return { overflowX, scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, cards, title, bodyText,
            firstCard: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
            firstCardOpacity: cs ? cs.opacity : null, innerH: window.innerHeight };
        })()`);
        let png = Buffer.alloc(0);
        for (let attempt = 0; attempt < 6 && png.length === 0; attempt++) {
          win.show(); win.focus();
          await new Promise(r => setTimeout(r, 600));
          png = (await win.webContents.capturePage()).toPNG();
        }
        await fsp.writeFile(shot, png);
        await fsp.writeFile(shot + '.json', JSON.stringify(metrics, null, 2));
      } catch (e) {
        await fsp.writeFile(shot + '.json', JSON.stringify({ error: String(e) }));
      }
      app.quit();
    });
  }
}

function wrap(fn) {
  return async (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Untrusted sender refused.' };
    try { return { ok: true, data: await fn(payload || {}) }; }
    catch (e) {
      return { ok: false, error: String(e && e.message || e).slice(0, 1000),
        code: e && typeof e.code === 'string' ? e.code : undefined };
    }
  };
}
function checkObject(v, what) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} is malformed.`);
  return v;
}

function registerIpc() {
  ipcMain.handle('cf:snapshot', wrap(async () => service.snapshot()));
  ipcMain.handle('cf:plan', wrap(async payload => {
    checkObject(payload, 'Action');
    if (JSON.stringify(payload).length > 2_100_000) throw new Error('Action is too large.');
    return service.plan(payload);
  }));
  ipcMain.handle('cf:execute', wrap(async payload => {
    checkObject(payload, 'Confirmation');
    return backLawTrack(() => service.execute(payload.token));
  }));
  ipcMain.handle('cf:logs', wrap(async payload => {
    checkObject(payload, 'Log request');
    return service.logs(payload.unitBase);
  }));
  ipcMain.handle('cf:export', wrap(async () => service.exportData()));
  ipcMain.handle('cf:export-file', wrap(async () => {
    const text = await service.exportData();
    const result = await dialog.showSaveDialog(win, {
      title: 'Export CronForge backup',
      defaultPath: path.join(HOME, 'cronforge-backup.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    // Atomic + read-back verified: a failed export never truncates an
    // existing backup into a partial file.
    const written = await atomicExportFile(result.filePath, text);
    return { saved: true, path: written };
  }));
  ipcMain.handle('cf:import-file', wrap(async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Import CronForge backup',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths.length) return { text: '' };
    const stat = await fsp.stat(result.filePaths[0]);
    if (!stat.isFile() || stat.size > 2_000_000) throw new Error('That file is too large to be a CronForge backup (maximum about 2 MB).');
    // Read with a hard cap: the file could grow after stat, and an
    // unbounded read of a swapped-in huge file must not exhaust memory.
    const handle = await fsp.open(result.filePaths[0], 'r');
    try {
      const chunks = [];
      let total = 0;
      for (;;) {
        const buf = Buffer.alloc(65536);
        const { bytesRead } = await handle.read(buf, 0, buf.length, null);
        if (!bytesRead) break;
        total += bytesRead;
        if (total > 2_000_000) {
          throw new Error('That file is too large to be a CronForge backup (maximum about 2 MB).');
        }
        chunks.push(buf.subarray(0, bytesRead));
      }
      return { text: Buffer.concat(chunks).toString('utf8') };
    } finally { await handle.close(); }
  }));
  ipcMain.handle('cf:explain', wrap(async payload => {
    checkObject(payload, 'Schedule');
    if (payload.type === 'timer') {
      const v = core.validateOnCalendar(payload.schedule);
      const next = core.nextOnCalendarRun(v);
      return { explanation: core.explainOnCalendar(v), nextRun: next ? next.toISOString() : null };
    }
    const parsed = core.parseCronExpression(payload.schedule);
    const next = core.nextCronRun(parsed);
    return { explanation: core.explainCron(parsed), nextRun: next ? next.toISOString() : null };
  }));
  ipcMain.handle('cf:open-github', wrap(async () => {
    await shell.openExternal('https://github.com/ARJ-CODEX/cronforge');
    return true;
  }));
}

if (process.env.CRONFORGE_SMOKE_SCREENSHOT) app.disableHardwareAcceleration();
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(() => {
    registerIpc();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('before-quit', killChildren);
  app.on('window-all-closed', () => { killChildren(); if (process.platform !== 'darwin') app.quit(); });
  // Safety net: never leave tracked children behind.
  process.on('exit', () => {
    for (const child of children) killTree(child, 'SIGKILL');
  });
}
