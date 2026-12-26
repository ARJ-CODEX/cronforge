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

function createService({ home, dataDir, run, now = () => Date.now(),
  uid = (typeof process.getuid === 'function' ? process.getuid() : null) }) {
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
    // A folder another user owns, or anyone can write to, lets another
    // account plant or swap the files CronForge is about to trust.
    const st = await fsp.stat(realDir);
    if ((uid != null && st.uid !== uid) || (st.mode & 0o002)) {
      throw err(`${label} (${realDir}) is not owned by your user or is ` +
        `world-writable, so CronForge refuses to write there. Fix its ` +
        `ownership/permissions and try again. Nothing was changed.`);
    }
    return realDir;
  }
  const guardUnitDir = () => assertExactDir(userUnitDir, home,
    path.join('.config', 'systemd', 'user'), 'Your systemd user unit folder');
  async function ensureDirs() {
    await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
    // The install temp file lives in dataDir: a world-writable or
    // other-owned data folder would let another account swap it
    // between CronForge's check and crontab reading it.
    const dataStat = await fsp.stat(dataDir);
    if ((uid != null && dataStat.uid !== uid) || (dataStat.mode & 0o002)) {
      throw err(`The CronForge data folder (${dataDir}) is not owned by your user or is world-writable, so CronForge refuses to write there. Fix its ownership/permissions and try again. Nothing was changed.`);
    }
    await assertExactDir(backupDir, dataDir, 'backups', 'The CronForge backup folder');
    // Backups hold copies of the whole crontab (commands can contain
    // secrets): keep the app-owned backup folder private even if an
    // older version or a loose umask created it world-readable.
    try {
      const st = await fsp.stat(backupDir);
      if ((uid == null || st.uid === uid) && (st.mode & 0o077)) {
        await fsp.chmod(backupDir, 0o700);
      }
    } catch { /* assertExactDir already verified the folder */ }
  }
  /* Atomic file replace: write a unique temp file in the same folder,
     fsync, rename over the target, clean the temp up on any failure.
     A storage-full/crash mid-write can never leave a partial file where
     a complete backup/unit/export is expected. */
  async function atomicWriteFile(file, content, mode = 0o644) {
    const tmp = `${file}.cronforge-tmp-${crypto.randomBytes(6).toString('hex')}`;
    try {
      const handle = await fsp.open(tmp, 'wx', mode);
      try {
        await handle.writeFile(content, 'utf8');
        await handle.sync();
      } finally { await handle.close(); }
      await fsp.rename(tmp, file);
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    }
  }
  async function writeBackup(label, content) {
    await ensureDirs();
    const file = path.join(backupDir, `${label}-${stamp()}-${crypto.randomBytes(6).toString('hex')}.txt`);
    await atomicWriteFile(file, content, 0o600);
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
    if (r.truncated) {
      // A crontab larger than the output cap must fail closed: treating
      // the truncated text as the whole crontab would delete every line
      // past the cap on the next install.
      return { available: false, text: '', message: 'Your crontab is larger than CronForge can read safely (over about 2 MB), so it will not be shown or changed here. Edit it with crontab -e in a terminal. Nothing was changed.' };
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

  const MAX_TIMER_FILES = 1000;
  const MAX_UNIT_BYTES = 256 * 1024;
  async function readUnitFile(file) {
    // lstat, not stat: a symlinked unit file points outside the guarded
    // folder, and saving would silently replace the link with a regular
    // file. Another owner's or world-writable unit files are likewise
    // refused: systemd may ignore them, and another account could
    // change what CronForge previewed.
    const stat = await fsp.lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_UNIT_BYTES ||
        (uid != null && stat.uid !== uid) || (stat.mode & 0o002)) {
      throw err(`Unit file ${path.basename(file)} is a symbolic link, is not owned by your user, is world-writable, is not a regular file, or is larger than 256 KB, so CronForge will not read or overwrite it.`);
    }
    return fsp.readFile(file, 'utf8');
  }
  async function listTimerFiles() {
    let names = [];
    try { names = await fsp.readdir(userUnitDir); }
    catch (e) {
      if (e && e.code === 'ENOENT') return [];
      // A permission/IO error is not "no timers": showing an empty list
      // would invite creating/importing over timers that exist.
      throw err(`Your systemd user unit folder could not be read (${String(e.message || e).slice(0, 200)}), so timers cannot be shown or changed safely. Nothing was changed.`);
    }
    const timers = [];
    const timerNames = names.filter(n => n.endsWith('.timer')).sort();
    for (const name of timerNames.slice(0, MAX_TIMER_FILES)) {
      const unitBase = name.slice(0, -'.timer'.length);
      const timerPath = path.join(userUnitDir, name);
      const servicePath = path.join(userUnitDir, `${unitBase}.service`);
      let timerText = '', serviceText = '';
      try { timerText = await readUnitFile(timerPath); } catch (e) {
        if (e && e.code === 'ENOENT') continue;
        // Shown, never silently skipped: a skipped timer could otherwise
        // be overwritten by an import that thinks the name is free.
        timers.push({
          id: `timer:${unitBase}`, type: 'timer', unitBase, name: unitBase,
          description: '', onCalendar: '', execStart: '', workingDirectory: '',
          persistent: false, enabled: null, enabledState: 'unreadable',
          explanation: 'This timer file is a symbolic link, is not owned by your user, is world-writable, is not a regular file, or is larger than 256 KB, so CronForge will not read, edit or overwrite it.',
          nextRun: null, timerText: '', serviceText: '', hasService: false,
          unreadable: true, fingerprint: sha(`unreadable\0${unitBase}`),
        });
        continue;
      }
      try { serviceText = await readUnitFile(servicePath); }
      catch (e) {
        if (!(e && e.code === 'ENOENT')) {
          // An unreadable paired service is not a missing one: editing
          // would overwrite a file CronForge never read.
          timers.push({
            id: `timer:${unitBase}`, type: 'timer', unitBase, name: unitBase,
            description: '', onCalendar: '', execStart: '', workingDirectory: '',
            persistent: false, enabled: null, enabledState: 'unreadable',
            explanation: 'The paired service file is a symbolic link, is not owned by your user, is world-writable, is not a regular file, or is larger than 256 KB, so CronForge will not read, edit or overwrite this timer.',
            nextRun: null, timerText, serviceText: '', hasService: true,
            unreadable: true, fingerprint: sha(`unreadable-service\0${unitBase}`),
          });
          continue;
        }
      }
      const t = core.parseUnitFile(timerText);
      const s = core.parseUnitFile(serviceText);
      const onCalendarRaw = (t.Timer && t.Timer.OnCalendar) || '';
      const onCalendar = Array.isArray(onCalendarRaw) ? onCalendarRaw[0] : onCalendarRaw;
      const execStartRaw = (s.Service && s.Service.ExecStart) || '';
      const descriptionRaw = (t.Unit && t.Unit.Description) || (s.Unit && s.Unit.Description) || '';
      const description = Array.isArray(descriptionRaw) ? descriptionRaw[0] : descriptionRaw;
      let explanation = '', nextRun = null;
      try { explanation = core.explainOnCalendar(onCalendar); const n = core.nextOnCalendarRun(onCalendar); nextRun = n ? n.toISOString() : null; } catch { /* shown as-is */ }
      timers.push({
        id: `timer:${unitBase}`, type: 'timer', unitBase, name: description || unitBase,
        description, onCalendar,
        execStart: Array.isArray(execStartRaw) ? execStartRaw[0] : execStartRaw,
        workingDirectory: (() => { const w = (s.Service && s.Service.WorkingDirectory) || '';
          return Array.isArray(w) ? w[0] : w; })(),
        // systemd default for Persistent= is false; an absent key must
        // not read as true or merely saving the timer would flip it on.
        persistent: Boolean(t.Timer) &&
          ['true', 'yes', 'on', '1'].includes(String(t.Timer.Persistent).trim().toLowerCase()),
        randomizedDelaySec: core.parseRandomizedDelaySec(
          t.Timer && !Array.isArray(t.Timer.RandomizedDelaySec)
            ? t.Timer.RandomizedDelaySec : '') || 0,
        extraDirectives: core.timerUnitExtras(timerText, serviceText, unitBase),
        enabled: null, // filled from systemctl when available
        explanation, nextRun, timerText, serviceText, hasService: Boolean(serviceText),
        fingerprint: sha(timerText + '\0' + serviceText),
      });
    }
    // Over-cap timers are disclosed, never silently omitted from counts.
    if (timerNames.length > MAX_TIMER_FILES) {
      timers.truncatedCount = timerNames.length - MAX_TIMER_FILES;
    }
    return timers;
  }

  async function snapshot() {
    const [cron, sysd, timerFiles] = await Promise.all([readCrontab(), systemdStatus(), listTimerFiles()]);
    const parsedCron = cron.available ? core.parseCrontab(cron.text)
      : { entries: [], otherLines: [] };
    // A crontab can hold tens of thousands of entries inside the read
    // cap; rendering all of them would hang the window. Show the first
    // 5,000 and disclose the rest (mutations still preserve every line,
    // because plans re-read the full crontab).
    const MAX_CRON_ENTRIES = 5000;
    const cronEntries = parsedCron.entries.slice(0, MAX_CRON_ENTRIES);
    const cronTruncatedCount = parsedCron.entries.length - cronEntries.length;
    let timers = timerFiles;
    let externalTimers = [];
    if (sysd.available) {
      const listed = await run('systemctl', ['--user', 'list-timers', '--all', '--no-legend', '--plain'], { timeoutMs: 10000 });
      const rows = core.parseListTimers(listed.out || '');
      const known = new Set(timers.map(t => `${t.unitBase}.timer`));
      externalTimers = rows.filter(r => !known.has(r.timer)).map(r => ({
        id: `timer-ext:${r.timer}`, type: 'timer', unitBase: r.timer.replace(/\.timer$/, ''),
        name: r.timer, description: 'Managed outside your user unit folder', onCalendar: '',
        // list-timers --all also lists inactive timers, so enabled state
        // is honestly unknown here, never claimed as ENABLED.
        execStart: '', enabled: null, enabledState: 'unknown (external)', external: true, explanation: 'Read-only here: this timer does not live in your user unit folder, so CronForge will not edit or delete it.',
        nextRun: null, raw: r.raw,
      }));
      // Enabled state per user timer, bounded concurrency so a folder
      // full of timers cannot spawn hundreds of systemctl processes.
      // Only enabled/enabled-runtime count as enabled and only disabled
      // as disabled; static/masked/indirect/etc. are honestly unknown
      // (a static timer has no [Install] and cannot be toggled).
      for (let i = 0; i < timers.length; i += 16) {
        await Promise.all(timers.slice(i, i + 16).map(async t => {
          if (t.unreadable) return;
          const r = await run('systemctl', ['--user', 'is-enabled', `${t.unitBase}.timer`], { timeoutMs: 8000 });
          const v = (r.out || '').trim();
          t.enabled = (v === 'enabled' || v === 'enabled-runtime') ? true
            : v === 'disabled' ? false : null;
          t.enabledState = v || 'unknown';
        }));
      }
    } else {
      for (const t of timers) {
        if (!t.unreadable) { t.enabled = null; t.enabledState = 'unknown (no user session)'; }
      }
    }
    return {
      cronAvailable: cron.available, cronMessage: cron.message,
      systemdAvailable: sysd.available, systemdMessage: sysd.message,
      cronEntries, timers, externalTimers,
      cronOtherLines: parsedCron.otherLines,
      cronOtherCount: parsedCron.otherLines.length,
      cronTruncatedCount,
      timersTruncatedCount: timerFiles.truncatedCount || 0,
      userUnitDir, backupDir,
      counts: {
        cron: parsedCron.entries.length, timers: timers.length,
        enabled: parsedCron.entries.filter(e => e.enabled === true).length + timers.filter(t => t.enabled === true).length,
        disabled: parsedCron.entries.filter(e => e.enabled === false).length + timers.filter(t => t.enabled === false).length,
        unknown: timers.filter(t => t.enabled == null).length,
      },
    };
  }

  /* ---------- plan machinery ---------- */
  function makePlan(kind, title, preview, payload, baseFingerprint) {
    // Expire stale plans opportunistically; no timers, so nothing to leak.
    const t = now();
    for (const [k, v] of plans) if (v.expiresAt < t) plans.delete(k);
    // Bounded pending plans: each holds a full preview payload, so an
    // unbounded map is a memory leak a renderer loop could drive.
    while (plans.size >= 20) plans.delete(plans.keys().next().value);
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
    try {
      const handle = await fsp.open(tmp, 'wx', 0o600);
      try { await handle.writeFile(newText, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      // Verify the exact file about to be handed to crontab: a swapped
      // or loosened temp file must never be installed as the crontab.
      const st = await fsp.lstat(tmp);
      if (!st.isFile() || st.isSymbolicLink() ||
          (uid != null && st.uid !== uid) || (st.mode & 0o077) ||
          st.size !== Buffer.byteLength(newText, 'utf8')) {
        throw err('The temporary crontab file failed its ownership/permission check, so nothing was installed.');
      }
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
    return { name, schedule: core.normalizeCronSchedule(input.schedule),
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
      randomizedDelaySec: core.validateRandomizedDelaySec(input.randomizedDelaySec),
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
            `This exact command from your crontab will run once, right now, as your user:\n\n${target.command}\n\nIt runs through /bin/sh in your home folder with cron's minimal environment (PATH=/usr/bin:/bin) and a 60 second limit, and output is shown afterwards. Note: environment assignments in your crontab (such as a custom PATH= line) are not reproduced here, so a command relying on those can behave differently here than at its scheduled time.`,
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
        // Dedupe against the crontab AND within the backup itself, or a
        // backup listing one job twice would install it twice.
        const toAdd = imported.cron.filter(e => {
          const key = `${e.schedule}\0${e.command}`;
          if (existingKeys.has(key)) return false;
          existingKeys.add(key);
          return true;
        });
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
        const sysd = timersToAdd.length ? await systemdStatus() : { available: true };
        const previewLines = [
          `Import will add ${toAdd.length} cron schedule(s) and ${timersToAdd.length} systemd timer(s).`,
          `Duplicates skipped: ${skipped} cron, ${timersSkipped} timers. Existing schedules are never overwritten.`,
          ...(imported.skipped && imported.skipped.length
            ? [`Note: this backup itself excluded ${imported.skipped.length} schedule(s) that could not be made importable when it was exported (${imported.skipped.map(s => s.label).join(', ')}). They are not in this import.`]
            : []),
          ...(!sysd.available
            ? ['Warning: no systemd user session is available right now, so the timer(s) below will NOT be written; only the cron schedules will be imported.']
            : []),
          '',
          ...toAdd.flatMap(e => core.cronEntryLines(e)),
          ...timersToAdd.flatMap(t => [`--- ${t.unitBase}.timer (${t.enabled === false ? 'restored disabled, not enabled' : 'enabled and started after import'}) ---`, core.buildTimerUnit(t).trimEnd(), `--- ${t.unitBase}.service ---`, core.buildServiceUnit(t).trimEnd()]),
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
      const readOrEmpty = async p => {
        try { return await readUnitFile(p); }
        catch (e) { if (e && e.code === 'ENOENT') return ''; throw e; }
      };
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
        if (kind === 'timer-update') {
          const extras = core.timerUnitExtras(oldTimer, oldService, unitBase);
          if (extras.length) {
            throw err(`This timer's unit files contain directives CronForge cannot represent (${extras.join(', ')}). Saving here would silently drop them, so editing is refused; edit the files in a terminal instead. Nothing was changed.`);
          }
        }
        const timerText = core.buildTimerUnit(entry);
        const serviceText = core.buildServiceUnit(entry);
        return makePlan(kind, kind === 'timer-create' ? 'Create systemd timer' : 'Save systemd timer',
          `These exact files will be written in your user unit folder:\n\n--- ${timerPath} ---\n${timerText}\n--- ${servicePath} ---\n${serviceText}\n${core.explainOnCalendar(entry.onCalendar)}\nThen systemd is asked to reload your user units${kind === 'timer-create' ? ' and the timer is enabled and started' : '; if the timer is currently active it is restarted so the new schedule takes effect immediately'}. Existing files are backed up first.`,
          { entry, timerText, serviceText, enableAfter: kind === 'timer-create' }, base);
      }
      // Run-now included: only timers in the user unit folder may be
      // started, never an arbitrary unit name from the renderer.
      if (!oldTimer) throw err('That timer file no longer exists. Refresh and try again.');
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
    // Preserve an existing file's permissions (a 0600 unit file must not
    // silently become world-readable on save).
    let mode = 0o644;
    try { mode = (await fsp.stat(file)).mode & 0o777; } catch { /* new file */ }
    await atomicWriteFile(file, content, mode);
  }
  /* Write a .timer/.service pair as one unit of work: if the second
     write or the read-back fails, restore the previous pair (or remove
     a newly created half) instead of leaving a mismatched orphan timer
     that systemd would load at next login. */
  async function writeTimerPair(unitBase, timerText, serviceText, oldTimer, oldService) {
    const timerPath = path.join(userUnitDir, `${unitBase}.timer`);
    const servicePath = path.join(userUnitDir, `${unitBase}.service`);
    try {
      await atomicWrite(timerPath, timerText);
      await atomicWrite(servicePath, serviceText);
      const [backTimer, backService] = await Promise.all([
        fsp.readFile(timerPath, 'utf8').catch(() => null),
        fsp.readFile(servicePath, 'utf8').catch(() => null),
      ]);
      if (backTimer !== timerText || backService !== serviceText) {
        throw err('The timer files could not be verified after writing them.');
      }
    } catch (e) {
      // Roll back best-effort; the original error is what is reported.
      try {
        if (oldTimer) await atomicWrite(timerPath, oldTimer);
        else await fsp.unlink(timerPath).catch(() => {});
        if (oldService) await atomicWrite(servicePath, oldService);
        else await fsp.unlink(servicePath).catch(() => {});
      } catch { /* backups were saved before the write */ }
      throw e;
    }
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
        // A user cron command may legitimately background a process, as
        // cron itself would leave it; helper commands do not get this.
        const r = await run('/bin/sh', ['-c', p.payload.command],
          { timeoutMs: 60000, killGroupOnSettle: false, cwd: home });
        return { ok: r.code === 0, message: r.timedOut
            ? 'Command was stopped after the 60 second limit.'
            : r.code === 0 ? 'Command finished successfully.' : `Command exited with code ${r.code}.`,
          output: (() => { const full = [r.out, r.err].filter(Boolean).join('\n');
            return (full.length > 20000 || r.truncated
              ? full.slice(0, 20000) + '\n[output truncated]' : full) || '(no output)'; })() };
      }
      const backup = await installCrontab(p.payload.newText, cron.text);
      let extra = '';
      if (kind === 'import' && p.payload.timersToAdd && p.payload.timersToAdd.length) {
        const sysd = await systemdStatus();
        if (!sysd.available) {
          extra = ` Cron schedules were imported, but ${p.payload.timersToAdd.length} timer(s) were not written because no systemd user session is available.`;
        } else {
          const importProblems = [];
          const written = [];
          for (const t of p.payload.timersToAdd) {
            // A timer created after the preview must never be
            // overwritten by the import (the crontab fingerprint does
            // not cover unit files).
            const exists = await Promise.all([
              fsp.lstat(path.join(userUnitDir, `${t.unitBase}.timer`)).catch(() => null),
              fsp.lstat(path.join(userUnitDir, `${t.unitBase}.service`)).catch(() => null),
            ]);
            if (exists[0] || exists[1]) {
              importProblems.push(`${t.unitBase} (not written: it appeared after the preview)`);
              continue;
            }
            // One timer failing (storage full, a directory in the way)
            // must not abort the import after the crontab and earlier
            // timers already changed, leaving a bare error that reads
            // as "nothing happened". Roll that pair back, keep going,
            // and disclose the partial result.
            try {
              await writeTimerPair(t.unitBase, core.buildTimerUnit(t),
                core.buildServiceUnit(t), '', '');
              written.push(t);
            } catch (e) {
              importProblems.push(`${t.unitBase} (not written: ${String(e.message || e).slice(0, 120)})`);
            }
          }
          // Reload before enabling, as timer-create does, so systemd
          // knows the new units when enable --now runs.
          await daemonReload().catch(e => { extra += ` ${e.message}`; });
          for (const t of written) {
            // A timer that was disabled in the backup stays disabled.
            if (t.enabled === false) continue;
            const en = await run('systemctl', ['--user', 'enable', '--now', `${t.unitBase}.timer`], { timeoutMs: 15000 });
            if (en.code !== 0) importProblems.push(`${t.unitBase} (written but enabling failed)`);
          }
          if (importProblems.length) {
            extra += ` Warning: these imported timers need attention: ${importProblems.join(', ')}.`;
          }
          extra += ` Imported ${written.length} of ${p.payload.timersToAdd.length} timer(s).`;
        }
      }
      return { ok: true, message: `Done. Previous crontab backed up to ${backup}.${extra}` };
    }
    if (kind.startsWith('timer-')) {
      const unitBase = p.payload.unitBase || p.payload.entry.unitBase;
      const timerPath = path.join(userUnitDir, `${unitBase}.timer`);
      const servicePath = path.join(userUnitDir, `${unitBase}.service`);
      const readOrEmpty = async f => {
        try { return await readUnitFile(f); }
        catch (e) { if (e && e.code === 'ENOENT') return ''; throw e; }
      };
      const [curTimer, curService] = await Promise.all([readOrEmpty(timerPath), readOrEmpty(servicePath)]);
      if (sha(curTimer + '\0' + curService) !== p.baseFingerprint) {
        throw err('That timer changed after the preview was shown, so nothing was written. Refresh and review the change again.');
      }
      if (kind === 'timer-create' || kind === 'timer-update') {
        if (curTimer) await writeBackup(`${unitBase}.timer-before`, curTimer);
        if (curService) await writeBackup(`${unitBase}.service-before`, curService);
        let wasActive = false, activeUnknown = false;
        if (kind === 'timer-update') {
          const act = await run('systemctl', ['--user', 'is-active', `${unitBase}.timer`], { timeoutMs: 8000 });
          wasActive = act.code === 0;
          // An indeterminate answer is not "inactive": without a
          // restart a running timer keeps its old next elapse.
          activeUnknown = !wasActive &&
            !['inactive', 'failed', 'deactivating'].includes((act.out || '').trim());
        }
        await writeTimerPair(unitBase, p.payload.timerText, p.payload.serviceText,
          curTimer, curService);
        await daemonReload();
        if (p.payload.enableAfter) {
          const r = await run('systemctl', ['--user', 'enable', '--now', `${unitBase}.timer`], { timeoutMs: 15000 });
          if (r.code !== 0) throw err(`Timer files were written and reloaded, but enabling failed: ${(r.err || '').trim().slice(0, 200)}`);
          return { ok: true, message: `Timer ${unitBase} created, enabled and started.` };
        }
        if (wasActive) {
          // daemon-reload alone does not recalculate a running timer's
          // next elapse; restart it so the saved schedule takes effect.
          const r = await run('systemctl', ['--user', 'restart', `${unitBase}.timer`], { timeoutMs: 15000 });
          if (r.code !== 0) throw err(`Timer files were written and reloaded, but restarting the active timer failed: ${(r.err || '').trim().slice(0, 200)}. The new schedule takes effect at your next login.`);
          return { ok: true, message: `Timer ${unitBase} saved, systemd reloaded and the active timer restarted.` };
        }
        if (activeUnknown) {
          return { ok: true, message: `Timer ${unitBase} saved and systemd reloaded, but CronForge could not confirm whether it was running, so it was not restarted. If it was running, the new schedule may only take effect at your next login or after: systemctl --user restart ${unitBase}.timer` };
        }
        return { ok: true, message: `Timer ${unitBase} saved and systemd reloaded.` };
      }
      if (kind === 'timer-delete') {
        await writeBackup(`${unitBase}.timer-before-delete`, curTimer);
        if (curService) await writeBackup(`${unitBase}.service-before-delete`, curService);
        await guardUnitDir();
        const dis = await run('systemctl', ['--user', 'disable', '--now', `${unitBase}.timer`], { timeoutMs: 15000 });
        await fsp.unlink(timerPath).catch(() => {});
        await fsp.unlink(servicePath).catch(() => {});
        const [goneTimer, goneService] = await Promise.all([
          fsp.lstat(timerPath).catch(() => null),
          fsp.lstat(servicePath).catch(() => null),
        ]);
        if (goneTimer || goneService) {
          throw err(`The timer files for ${unitBase} could not be removed completely. Backups were saved in ${backupDir}.`);
        }
        let warning = '';
        if (dis.code !== 0) {
          warning += ` Warning: systemd disable/stop failed (${(dis.err || dis.out || '').trim().slice(0, 160)}), so an enable link may remain; check with: systemctl --user status ${unitBase}.timer`;
        }
        await daemonReload().catch(e => { warning += ` ${e.message}`; });
        return { ok: true, message: `Timer ${unitBase} ${dis.code === 0 ? 'disabled and ' : ''}deleted. Backups were saved in ${backupDir}.${warning}` };
      }
      if (kind === 'timer-toggle') {
        const args = p.payload.enabled
          ? ['--user', 'enable', '--now', `${unitBase}.timer`]
          : ['--user', 'disable', '--now', `${unitBase}.timer`];
        const r = await run('systemctl', args, { timeoutMs: 15000 });
        if (r.code !== 0) {
          // enable --now can half-succeed (enabled but not started, or
          // stopped but still enabled): report the observed state.
          const check = await run('systemctl', ['--user', 'is-enabled', `${unitBase}.timer`], { timeoutMs: 8000 });
          const observed = (check.out || '').trim();
          throw err(`systemd refused the change: ${(r.err || r.out || '').trim().slice(0, 250)}${observed ? ` The timer's enabled state is now "${observed}"; refresh to see its current status.` : ''}`);
        }
        // Verify the claimed state instead of trusting the exit code.
        const check = await run('systemctl', ['--user', 'is-enabled', `${unitBase}.timer`], { timeoutMs: 8000 });
        const observed = (check.out || '').trim();
        const matches = p.payload.enabled
          ? ['enabled', 'enabled-runtime'].includes(observed)
          : observed === 'disabled';
        if (observed && !matches) {
          throw err(`systemd reported success, but ${unitBase}.timer is now "${observed}", not ${p.payload.enabled ? 'enabled' : 'disabled'}. Refresh to see its current status.`);
        }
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
    if (r.code !== 0 && !text) {
      // A journalctl failure is not "no entries yet".
      return { available: false, text: `Logs for ${base}.service could not be read: ${(r.err || 'unknown error').trim().slice(0, 250)}` };
    }
    return { available: true, text: (text || `No journal entries yet for ${base}.service. It may not have run since the journal started.`) +
      (r.truncated ? '\n[log output truncated]' : '') };
  }

  async function exportData() {
    const snap = await snapshot();
    const data = core.buildExport({ cronEntries: snap.cronEntries,
      timers: snap.timers, cronOtherLines: snap.cronOtherLines });
    if (snap.cronTruncatedCount) {
      data.skipped.push({ kind: 'cron',
        label: `${snap.cronTruncatedCount} more cron schedules`,
        reason: 'beyond the 5,000 schedules CronForge lists, so they were left out of this backup' });
    }
    return JSON.stringify(data, null, 2);
  }

  return { snapshot, plan, execute, logs, exportData, userUnitDir, backupDir,
    _planCount: () => plans.size };
}

module.exports = { createService, PLAN_TTL_MS };
