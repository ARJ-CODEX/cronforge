'use strict';
/* CronForge service: all crontab / systemd user-timer I/O.
   Rules enforced here, not in the renderer:
   - Only the current user's crontab (never -u, never system files).
   - Only unit files inside ~/.config/systemd/user.
   - Every write/run first becomes a preview plan with an expiring,
     single-use token; execution uses the stored payload, never fresh
     renderer input, and refuses if the underlying data changed.
   - Commands run through execFile-style argument arrays, never a shell
     string, except an explicit user cron command run-now which is the
     user's own scheduled shell line and is confirmed first.
   Owner: A.R.J. */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const core = require('./core');

const PLAN_TTL_MS = 5 * 60 * 1000;

function sha(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }
function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function err(message, code) { const e = new Error(message); e.code = code || 'SERVICE'; return e; }

function createService({ home, dataDir, run, now = () => Date.now() }) {
  if (!home || !dataDir || typeof run !== 'function') throw new Error('service requires home, dataDir and run');
  const userUnitDir = path.join(home, '.config', 'systemd', 'user');
  const backupDir = path.join(dataDir, 'backups');
  const plans = new Map();

  /* Path guard: a symlinked component must not redirect writes outside
     the one allowed root. Canonicalize with realpath after creating the
     directory, then require the exact expected location and re-check. */
  async function assertExactDir(dir, root, rel, label) {
    await fsp.mkdir(dir, { recursive: true });
    const realRoot = await fsp.realpath(root);
    const realDir = await fsp.realpath(dir);
    if (realDir !== path.join(realRoot, rel)) {
      throw err(`${label} resolves to ${realDir}, outside its allowed location ` +
        `${path.join(realRoot, rel)}. CronForge refuses to write through a ` +
        `symbolic link there; remove the link and try again. Nothing was changed.`);
    }
    return realDir;
  }
  const guardUnitDir = () => assertExactDir(userUnitDir, home,
    path.join('.config', 'systemd', 'user'), 'Your systemd user unit folder');
  async function ensureDirs() {
    await fsp.mkdir(dataDir, { recursive: true });
    await assertExactDir(backupDir, dataDir, 'backups', 'The CronForge backup folder');
  }
  async function writeBackup(label, content) {
    await ensureDirs();
    const file = path.join(backupDir, `${label}-${stamp()}-${crypto.randomBytes(3).toString('hex')}.txt`);
    await fsp.writeFile(file, content, { encoding: 'utf8', mode: 0o600 });
    return file;
  }

  /* ---------- availability + reading ---------- */
  async function readCrontab() {
    const r = await run('crontab', ['-l'], { timeoutMs: 10000 });
    if (r.code === -1 && /ENOENT|not found/i.test(r.err || '')) {
      return { available: false, text: '', message: 'The crontab command was not found on this computer, so cron schedules cannot be read or changed. Install the cron package for your distribution, then refresh. CronForge has not changed anything.' };
    }
    if (r.code !== 0) {
      if (/no crontab/i.test(r.err || '') || /no crontab/i.test(r.out || '')) {
        return { available: true, text: '', message: '' };
      }
      return { available: false, text: '', message: `Your crontab could not be read (${(r.err || 'unknown error').trim().slice(0, 200)}). CronForge will not write to it until it can be read safely.` };
    }
    return { available: true, text: r.out || '', message: '' };
  }

  async function systemdStatus() {
    const r = await run('systemctl', ['--user', 'is-system-running'], { timeoutMs: 8000 });
    if (r.code === -1 && /ENOENT|not found/i.test(r.err || '')) {
      return { available: false, message: 'systemctl was not found on this computer, so systemd user timers cannot be managed here. CronForge has not changed anything.' };
    }
    const out = (r.out || '').trim();
    if (['running', 'degraded', 'starting', 'maintenance'].includes(out)) return { available: true, message: '' };
    return { available: false, message: 'No systemd user session answered on this computer, so timers cannot be enabled, disabled or run right now. Timer files in your user folder are still shown, and editing them is blocked until the user session is available. CronForge has not changed anything.' };
  }

  async function listTimerFiles() {
    let names = [];
    try { names = await fsp.readdir(userUnitDir); } catch { return []; }
    const timers = [];
    for (const name of names.filter(n => n.endsWith('.timer')).sort()) {
      const unitBase = name.slice(0, -'.timer'.length);
      const timerPath = path.join(userUnitDir, name);
      const servicePath = path.join(userUnitDir, `${unitBase}.service`);
      let timerText = '', serviceText = '';
      try { timerText = await fsp.readFile(timerPath, 'utf8'); } catch { continue; }
      try { serviceText = await fsp.readFile(servicePath, 'utf8'); } catch { /* paired service may be missing */ }
      const t = core.parseUnitFile(timerText);
      const s = core.parseUnitFile(serviceText);
      const onCalendarRaw = (t.Timer && t.Timer.OnCalendar) || '';
      const onCalendar = Array.isArray(onCalendarRaw) ? onCalendarRaw[0] : onCalendarRaw;
      const execStart = (s.Service && s.Service.ExecStart) || '';
      const description = (t.Unit && t.Unit.Description) || (s.Unit && s.Unit.Description) || '';
      let explanation = '', nextRun = null;
      try { explanation = core.explainOnCalendar(onCalendar); const n = core.nextOnCalendarRun(onCalendar); nextRun = n ? n.toISOString() : null; } catch { /* shown as-is */ }
      timers.push({
        id: `timer:${unitBase}`, type: 'timer', unitBase, name: description || unitBase,
        description, onCalendar, execStart: Array.isArray(execStart) ? execStart[0] : execStart,
        workingDirectory: (s.Service && s.Service.WorkingDirectory) || '',
        persistent: !t.Timer || String(t.Timer.Persistent).toLowerCase() !== 'false',
        enabled: null, // filled from systemctl when available
        explanation, nextRun, timerText, serviceText, hasService: Boolean(serviceText),
        fingerprint: sha(timerText + '\0' + serviceText),
      });
    }
    return timers;
  }

  async function snapshot() {
    const [cron, sysd, timerFiles] = await Promise.all([readCrontab(), systemdStatus(), listTimerFiles()]);
    const cronEntries = cron.available ? core.parseCrontab(cron.text).entries : [];
    let timers = timerFiles;
    let externalTimers = [];
    if (sysd.available) {
      const listed = await run('systemctl', ['--user', 'list-timers', '--all', '--no-legend', '--plain'], { timeoutMs: 10000 });
      const rows = core.parseListTimers(listed.out || '');
      const known = new Set(timers.map(t => `${t.unitBase}.timer`));
      externalTimers = rows.filter(r => !known.has(r.timer)).map(r => ({
        id: `timer-ext:${r.timer}`, type: 'timer', unitBase: r.timer.replace(/\.timer$/, ''),
        name: r.timer, description: 'Managed outside your user unit folder', onCalendar: '',
        execStart: '', enabled: true, external: true, explanation: 'Read-only here: this timer does not live in your user unit folder, so CronForge will not edit or delete it.',
        nextRun: null, raw: r.raw,
      }));
      // Enabled state per user timer (bounded, argument-array calls only).
      await Promise.all(timers.map(async t => {
        const r = await run('systemctl', ['--user', 'is-enabled', `${t.unitBase}.timer`], { timeoutMs: 8000 });
        const v = (r.out || '').trim();
        t.enabled = v === 'enabled' || v === 'enabled-runtime' || v === 'static';
        t.enabledState = v || 'unknown';
      }));
    } else {
      for (const t of timers) { t.enabled = false; t.enabledState = 'unknown (no user session)'; }
    }
    return {
      cronAvailable: cron.available, cronMessage: cron.message,
      systemdAvailable: sysd.available, systemdMessage: sysd.message,
      cronEntries, timers, externalTimers,
      userUnitDir, backupDir,
      counts: {
        cron: cronEntries.length, timers: timers.length,
        enabled: cronEntries.filter(e => e.enabled).length + timers.filter(t => t.enabled).length,
        disabled: cronEntries.filter(e => !e.enabled).length + timers.filter(t => !t.enabled).length,
      },
    };
  }

  /* ---------- plan machinery ---------- */
  function makePlan(kind, title, preview, payload, baseFingerprint) {
    // Expire stale plans opportunistically; no timers, so nothing to leak.
    const t = now();
    for (const [k, v] of plans) if (v.expiresAt < t) plans.delete(k);
    const token = crypto.randomBytes(24).toString('hex');
    const plan = { token, kind, title, preview, payload, baseFingerprint, createdAt: t, expiresAt: t + PLAN_TTL_MS };
    plans.set(token, plan);
    return { token, kind, title, preview, expiresAt: plan.expiresAt };
  }
  function takePlan(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) throw err('Confirmation token is invalid. Nothing was changed.', 'PLAN');
    const plan = plans.get(token);
    plans.delete(token); // single-use, even on failure
    if (!plan) throw err('This confirmation has already been used or was never issued. Nothing was changed. Review the change again.', 'PLAN');
    if (plan.expiresAt < now()) throw err('This confirmation expired after 5 minutes. Nothing was changed. Review the change again.', 'PLAN');
    return plan;
  }

  async function installCrontab(newText, previousText) {
    await ensureDirs();
    const backup = await writeBackup('crontab-before', previousText || '(no previous crontab)\n');
    const tmp = path.join(dataDir, `crontab-new-${crypto.randomBytes(6).toString('hex')}.txt`);
    await fsp.writeFile(tmp, newText, { encoding: 'utf8', mode: 0o600 });
    try {
      const r = await run('crontab', [tmp], { timeoutMs: 10000 });
      if (r.code !== 0) throw err(`crontab refused the new schedule list: ${(r.err || r.out || 'unknown error').trim().slice(0, 300)}. Your previous crontab was backed up to ${backup} and no partial change was kept by CronForge.`);
    } finally {
      await fsp.unlink(tmp).catch(() => {});
    }
    /* Read-back verification of the complete crontab (every line), so a
       silent partial install is reported instead of claimed as done. */
    const back = await readCrontab();
    const norm = t => String(t || '').replace(/\n*$/, '\n');
    if (!back.available || norm(back.text) !== norm(newText)) {
      throw err(`The new crontab could not be verified after installing it. ` +
        `Your previous crontab was backed up to ${backup}; review the current ` +
        `schedule list before making more changes.`);
    }
    return backup;
  }

  function validateCronEntryInput(input) {
    if (!input || typeof input !== 'object') throw err('Schedule details are missing.');
    const name = core.validateName(input.name);
    core.parseCronExpression(input.schedule);
    return { name, schedule: String(input.schedule).trim().replace(/\s+/g, ' '),
      command: core.validateCronCommand(input.command), enabled: input.enabled !== false };
  }
  function validateTimerInput(input) {
    if (!input || typeof input !== 'object') throw err('Timer details are missing.');
    return {
      unitBase: core.validateUnitBase(input.unitBase),
      description: core.validateDescription(input.description) || core.validateName(input.name || input.unitBase),
      onCalendar: core.validateOnCalendar(input.onCalendar),
      execStart: core.validateExecStart(input.execStart),
      workingDirectory: core.validateWorkingDirectory(input.workingDirectory),
      persistent: input.persistent !== false,
    };
  }

  /* Create a preview plan. Nothing is written here. */
  async function plan(action) {
    if (!action || typeof action !== 'object' || typeof action.kind !== 'string') throw err('Unknown action.');
    const kind = action.kind;

    if (kind.startsWith('cron-') || kind === 'import') {
      const cron = await readCrontab();
      if (!cron.available) throw err(cron.message);
      const base = sha(cron.text);
      if (kind === 'cron-create') {
        const entry = validateCronEntryInput(action.entry);
        const newText = core.applyCronMutation(cron.text, { kind: 'create', entry });
        return makePlan(kind, 'Create cron schedule',
          `These exact lines will be added to your user crontab:\n\n${core.cronEntryLines(entry).join('\n')}\n\n${core.explainCron(entry.schedule)}\nYour current crontab is backed up first. System schedules are never touched.`,
          { entry, newText }, base);
      }
      if (kind === 'cron-update' || kind === 'cron-delete' || kind === 'cron-toggle' || kind === 'cron-run') {
        const lineIndex = Number(action.lineIndex);
        if (!Number.isInteger(lineIndex) || lineIndex < 0) throw err('Schedule reference is invalid.');
        const { entries } = core.parseCrontab(cron.text);
        const target = entries.find(e => e.lineIndex === lineIndex);
        if (!target) throw err('That schedule no longer exists in your crontab. Refresh and try again.');
        if (kind === 'cron-run') {
          core.validateCronCommand(target.command);
          return makePlan(kind, 'Run now',
            `This exact command from your crontab will run once, right now, as your user:\n\n${target.command}\n\nIt runs through your shell exactly as cron would run it, with a 60 second limit. Output is shown afterwards.`,
            { lineIndex, command: target.command }, base);
        }
        if (kind === 'cron-delete') {
          const newText = core.applyCronMutation(cron.text, { kind: 'delete', lineIndex, expectedRaw: target.raw });
          return makePlan(kind, 'Delete cron schedule',
            `This exact line will be removed from your user crontab:\n\n${target.raw}\n\nYour current crontab is backed up first, so this can be restored from the backup file.`,
            { lineIndex, newText }, base);
        }
        if (kind === 'cron-toggle') {
          const enabled = action.enabled === true;
          const newText = core.applyCronMutation(cron.text, { kind: 'toggle', lineIndex, enabled, expectedRaw: target.raw });
          return makePlan(kind, enabled ? 'Enable cron schedule' : 'Disable cron schedule',
            enabled
              ? `This schedule will be enabled in your user crontab:\n\n${target.schedule} ${target.command}\n\n${core.explainCron(target.schedule)}`
              : `This schedule will be disabled by commenting it out in your user crontab. It stays in the file and can be re-enabled:\n\n${target.raw}`,
            { lineIndex, newText }, base);
        }
        const entry = validateCronEntryInput(action.entry);
        const newText = core.applyCronMutation(cron.text, { kind: 'update', lineIndex, entry, expectedRaw: target.raw });
        return makePlan(kind, 'Save cron schedule',
          `In your user crontab, this line:\n\n${target.raw}\n\nwill be replaced with exactly:\n\n${core.cronEntryLines(entry).join('\n')}\n\n${core.explainCron(entry.schedule)}\nYour current crontab is backed up first.`,
          { lineIndex, entry, newText }, base);
      }
      if (kind === 'import') {
        const imported = core.parseImport(action.text);
        const existing = core.parseCrontab(cron.text).entries;
        const existingKeys = new Set(existing.map(e => `${e.schedule}\0${e.command}`));
        const toAdd = imported.cron.filter(e => !existingKeys.has(`${e.schedule}\0${e.command}`));
        const skipped = imported.cron.length - toAdd.length;
        let newText = cron.text;
        for (const entry of toAdd) newText = core.applyCronMutation(newText, { kind: 'create', entry });
        const timerFiles = await listTimerFiles();
        const existingUnits = new Set(timerFiles.map(t => t.unitBase));
        const timersToAdd = imported.timers.filter(t => !existingUnits.has(t.unitBase));
        const timersSkipped = imported.timers.length - timersToAdd.length;
        if (!toAdd.length && !timersToAdd.length) {
          throw err(`Nothing to import: every schedule in the backup already exists (${skipped} cron, ${timersSkipped} timers skipped as duplicates).`);
        }
        const previewLines = [
          `Import will add ${toAdd.length} cron schedule(s) and ${timersToAdd.length} systemd timer(s).`,
          `Duplicates skipped: ${skipped} cron, ${timersSkipped} timers. Existing schedules are never overwritten.`,
          '',
          ...toAdd.flatMap(e => core.cronEntryLines(e)),
          ...timersToAdd.flatMap(t => [`--- ${t.unitBase}.timer ---`, core.buildTimerUnit(t).trimEnd(), `--- ${t.unitBase}.service ---`, core.buildServiceUnit(t).trimEnd()]),
          '',
          'Your current crontab is backed up first.',
        ];
        return makePlan(kind, 'Import backup', previewLines.join('\n'),
          { newText, timersToAdd }, base);
      }
    }

    if (kind.startsWith('timer-')) {
      const sysd = await systemdStatus();
      const unitBase = core.validateUnitBase(action.unitBase || (action.entry && action.entry.unitBase));
      const timerPath = path.join(userUnitDir, `${unitBase}.timer`);
      const servicePath = path.join(userUnitDir, `${unitBase}.service`);
      const readOrEmpty = async p => { try { return await fsp.readFile(p, 'utf8'); } catch { return ''; } };
      const [oldTimer, oldService] = await Promise.all([readOrEmpty(timerPath), readOrEmpty(servicePath)]);
      const base = sha(oldTimer + '\0' + oldService);
      if (kind === 'timer-create' || kind === 'timer-update') {
        if (!sysd.available) throw err(sysd.message);
        const entry = validateTimerInput(action.entry);
        if (entry.unitBase !== unitBase) throw err('Timer name mismatch.');
        if (kind === 'timer-create' && (oldTimer || oldService)) {
          throw err(`A timer named "${unitBase}" already exists in your user unit folder. Edit it instead, or choose another name. Nothing was overwritten.`);
        }
        if (kind === 'timer-update' && !oldTimer) throw err('That timer file no longer exists. Refresh and try again.');
        const timerText = core.buildTimerUnit(entry);
        const serviceText = core.buildServiceUnit(entry);
        return makePlan(kind, kind === 'timer-create' ? 'Create systemd timer' : 'Save systemd timer',
          `These exact files will be written in your user unit folder:\n\n--- ${timerPath} ---\n${timerText}\n--- ${servicePath} ---\n${serviceText}\n${core.explainOnCalendar(entry.onCalendar)}\nThen systemd is asked to reload your user units${kind === 'timer-create' ? ' and the timer is enabled and started' : ''}. Existing files are backed up first.`,
          { entry, timerText, serviceText, enableAfter: kind === 'timer-create' }, base);
      }
      if (!oldTimer && kind !== 'timer-run') throw err('That timer file no longer exists. Refresh and try again.');
      if (kind === 'timer-delete') {
        if (!sysd.available) throw err(sysd.message);
        return makePlan(kind, 'Delete systemd timer',
          `The timer ${unitBase}.timer will be disabled and stopped, then these exact files will be removed:\n\n--- ${timerPath} ---\n${oldTimer}\n--- ${servicePath} ---\n${oldService || '(no paired service file)'}\nBackups are saved first.`,
          { unitBase }, base);
      }
      if (kind === 'timer-toggle') {
        if (!sysd.available) throw err(sysd.message);
        const enabled = action.enabled === true;
        return makePlan(kind, enabled ? 'Enable systemd timer' : 'Disable systemd timer',
          enabled
            ? `systemd will enable and start ${unitBase}.timer for your user session. The unit files themselves do not change.`
            : `systemd will disable and stop ${unitBase}.timer for your user session. The unit files stay in place and can be re-enabled.`,
          { unitBase, enabled }, base);
      }
      if (kind === 'timer-run') {
        if (!sysd.available) throw err(sysd.message);
        return makePlan(kind, 'Run now',
          `systemd will start ${unitBase}.service once, right now, in your user session. Output goes to your user journal and can be read in the Logs view.`,
          { unitBase }, base);
      }
    }
    throw err('Unknown action.');
  }

  async function atomicWrite(file, content) {
    await guardUnitDir();
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.cronforge-tmp-${crypto.randomBytes(4).toString('hex')}`;
    await fsp.writeFile(tmp, content, { encoding: 'utf8', mode: 0o644 });
    await fsp.rename(tmp, file);
  }
  async function daemonReload() {
    const r = await run('systemctl', ['--user', 'daemon-reload'], { timeoutMs: 15000 });
    if (r.code !== 0) throw err(`Files were written, but systemd could not reload your user units: ${(r.err || r.out || '').trim().slice(0, 200)}. The change takes effect at your next login, or run: systemctl --user daemon-reload`);
  }

  /* Execute a previously previewed plan. Token is single-use. */
  let executeBusy = false;
  async function execute(token) {
    // Main-process job claim, taken synchronously BEFORE the token is
    // consumed: two plans previewed against the same crontab fingerprint
    // must not both pass the fingerprint check and overwrite each other.
    // A refused second plan keeps its token and can be retried.
    if (executeBusy) throw err('Another schedule change is already being written. Wait for it to finish, then confirm this preview again.', 'BUSY');
    executeBusy = true;
    try { return await executeClaimed(token); }
    finally { executeBusy = false; }
  }
  async function executeClaimed(token) {
    const p = takePlan(token);
    const kind = p.kind;
    if (kind.startsWith('cron-') || kind === 'import') {
      const cron = await readCrontab();
      if (!cron.available) throw err(cron.message);
      if (sha(cron.text) !== p.baseFingerprint) {
        throw err('Your crontab changed after the preview was shown, so nothing was written. Refresh and review the change again.');
      }
      if (kind === 'cron-run') {
        const r = await run('/bin/sh', ['-c', p.payload.command], { timeoutMs: 60000 });
        return { ok: r.code === 0, message: r.code === 0 ? 'Command finished successfully.' : `Command exited with code ${r.code}.`,
          output: (() => { const full = [r.out, r.err].filter(Boolean).join('\n');
            return (full.length > 20000 ? full.slice(0, 20000) + '\n[output truncated at 20000 characters]' : full) || '(no output)'; })() };
      }
      const backup = await installCrontab(p.payload.newText, cron.text);
      let extra = '';
      if (kind === 'import' && p.payload.timersToAdd && p.payload.timersToAdd.length) {
        const sysd = await systemdStatus();
        if (!sysd.available) {
          extra = ` Cron schedules were imported, but ${p.payload.timersToAdd.length} timer(s) were not written because no systemd user session is available.`;
        } else {
          const importProblems = [];
          for (const t of p.payload.timersToAdd) {
            const timerText = core.buildTimerUnit(t);
            const serviceText = core.buildServiceUnit(t);
            await atomicWrite(path.join(userUnitDir, `${t.unitBase}.timer`), timerText);
            await atomicWrite(path.join(userUnitDir, `${t.unitBase}.service`), serviceText);
            /* Read back BOTH files of EVERY imported timer, not just the first. */
            const [backTimer, backService] = await Promise.all([
              fsp.readFile(path.join(userUnitDir, `${t.unitBase}.timer`), 'utf8').catch(() => null),
              fsp.readFile(path.join(userUnitDir, `${t.unitBase}.service`), 'utf8').catch(() => null),
            ]);
            if (backTimer !== timerText || backService !== serviceText) {
              importProblems.push(`${t.unitBase} (files could not be verified)`);
              continue;
            }
            const en = await run('systemctl', ['--user', 'enable', '--now', `${t.unitBase}.timer`], { timeoutMs: 15000 });
            if (en.code !== 0) importProblems.push(`${t.unitBase} (written but enabling failed)`);
          }
          if (importProblems.length) {
            extra += ` Warning: these imported timers need attention: ${importProblems.join(', ')}.`;
          }
          await daemonReload().catch(e => { extra = ` ${e.message}`; });
          extra += ` Imported ${p.payload.timersToAdd.length} timer(s).`;
        }
      }
      return { ok: true, message: `Done. Previous crontab backed up to ${backup}.${extra}` };
    }
    if (kind.startsWith('timer-')) {
      const unitBase = p.payload.unitBase || p.payload.entry.unitBase;
      const timerPath = path.join(userUnitDir, `${unitBase}.timer`);
      const servicePath = path.join(userUnitDir, `${unitBase}.service`);
      const readOrEmpty = async f => { try { return await fsp.readFile(f, 'utf8'); } catch { return ''; } };
      const [curTimer, curService] = await Promise.all([readOrEmpty(timerPath), readOrEmpty(servicePath)]);
      if (sha(curTimer + '\0' + curService) !== p.baseFingerprint) {
        throw err('That timer changed after the preview was shown, so nothing was written. Refresh and review the change again.');
      }
      if (kind === 'timer-create' || kind === 'timer-update') {
        if (curTimer) await writeBackup(`${unitBase}.timer-before`, curTimer);
        if (curService) await writeBackup(`${unitBase}.service-before`, curService);
        await atomicWrite(timerPath, p.payload.timerText);
        await atomicWrite(servicePath, p.payload.serviceText);
        const [backTimer, backService] = await Promise.all([
          fsp.readFile(timerPath, 'utf8').catch(() => null),
          fsp.readFile(servicePath, 'utf8').catch(() => null),
        ]);
        if (backTimer !== p.payload.timerText || backService !== p.payload.serviceText) {
          throw err('The timer files could not be verified after writing them. ' +
            'Backups of the previous files were saved first; review the timer before relying on it.');
        }
        await daemonReload();
        if (p.payload.enableAfter) {
          const r = await run('systemctl', ['--user', 'enable', '--now', `${unitBase}.timer`], { timeoutMs: 15000 });
          if (r.code !== 0) throw err(`Timer files were written and reloaded, but enabling failed: ${(r.err || '').trim().slice(0, 200)}`);
          return { ok: true, message: `Timer ${unitBase} created, enabled and started.` };
        }
        return { ok: true, message: `Timer ${unitBase} saved and systemd reloaded.` };
      }
      if (kind === 'timer-delete') {
        await writeBackup(`${unitBase}.timer-before-delete`, curTimer);
        if (curService) await writeBackup(`${unitBase}.service-before-delete`, curService);
        await guardUnitDir();
        await run('systemctl', ['--user', 'disable', '--now', `${unitBase}.timer`], { timeoutMs: 15000 });
        await fsp.unlink(timerPath).catch(() => {});
        await fsp.unlink(servicePath).catch(() => {});
        const [goneTimer, goneService] = await Promise.all([
          fsp.lstat(timerPath).catch(() => null),
          fsp.lstat(servicePath).catch(() => null),
        ]);
        if (goneTimer || goneService) {
          throw err(`The timer files for ${unitBase} could not be removed completely. Backups were saved in ${backupDir}.`);
        }
        await daemonReload().catch(() => {});
        return { ok: true, message: `Timer ${unitBase} disabled and deleted. Backups were saved in ${backupDir}.` };
      }
      if (kind === 'timer-toggle') {
        const args = p.payload.enabled
          ? ['--user', 'enable', '--now', `${unitBase}.timer`]
          : ['--user', 'disable', '--now', `${unitBase}.timer`];
        const r = await run('systemctl', args, { timeoutMs: 15000 });
        if (r.code !== 0) throw err(`systemd refused the change: ${(r.err || r.out || '').trim().slice(0, 250)}`);
        return { ok: true, message: p.payload.enabled ? `Timer ${unitBase} enabled and started.` : `Timer ${unitBase} disabled and stopped.` };
      }
      if (kind === 'timer-run') {
        const r = await run('systemctl', ['--user', 'start', `${unitBase}.service`], { timeoutMs: 60000 });
        if (r.code !== 0) throw err(`systemd could not start ${unitBase}.service: ${(r.err || r.out || '').trim().slice(0, 250)}`);
        return { ok: true, message: `${unitBase}.service was started. See the Logs view for its output.` };
      }
    }
    throw err('Unknown plan.');
  }

  async function logs(unitBase) {
    const base = core.validateUnitBase(unitBase);
    const sysd = await systemdStatus();
    if (!sysd.available) return { available: false, text: sysd.message };
    const r = await run('journalctl', ['--user', '-u', `${base}.service`, '-n', '120', '--no-pager', '--output=short-iso'], { timeoutMs: 15000 });
    if (r.code === -1 && /ENOENT/i.test(r.err || '')) {
      return { available: false, text: 'journalctl was not found on this computer, so timer logs cannot be shown here.' };
    }
    const text = (r.out || '').trim();
    return { available: true, text: text || `No journal entries yet for ${base}.service. It may not have run since the journal started.` };
  }

  async function exportData() {
    const snap = await snapshot();
    return JSON.stringify(core.buildExport({ cronEntries: snap.cronEntries, timers: snap.timers }), null, 2);
  }

  return { snapshot, plan, execute, logs, exportData, userUnitDir, backupDir,
    _planCount: () => plans.size };
}

module.exports = { createService, PLAN_TTL_MS };
