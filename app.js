'use strict';
/* CronForge renderer. No Node access; everything goes through the narrow
   window.cronForge bridge and is re-validated in the main process. */
const $ = sel => document.querySelector(sel);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const fmtDate = iso => {
  if (!iso) return 'No next run';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No next run';
  // Seconds only when the schedule has them, so 02:30:45 never reads 02:30.
  return new Intl.DateTimeFormat('en-US', { weekday:'short', month:'short', day:'numeric',
    year:'numeric', hour:'2-digit', minute:'2-digit',
    ...(d.getSeconds() ? { second:'2-digit' } : {}), hour12:false }).format(d);
};
const num = n => new Intl.NumberFormat('en-US').format(n);

const TEMPLATES = [
  { id:'daily-backup', title:'Daily backup', name:'Daily backup', schedule:'30 2 * * *',
    onCalendar:'*-*-* 02:30:00', unitBase:'daily-backup',
    command:'/usr/bin/rsync -a --delete ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a --delete /home/USER/Documents/ /home/USER/Backups/Documents/',
    lock:false, notify:false, persistent:true,
    note:'Copies your Documents folder to a Backups folder every night at 02:30. Edit the paths to match your folders before saving.' },
  { id:'weekly-cleanup', title:'Weekly cleanup', name:'Weekly cleanup', schedule:'0 9 * * 0',
    onCalendar:'Sun *-*-* 09:00:00', unitBase:'weekly-cleanup',
    command:'/usr/bin/find ~/.cache -type f -mtime +30 -delete',
    execStart:'/usr/bin/find /home/USER/.cache -type f -mtime +30 -delete',
    lock:false, notify:false, persistent:true,
    note:'Deletes cache files older than 30 days every Sunday at 09:00. Review the folder carefully before saving.' },
  { id:'hourly-check', title:'Hourly check', name:'Hourly disk check', schedule:'0 * * * *',
    onCalendar:'hourly', unitBase:'hourly-disk-check',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    lock:false, notify:false, persistent:true,
    note:'Records free disk space once an hour. The cron version appends to a log file in your home folder.' },
  { id:'locked-backup', title:'Locked backup (no overlap)', name:'Locked backup',
    schedule:'*/30 * * * *', onCalendar:'*:00/30:00', unitBase:'locked-backup',
    command:'/usr/bin/rsync -a ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a /home/USER/Documents/ /home/USER/Backups/Documents/',
    lock:true, notify:false, persistent:true,
    note:'Backs up every 30 minutes with an overlap lock: if one backup is still running, the next start exits at once instead of running a second copy. Edit the paths before saving. A systemd timer already prevents overlapping itself.' },
  { id:'failure-alert', title:'Failure alert check', name:'Failure alert check',
    schedule:'15 * * * *', onCalendar:'*-*-* *:15:00', unitBase:'failure-alert-check',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /', lock:false, notify:true, persistent:true,
    note:'Runs hourly, keeps a log, and shows a desktop notification if the job fails, even while CronForge is closed. Needs /usr/bin/notify-send (libnotify-bin package).' },
  { id:'catch-up-task', title:'Catch-up daily task', name:'Catch-up daily task',
    schedule:'0 9 * * *', onCalendar:'*-*-* 09:00:00', unitBase:'catch-up-daily-task',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /', lock:false, notify:true, persistent:true,
    note:'A daily timer that catches up at next login if the computer was off at 09:00 (Persistent), and notifies you if it fails. Best saved as a systemd timer: cron cannot catch up missed runs.' },
  { id:'custom', title:'Custom schedule', name:'', schedule:'0 9 * * 1-5',
    onCalendar:'Mon..Fri *-*-* 09:00:00', unitBase:'',
    command:'', execStart:'', lock:false, notify:false, persistent:true,
    note:'Start from a weekday 09:00 schedule and make it your own.' },
];

const VIEWS = [
  ['schedules', 'Schedules', 'Your cron jobs and systemd timers'],
  ['health', 'Health', 'Next 30 days, collisions and schedule health'],
  ['environment', 'Environment', 'Crontab environment assignments'],
  ['templates', 'Templates', 'Proven starting points, reviewed before saving'],
  ['logs', 'Logs', 'Recent output from your timers'],
  ['backup', 'Backup', 'Export and import your schedules'],
  ['guide', 'Guide', 'Complete user guide'],
  ['pro', 'Pro', 'Pro and sponsor path'],
  ['about', 'About', 'Version, owner and safety summary'],
];

let state = { view: 'schedules', snapshot: null, query: '', typeFilter: 'all', statusFilter: 'all', loading: true,
  // Unsaved view input survives re-renders/refresh/navigation instead of
  // being wiped by the next render() (dirty-render data loss).
  exportText: '', importText: '', licenseKey: '', logTimer: '', logOutput: '',
  envName: '', envValue: '', envEditingLine: null, envDirty: false };

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 4200);
}
function unwrap(result) {
  if (!result || result.ok !== true) {
    const error = new Error((result && result.error) || 'Something went wrong.');
    error.code = result && result.code;
    throw error;
  }
  return result.data;
}

let refreshSeq = 0;
async function refresh() {
  const seq = ++refreshSeq;
  state.loading = true; render();
  try {
    const snapshot = unwrap(await window.cronForge.snapshot());
    if (seq !== refreshSeq) return; // a newer refresh owns the state
    state.snapshot = snapshot;
  } catch (e) {
    if (seq !== refreshSeq) return;
    state.snapshot = null;
    toast(e.message);
  }
  state.loading = false; render();
}

function allItems() {
  const s = state.snapshot;
  if (!s) return [];
  return [...s.cronEntries, ...s.timers, ...s.externalTimers];
}
function filteredItems() {
  const q = state.query.trim().toLowerCase();
  return allItems().filter(item => {
    if (state.typeFilter !== 'all' && item.type !== state.typeFilter) return false;
    if (state.statusFilter === 'enabled' && item.enabled !== true) return false;
    if (state.statusFilter === 'disabled' && item.enabled !== false) return false;
    if (!q) return true;
    const hay = [item.name, item.schedule, item.onCalendar, item.command, item.execStart,
      item.description, item.explanation, item.unitBase,
      item.lock ? 'lock overlap' : '', item.notify || item.notifyOnFailure ? 'notify failure' : '',
      item.lastResult && item.lastResult !== 'success' ? 'failed' : '',
      ...(item.environment || []).map(e => `${e.name}=${e.value}`),
    ].filter(Boolean).join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  });
}

/* ---------- confirmation flow: plan -> preview -> execute ---------- */
let confirmPending = false;
async function confirmAction(action, { onDone } = {}) {
  // A double click must not start two plans: the second preview would
  // overwrite the first modal and its promise would never resolve.
  if (confirmPending || $('#modalRoot').innerHTML) return false;
  confirmPending = true;
  let plan;
  try {
    plan = unwrap(await window.cronForge.plan(action));
  } catch (e) { confirmPending = false; toast(e.message); return false; }
  confirmPending = false;
  return new Promise(resolve => {
    const root = $('#modalRoot');
    root.innerHTML = `
      <div class="modal-back" role="dialog" aria-modal="true" aria-label="${esc(plan.title)}">
        <div class="modal">
          <h2>${esc(plan.title)}</h2>
          <p class="sub">Review the exact change. Nothing has been written yet. This confirmation expires in 5 minutes and can be used once.</p>
          <pre class="preview">${esc(plan.preview)}</pre>
          <p class="error" id="confirmError"></p>
          <div class="modal-actions">
            <button class="btn ghost" id="confirmCancel">Back</button>
            <button class="btn primary" id="confirmOk">Confirm</button>
          </div>
        </div>
      </div>`;
    let executing = false;
    const close = value => {
      // Never resolve as "cancelled" while the write is in flight: the
      // editor would reopen over a change that then succeeds, inviting
      // a duplicate submission.
      if (executing) return;
      confirmGuard = null; root.innerHTML = ''; resolve(value);
    };
    confirmGuard = () => close(false);
    $('#confirmCancel').addEventListener('click', () => close(false));
    root.querySelector('.modal-back').addEventListener('click', e => {
      if (e.target.classList.contains('modal-back')) close(false);
    });
    $('#confirmOk').addEventListener('click', async () => {
      if (executing) return;
      executing = true;
      const btn = $('#confirmOk');
      const cancelBtn = $('#confirmCancel');
      btn.disabled = true; btn.textContent = 'Working...';
      cancelBtn.disabled = true;
      try {
        const result = unwrap(await window.cronForge.execute(plan.token));
        confirmGuard = null;
        root.innerHTML = '';
        if (result.output !== undefined) showOutput(plan.title, result);
        else toast(result.message || 'Done.');
        await refresh();
        if (onDone) onDone(result);
        resolve(true);
      } catch (e) {
        executing = false;
        cancelBtn.disabled = false;
        $('#confirmError').textContent = e.message;
        btn.textContent = 'Confirm';
        // Only a BUSY refusal kept the token alive; every other failure
        // consumed it, so Confirm must not invite a doomed retry.
        btn.disabled = e.code !== 'BUSY';
        $('#confirmCancel').textContent = 'Close';
      }
    });
    $('#confirmCancel').focus();
  });
}

function showOutput(title, result) {
  const root = $('#modalRoot');
  root.innerHTML = `
    <div class="modal-back" role="dialog" aria-modal="true" aria-label="${esc(title)} output">
      <div class="modal">
        <h2>${esc(title)}</h2>
        <p class="sub">${esc(result.message || '')}</p>
        <pre class="preview">${esc(result.output || '(no output)')}</pre>
        <div class="modal-actions"><button class="btn gold" id="outputClose">Close</button></div>
      </div>
    </div>`;
  $('#outputClose').addEventListener('click', () => { root.innerHTML = ''; });
  $('#outputClose').focus();
}

/* ---------- editor ---------- */
let editorGuard = null;
let confirmGuard = null;
let editorDirty = false;
function openEditor(prefill = {}) {
  if ($('#modalRoot').innerHTML) return; // one modal at a time, no silent overwrite
  const editing = prefill.editing || null;
  let type = prefill.type || (editing ? editing.type : 'cron');
  const root = $('#modalRoot');
  const value = (key, fallback = '') => esc(prefill[key] != null ? prefill[key] : fallback);
  root.innerHTML = `
    <div class="modal-back" role="dialog" aria-modal="true" aria-label="Schedule editor">
      <div class="modal">
        <h2>${editing ? 'Edit schedule' : 'New schedule'}</h2>
        <p class="sub">${esc(prefill.note || 'Nothing is written until you review the exact preview and confirm.')}</p>
        <div class="seg" role="tablist" aria-label="Schedule type">
          <button type="button" id="segCron" class="${type === 'cron' ? 'active' : ''}" ${editing ? 'disabled' : ''}>Cron</button>
          <button type="button" id="segTimer" class="${type === 'timer' ? 'active' : ''}" ${editing ? 'disabled' : ''}>Systemd timer</button>
        </div>
        <div id="editorFields"></div>
        <p class="explain gold-text" id="editorExplain"></p>
        <p class="hint" id="editorNext"></p>
        <p class="error" id="editorError"></p>
        <div class="modal-actions">
          <button class="btn ghost" id="editorCancel">Back</button>
          <button class="btn primary" id="editorSave">Review exact change</button>
        </div>
      </div>
    </div>`;

  function fieldsHtml() {
    if (type === 'cron') return `
      <label class="field">Name
        <input type="text" id="fName" maxlength="80" value="${value('name', editing ? editing.name : '')}" placeholder="Daily backup">
        <small>A clear label stored as a comment above the crontab entry.</small></label>
      <label class="field">Schedule
        <input type="text" id="fSchedule" maxlength="128" value="${value('schedule', editing ? editing.schedule : '30 2 * * *')}" placeholder="30 2 * * *">
        <small>Five fields: minute hour day-of-month month day-of-week. Aliases such as @daily, @weekly and @reboot also work.</small></label>
      <label class="field">Command
        <textarea id="fCommand" maxlength="2000" placeholder="/usr/bin/rsync -a ~/Documents/ ~/Backups/Documents/">${value('command', editing ? (editing.innerCommand || editing.command) : '')}</textarea>
        <small>One line, run by your shell exactly as cron runs it. Absolute paths are safest because cron uses a minimal environment (PATH=/usr/bin:/bin). Escape a literal percent sign as \% (for example /bin/date +\%Y): an unescaped % is refused, because cron would turn it into a new line.</small></label>
      <label class="switch-row"><span>Prevent overlapping runs (lock)</span>
        <input type="checkbox" id="fLock" ${(prefill.lock != null ? prefill.lock : editing && editing.lock) ? 'checked' : ''}></label>
      <p class="hint">If the previous run is still going, the next start exits at once instead of running a second copy. The exact lock wrapper is shown in the preview.</p>
      <label class="switch-row"><span>Notify me if this fails</span>
        <input type="checkbox" id="fNotify" ${(prefill.notify != null ? prefill.notify : editing && editing.notify) ? 'checked' : ''}></label>
      <p class="hint">Shows a desktop notification on failure, even while CronForge is closed. Needs /usr/bin/notify-send (libnotify-bin package); CronForge refuses to enable it when that helper is missing instead of silently never notifying.</p>`;
    return `
      <label class="field">Timer name (unit name)
        <input type="text" id="fUnit" maxlength="63" value="${value('unitBase', editing ? editing.unitBase : '')}" placeholder="daily-backup" ${editing ? 'disabled' : ''}>
        <small>Lowercase letters, numbers and hyphens. Creates daily-backup.timer and daily-backup.service in your user unit folder.</small></label>
      <label class="field">Description
        <input type="text" id="fName" maxlength="80" value="${value('name', editing ? (editing.description || editing.name) : '')}" placeholder="Daily backup">
        <small>Shown in the list and stored in the unit files.</small></label>
      <label class="field">Schedule (OnCalendar)
        <input type="text" id="fSchedule" maxlength="120" value="${value('onCalendar', editing ? editing.onCalendar : '*-*-* 02:30:00')}" placeholder="*-*-* 02:30:00">
        <small>Examples: daily, hourly, *-*-* 02:30:00, Mon *-*-* 09:00:00, Sun *-*-* 09:00:00.</small></label>
      <label class="field">Program
        <input type="text" id="fCommand" maxlength="1000" value="${value('execStart', editing ? editing.execStart : '')}" placeholder="/usr/bin/rsync -a /home/you/Documents/ /home/you/Backups/Documents/">
        <small>Absolute program path with plain arguments. A systemd service does not run through a shell, so shell characters are rejected.</small></label>
      <label class="field">Working folder (optional)
        <input type="text" id="fWorkdir" maxlength="300" value="${value('workingDirectory', editing ? editing.workingDirectory : '')}" placeholder="/home/you">
        <small>Leave empty to use the default.</small></label>
      <label class="field">Environment (optional, one NAME=value per line)
        <textarea id="fEnvironment" maxlength="4000" placeholder="PATH=/usr/local/bin:/usr/bin:/bin">${esc(prefill.environmentText != null ? prefill.environmentText
          : editing && editing.environment ? editing.environment.map(e => `${e.name}=${e.value}`).join('\n') : '')}</textarea>
        <small>Plain values only: no $, quotes or % (systemd would expand them). Maximum 32 assignments. Values are stored in the service file and included in backups exactly as written, so do not put secrets here.</small></label>
      <label class="field">Randomized delay in seconds (0 = none)
        <input type="number" id="fDelay" min="0" max="604800" step="1" value="${esc(prefill.randomizedDelaySec != null ? prefill.randomizedDelaySec : editing ? (editing.randomizedDelaySec || 0) : 0)}">
        <small>Spreads the start over this many seconds so timers do not all fire in the same minute. See the Health view for collisions.</small></label>
      <label class="switch-row"><span>Run missed jobs at next login (Persistent)</span>
        <input type="checkbox" id="fPersistent" ${prefill.persistent != null
          ? (prefill.persistent ? 'checked' : '')
          : (!editing || editing.persistent !== false ? 'checked' : '')}></label>
      <label class="switch-row"><span>Notify me if this fails</span>
        <input type="checkbox" id="fNotify" ${(prefill.notify != null ? prefill.notify : editing && editing.notifyOnFailure) ? 'checked' : ''}></label>
      <p class="hint">Shows a desktop notification on failure, even while CronForge is closed. Needs /usr/bin/notify-send (libnotify-bin package). A systemd timer already prevents overlapping runs of itself, so no lock is needed.</p>`;
  }

  let explainTimer = null;
  let initialValues = null;
  function editorValues() {
    return JSON.stringify([...root.querySelectorAll(
      '#editorFields input, #editorFields textarea, #editorFields select')]
      .map(e => e.type === 'checkbox' ? e.checked : e.value));
  }
  function editorIsDirty() {
    return initialValues !== null && editorValues() !== initialValues;
  }
  async function confirmDiscardEditor(action) {
    if (!editorIsDirty()) return true;
    return backLawConfirm({
      title: 'Discard unsaved schedule changes?',
      body: `This schedule has unsaved changes. Discard them and ${action}, or keep editing?`,
      keepLabel: 'Keep editing', discardLabel: 'Discard changes',
    });
  }
  function closeEditor() {
    clearTimeout(explainTimer);
    root.oninput = null; root.onchange = null;
    root.innerHTML = ''; editorGuard = null; editorDirty = false;
  }
  editorGuard = {
    close: async () => {
      if (!(await confirmDiscardEditor('close the editor'))) return;
      closeEditor();
    },
  };
  // Single assigned handlers, not addEventListener: #modalRoot persists
  // across editor opens, so listeners accumulated and stale closures
  // flipped the dirty flag based on a previous editor's initial values.
  root.oninput = () => { editorDirty = editorIsDirty(); };
  root.onchange = () => { editorDirty = editorIsDirty(); };
  let explainSeq = 0;
  async function updateExplain() {
    const scheduleEl = $('#fSchedule');
    if (!scheduleEl) return;
    const seq = ++explainSeq;
    const askedType = type;
    const askedSchedule = scheduleEl.value;
    const stillCurrent = () => seq === explainSeq && type === askedType &&
      $('#fSchedule') && $('#fSchedule').value === askedSchedule &&
      $('#editorExplain');
    try {
      const data = unwrap(await window.cronForge.explain(askedType, askedSchedule));
      if (!stillCurrent()) return; // stale answer for a changed/closed editor
      $('#editorExplain').textContent = data.explanation;
      $('#editorNext').textContent = data.nextRun ? `Next run: ${fmtDate(data.nextRun)}` : 'Next run: systemd will report the exact time after saving.';
      $('#editorError').textContent = '';
    } catch (e) {
      if (!stillCurrent()) return;
      $('#editorExplain').textContent = '';
      $('#editorNext').textContent = '';
      $('#editorError').textContent = e.message;
    }
  }
  let firstMount = true;
  function mountFields() {
    $('#editorFields').innerHTML = fieldsHtml();
    initialValues = firstMount && prefill.__dirty ? '__unsaved__' : editorValues();
    editorDirty = Boolean(firstMount && prefill.__dirty);
    firstMount = false;
    $('#fSchedule').addEventListener('input', () => {
      clearTimeout(explainTimer);
      explainTimer = setTimeout(updateExplain, 220);
    });
    updateExplain();
  }
  mountFields();
  if (!editing) {
    $('#segCron').addEventListener('click', async () => {
      if (type === 'cron') return;
      if (!(await confirmDiscardEditor('switch to a cron schedule'))) return;
      type = 'cron'; $('#segCron').classList.add('active'); $('#segTimer').classList.remove('active'); mountFields();
    });
    $('#segTimer').addEventListener('click', async () => {
      if (type === 'timer') return;
      if (!(await confirmDiscardEditor('switch to a systemd timer'))) return;
      type = 'timer'; $('#segTimer').classList.add('active'); $('#segCron').classList.remove('active'); mountFields();
    });
  }
  $('#editorCancel').addEventListener('click', () => editorGuard.close());
  $('#editorSave').addEventListener('click', async () => {
    let action;
    if (type === 'cron') {
      const entry = { name: $('#fName').value, schedule: $('#fSchedule').value,
        command: $('#fCommand').value, enabled: editing ? editing.enabled : true,
        lock: $('#fLock').checked, notify: $('#fNotify').checked };
      action = editing
        ? { kind: 'cron-update', lineIndex: editing.lineIndex, entry }
        : { kind: 'cron-create', entry };
    } else {
      const entry = { unitBase: $('#fUnit').value.trim(), description: $('#fName').value,
        name: $('#fName').value, onCalendar: $('#fSchedule').value,
        execStart: $('#fCommand').value, workingDirectory: $('#fWorkdir').value,
        persistent: $('#fPersistent').checked,
        environmentText: $('#fEnvironment').value,
        randomizedDelaySec: Number($('#fDelay').value),
        notifyOnFailure: $('#fNotify').checked };
      action = editing
        ? { kind: 'timer-update', unitBase: editing.unitBase, entry }
        : { kind: 'timer-create', unitBase: entry.unitBase, entry };
    }
    const reopen = {
      editing, type, note: prefill.note, __dirty: editorIsDirty(),
      name: $('#fName').value,
      schedule: type === 'cron' ? $('#fSchedule').value : undefined,
      onCalendar: type === 'timer' ? $('#fSchedule').value : undefined,
      command: type === 'cron' ? $('#fCommand').value : undefined,
      execStart: type === 'timer' ? $('#fCommand').value : undefined,
      unitBase: type === 'timer' ? $('#fUnit').value : undefined,
      workingDirectory: type === 'timer' ? $('#fWorkdir').value : undefined,
      persistent: type === 'timer' ? $('#fPersistent').checked : undefined,
      lock: type === 'cron' ? $('#fLock').checked : undefined,
      notify: $('#fNotify') ? $('#fNotify').checked : undefined,
      environmentText: type === 'timer' ? $('#fEnvironment').value : undefined,
      randomizedDelaySec: type === 'timer' ? Number($('#fDelay').value) : undefined,
    };
    closeEditor();
    const confirmed = await confirmAction(action);
    if (!confirmed) openEditor(reopen);
  });
  const first = root.querySelector('#fName') || root.querySelector('input');
  if (first) first.focus();
}

/* ---------- views ---------- */
function bannersHtml() {
  const s = state.snapshot;
  if (!s) return '';
  let html = '';
  if (!s.cronAvailable) html += `<div class="banner"><strong>Cron is unavailable.</strong> ${esc(s.cronMessage)}</div>`;
  if (!s.systemdAvailable) html += `<div class="banner"><strong>Systemd user timers are unavailable.</strong> ${esc(s.systemdMessage)}</div>`;
  if (s.timersTruncatedCount) html += `<div class="banner"><strong>Too many timer files.</strong> ${esc(num(s.timersTruncatedCount))} timer file(s) beyond the first 1,000 are not shown or counted here; manage them in a terminal.</div>`;
  if (s.cronTruncatedCount) html += `<div class="banner"><strong>Too many cron schedules.</strong> Only the first 5,000 are listed here; ${esc(num(s.cronTruncatedCount))} more exist in your crontab and are preserved unchanged by every edit. Manage them in a terminal.</div>`;
  if (s.cronInvalidCount) html += `<div class="banner"><strong>Some crontab lines are not shown.</strong> ${esc(num(s.cronInvalidCount))} line(s) in your crontab are schedules CronForge cannot recognize (for example an invalid step such as */0). They are preserved exactly as they are by every change here, but they cannot be edited or restored from a backup in CronForge; review them with crontab -e in a terminal. Environment assignments are shown in the Environment view.</div>`;
  if (s.analysis && s.analysis.failedCount) html += `<div class="banner"><strong>${esc(num(s.analysis.failedCount))} timer(s) failed on their last run.</strong> See the Health view for which ones, and the Logs view for why.</div>`;
  return html;
}

function cardHtml(item) {
  const isCron = item.type === 'cron';
  const scheduleText = isCron ? item.schedule : (item.onCalendar || item.unitBase + '.timer');
  const commandText = isCron ? item.command : (item.execStart || '');
  const key = esc(item.id);
  const disabledActions = item.external;
  return `
  <article class="card" data-id="${key}">
    <h3>${esc(item.name)}</h3>
    <div class="badges">
      <span class="badge ${isCron ? 'cron' : 'timer'}">${isCron ? 'CRON' : 'SYSTEMD TIMER'}</span>
      <span class="badge ${item.enabled === true ? 'on' : item.enabled === false ? 'off' : ''}">${item.enabled === true ? 'ENABLED' : item.enabled === false ? 'DISABLED' : 'STATUS UNKNOWN'}</span>
      ${item.external || item.unsupported ? '<span class="badge">READ-ONLY</span>' : ''}
      ${item.lock ? '<span class="badge on">NO OVERLAP (LOCK)</span>' : ''}
      ${item.notify || item.notifyOnFailure ? '<span class="badge on">FAILURE NOTIFY</span>' : ''}
      ${!isCron && item.persistent ? '<span class="badge on">MISSED-RUN CATCH-UP</span>' : ''}
      ${!isCron && item.lastResult && item.lastResult !== 'success' && item.lastStart ? '<span class="badge off">LAST RUN FAILED</span>' : ''}
    </div>
    <p class="meta"><code>${esc(scheduleText)}</code></p>
    <p class="explain">${esc(item.explanation || '')}</p>
    <p class="meta">Next run: <strong>${esc(item.enabled === false ? 'Not scheduled while disabled'
      : item.enabled == null ? (item.nextRun ? `${fmtDate(item.nextRun)} if enabled (status unknown)` : 'Unknown while systemd status is unavailable')
      : !item.nextRun && !isCron ? 'systemd reports the exact time for this schedule form'
      : fmtDate(item.nextRun))}</strong></p>
    ${!isCron && item.lastStart ? `<p class="meta">Last run: <strong>${esc(fmtDate(item.lastStart))}</strong> — ${esc(item.lastResult === 'success' ? 'succeeded' : `failed (${item.lastResult || 'unknown result'}${item.lastExitStatus != null ? `, exit status ${item.lastExitStatus}` : ''})`)}</p>` : ''}
    ${!isCron && item.environment && item.environment.length ? `<p class="meta">Environment: <code>${esc(item.environment.map(e => `${e.name}=${e.value}`).join('  '))}</code></p>` : ''}
    ${item.extraDirectives && item.extraDirectives.length ? `<p class="hint">Unit files contain directives CronForge cannot edit without dropping them (${esc(item.extraDirectives.join(', '))}); Edit is refused, other actions still work.</p>` : ''}
    ${item.unsupported ? `<p class="hint">This unit name is not one CronForge can manage (lowercase letters, numbers and hyphens), so it is read-only here. Rename the unit files in a terminal if CronForge should manage it.</p>` : ''}
    ${!isCron && item.hasService === false && !item.unreadable ? `<p class="hint">The paired service file is missing, so systemd has no program to run when this timer fires. Edit and save to recreate it, or delete the timer.</p>` : ''}
    ${commandText ? `<code class="cmd">${esc(commandText)}</code>` : ''}
    ${item.external || item.unreadable || item.unsupported ? `<p class="hint">${esc(item.raw || '')}</p>` : `
    <div class="actions">
      <button class="btn small gold" data-act="edit" data-id="${key}">Edit</button>
      <button class="btn small" data-act="run" data-id="${key}">Run now</button>
      <button class="btn small" data-act="toggle" data-id="${key}">${item.enabled === true ? 'Disable' : item.enabled === false ? 'Enable' : 'Enable (status unknown)'}</button>
      ${!isCron ? `<button class="btn small" data-act="logs" data-id="${key}">Logs</button>` : ''}
      <button class="btn small danger" data-act="delete" data-id="${key}">Delete</button>
    </div>`}
  </article>`;
}

function schedulesView() {
  const s = state.snapshot;
  if (state.loading && !s) return '<div class="empty"><span class="spinner"></span>Reading your schedules...</div>';
  if (!s) return '<div class="empty"><h3>Could not read your schedules</h3><p>Use Refresh to try again. Nothing was changed.</p></div>';
  const items = filteredItems();
  const stats = `
    <div class="stats">
      <div class="stat"><b>${num(s.counts.cron)}</b><span>cron schedules</span></div>
      <div class="stat"><b>${num(s.counts.timers)}</b><span>systemd user timers</span></div>
      <div class="stat"><b>${num(s.counts.enabled)}</b><span>enabled</span></div>
      <div class="stat"><b>${num(s.counts.disabled)}</b><span>disabled</span></div>
    </div>`;
  const toolbar = `
    <div class="toolbar">
      <input type="search" class="search" id="searchBox" placeholder="Search by name, schedule or command" value="${esc(state.query)}" aria-label="Search schedules">
      <select id="typeFilter" aria-label="Filter by type">
        <option value="all" ${state.typeFilter === 'all' ? 'selected' : ''}>All types</option>
        <option value="cron" ${state.typeFilter === 'cron' ? 'selected' : ''}>Cron only</option>
        <option value="timer" ${state.typeFilter === 'timer' ? 'selected' : ''}>Timers only</option>
      </select>
      <select id="statusFilter" aria-label="Filter by status">
        <option value="all" ${state.statusFilter === 'all' ? 'selected' : ''}>Any status</option>
        <option value="enabled" ${state.statusFilter === 'enabled' ? 'selected' : ''}>Enabled</option>
        <option value="disabled" ${state.statusFilter === 'disabled' ? 'selected' : ''}>Disabled</option>
      </select>
    </div>`;
  let body;
  if (!allItems().length) {
    body = `<div class="empty"><h3>No schedules yet</h3>
      <p>You have no cron entries and no systemd user timers that CronForge can manage.</p>
      <p><button class="btn primary" id="emptyNew">Create your first schedule</button>
      <button class="btn gold" id="emptyTemplates">Start from a template</button></p></div>`;
  } else if (!items.length) {
    body = `<div class="empty"><h3>Nothing matches</h3><p>No schedule matches the current search and filters.</p>
      <p><button class="btn ghost" id="clearFilters">Clear search and filters</button></p></div>`;
  } else {
    // Rendering thousands of cards at once hangs the window; the
    // search/filter above runs over every schedule, so anything
    // beyond the first 200 shown is still reachable by searching.
    const shown = items.slice(0, 200);
    body = `<div class="grid">${shown.map(cardHtml).join('')}</div>` +
      (items.length > shown.length
        ? `<p class="hint hint-spaced">Showing the first ${num(shown.length)} of ${num(items.length)} matching schedules. Search or filter to reach the rest; nothing is hidden from the counts above.</p>`
        : '');
  }
  return bannersHtml() + stats + toolbar + body;
}

function templatesView() {
  return `<p class="hint hint-spaced">A template only fills in the editor. Nothing is created until you review the exact preview and confirm. Always edit template paths to match your own folders.</p>
    <div class="grid">${TEMPLATES.map(t => `
      <article class="card">
        <h3>${esc(t.title)}</h3>
        <p class="explain">${esc(t.note)}</p>
        <p class="meta">Cron: <code>${esc(t.schedule)}</code></p>
        <p class="meta">Timer: <code>${esc(t.onCalendar)}</code></p>
        ${t.command ? `<code class="cmd">${esc(t.command)}</code>` : ''}
        <div class="actions">
          <button class="btn small gold" data-template="${esc(t.id)}" data-ttype="cron">Use as cron</button>
          <button class="btn small" data-template="${esc(t.id)}" data-ttype="timer">Use as timer</button>
        </div>
      </article>`).join('')}
    </div>`;
}


function healthView() {
  const s = state.snapshot;
  if (state.loading && !s) return '<div class="empty"><span class="spinner"></span>Reading your schedules...</div>';
  if (!s || !s.analysis) return '<div class="empty"><h3>Could not read your schedules</h3><p>Use Refresh to try again. Nothing was changed.</p></div>';
  const a = s.analysis;
  const cal = a.calendar;
  const stats = `
    <div class="stats">
      <div class="stat"><b>${num(a.score)}/100</b><span>schedule health score</span></div>
      <div class="stat"><b>${num(a.counts.error)}</b><span>errors to fix</span></div>
      <div class="stat"><b>${num(a.counts.warning)}</b><span>warnings</span></div>
      <div class="stat"><b>${num(cal.collisionTotal)}</b><span>collision minutes in ${num(a.windowDays)} days</span></div>
      <div class="stat"><b>${num(cal.totalRuns)}</b><span>runs counted in ${num(a.windowDays)} days</span></div>
    </div>`;
  const scope = `<p class="hint hint-spaced">Calendar scope: ${num(cal.considered)} enabled schedule(s) counted exactly; ${num(cal.skippedDisabled)} disabled or status-unknown, ${num(cal.skippedUnknown)} with no computable calendar time (for example @reboot or a systemd form systemd itself reports), and ${num(cal.skippedOverCap)} beyond the counting cap were not counted.${cal.incompleteCount ? ` The set is incomplete: ${num(cal.incompleteCount)} schedule(s) beyond the listing caps or managed outside your user unit folder are not counted in the calendar, collisions or health score.` : ''}${cal.truncatedCount ? ` ${num(cal.truncatedCount)} very frequent schedule(s) hit the per-schedule run cap (${esc(cal.truncatedItems.join(', '))}), so their later runs in the window are not counted and collisions after the cap are not shown.` : ''} A collision means two or more schedules start in the same minute.</p>`;
  const days = `<div class="section"><h2>Next ${num(a.windowDays)} days</h2>
    <div class="day-grid">${cal.days.map(d => `
      <article class="day-card${d.collisionMinutes ? ' has-collision' : ''}">
        <h3>${esc(d.date)}</h3>
        <p class="meta">${num(d.runCount)} run(s)${d.collisionMinutes ? ` · ${num(d.collisionMinutes)} collision minute(s)` : ''}</p>
        ${d.samples.length ? `<p class="hint">${d.samples.map(x => `${esc(fmtDate(x.time))} — ${esc(x.name)}`).join('<br>')}</p>` : '<p class="hint">No counted runs.</p>'}
      </article>`).join('')}
    </div></div>`;
  const collisions = `<div class="section"><h2>Collisions</h2>
    ${cal.collisions.length ? `<div class="grid">${cal.collisions.map(c => `
      <article class="card"><h3>${esc(fmtDate(c.time))}</h3>
        <p class="explain">${num(c.count)} schedules start in this minute.</p>
        <p class="meta">${esc(c.names.join(', '))}${c.more ? ` and ${num(c.more)} more` : ''}</p>
        <p class="hint">Spread heavy jobs by moving a minute, or give timers a randomized delay in the editor.</p>
      </article>`).join('')}</div>
      ${cal.collisionTotal > cal.collisions.length ? `<p class="hint">Showing the first ${num(cal.collisions.length)} of ${num(cal.collisionTotal)} collision minutes.</p>` : ''}`
    : '<div class="empty"><h3>No collisions counted</h3><p>No two counted schedules start in the same minute in this window.</p></div>'}
    </div>`;
  const issues = `<div class="section"><h2>Health check</h2>
    ${a.issues.length ? `<div class="grid">${a.issues.map(i => `
      <article class="card issue-${esc(i.severity)}">
        <div class="badges"><span class="badge ${i.severity === 'error' ? 'off' : i.severity === 'warning' ? 'timer' : ''}">${esc(i.severity.toUpperCase())}</span></div>
        <p class="explain">${esc(i.message)}</p>
        ${i.fix ? `<p class="hint">${esc(i.fix)}</p>` : ''}
      </article>`).join('')}</div>
      ${a.issueTotal > a.issues.length ? `<p class="hint">Showing ${num(a.issues.length)} of ${num(a.issueTotal)} findings, most serious first.</p>` : ''}`
    : '<div class="empty"><h3>All checks passed</h3><p>No missed-run, failure, overlap, collision or environment problems were found.</p></div>'}
    </div>`;
  return bannersHtml() + stats + scope + days + collisions + issues;
}

function environmentView() {
  const s = state.snapshot;
  if (state.loading && !s) return '<div class="empty"><span class="spinner"></span>Reading your schedules...</div>';
  if (!s) return '<div class="empty"><h3>Could not read your schedules</h3><p>Use Refresh to try again. Nothing was changed.</p></div>';
  const env = s.cronEnv || [];
  const editing = state.envEditingLine != null;
  const form = `<article class="card">
      <h3>${editing ? 'Edit environment assignment' : 'Add environment assignment'}</h3>
      <p class="explain">Assignments such as PATH, SHELL, MAILTO, TZ and LANG control the environment cron jobs run with. A new assignment is added at the top of your crontab so it reaches every schedule below it; an edit keeps its position. You review the exact line before anything is written.</p>
      <p class="hint">Do not store secrets here unless you accept they sit in your crontab in plain text. Backups only carry PATH, SHELL, HOME, MAILTO, LANG, LC_ALL, TZ, CRON_TZ, USER and LOGNAME; any other assignment is listed as skipped in a backup instead of copying its value into a file. Timer environment is set per timer in the schedule editor.</p>
      <label class="field">Name
        <input type="text" id="envName" maxlength="64" list="envNames" placeholder="PATH" value="${esc(state.envName)}">
        <datalist id="envNames"><option value="PATH"></option><option value="SHELL"></option><option value="MAILTO"></option><option value="TZ"></option><option value="CRON_TZ"></option><option value="LANG"></option><option value="HOME"></option></datalist>
        <small>Letters, numbers and underscores, starting with a letter or underscore.</small></label>
      <label class="field">Value
        <input type="text" id="envValue" maxlength="1000" placeholder="/usr/local/bin:/usr/bin:/bin" value="${esc(state.envValue)}">
        <small>Plain value only: no $, quotes or %. PATH entries must be absolute folders. MAILTO empty means no failure mail.</small></label>
      <div class="actions">
        <button class="btn primary" id="envSave">${editing ? 'Review exact change' : 'Review and add'}</button>
        ${editing ? '<button class="btn ghost" id="envCancel">Cancel edit</button>' : ''}
      </div>
    </article>`;
  const list = env.length ? `<div class="grid">${env.slice(0, 200).map(e => `
      <article class="card">
        <h3>${esc(e.name)}</h3>
        <code class="cmd">${esc(e.name)}=${esc(e.value)}</code>
        <p class="meta">Reaches ${num(e.appliesTo)} schedule(s) below it${e.entriesBefore ? `; ${num(e.entriesBefore)} schedule(s) above it do not see it` : ''}.</p>
        ${e.valid === false ? `<p class="hint">${esc(e.reason || 'This assignment is not in a form CronForge can edit safely.')} Review it with crontab -e in a terminal; it is preserved exactly by every change here.</p>` : `
        <div class="actions">
          <button class="btn small gold" data-env-edit="${esc(e.lineIndex)}">Edit</button>
          <button class="btn small danger" data-env-delete="${esc(e.lineIndex)}">Delete</button>
        </div>`}
      </article>`).join('')}</div>` +
      (env.length > 200
        ? `<p class="hint hint-spaced">Showing the first 200 of ${num(env.length)} environment assignments. The rest are preserved exactly; manage them with crontab -e in a terminal.</p>`
        : '')
    : '<div class="empty"><h3>No environment assignments</h3><p>Your crontab sets no PATH, MAILTO or other environment values, so cron defaults apply (minimal PATH=/usr/bin:/bin). Add one above if your jobs need more.</p></div>';
  return bannersHtml() + `<div class="section">${form}</div>` + list;
}

function logsView() {
  const s = state.snapshot;
  const timers = s ? s.timers.filter(t => !t.unsupported) : [];
  return `${bannersHtml()}
    <div class="section prose">
      <p>Systemd timers write their output to your user journal. Choose a timer to read its recent entries.</p>
      <p>Cron has no standard per-job log. Unless a cron command redirects its own output to a file (the hourly-check template does this), there is no history to show, and CronForge will not invent one.</p>
    </div>
    ${timers.length ? `<div class="toolbar">
        <select id="logTimer" class="log-timer-select" aria-label="Timer for logs">
          ${timers.map(t => `<option value="${esc(t.unitBase)}" ${t.unitBase === state.logTimer ? 'selected' : ''}>${esc(t.name)} (${esc(t.unitBase)}.service)</option>`).join('')}
        </select>
        <button class="btn gold" id="loadLogs">Load logs</button>
      </div>
      <pre class="preview" id="logOutput">${esc(state.logOutput || 'Choose a timer and load its logs.')}</pre>`
    : '<div class="empty"><h3>No user timers yet</h3><p>Create a systemd timer first, then its journal output will appear here.</p></div>'}`;
}

function backupView() {
  const s = state.snapshot;
  return `${bannersHtml()}
    <div class="grid">
      <article class="card">
        <h3>Export backup</h3>
        <p class="explain">Save every cron schedule and user timer as one JSON backup file.</p>
        <p class="hint">Keep the backup file private: commands and per-timer environment values are included exactly as written, so anything secret inside them travels with the file. Crontab environment assignments outside the allowlist (PATH, SHELL, HOME, MAILTO, LANG, LC_ALL, TZ, CRON_TZ, USER, LOGNAME) are listed as skipped instead of being copied.</p>
        <p class="hint">Automatic backups of your previous crontab and timer files are also kept in:<br><code>${esc(s ? s.backupDir : '')}</code></p>
        <div class="actions">
          <button class="btn gold" id="exportFile">Export to file</button>
          <button class="btn" id="exportShow">Show backup text</button>
        </div>
        <label class="field field-spaced">Backup text
          <textarea id="exportText" readonly placeholder="Your exported backup will appear here.">${esc(state.exportText)}</textarea></label>
      </article>
      <article class="card">
        <h3>Import backup</h3>
        <p class="explain">Restore schedules from a CronForge backup. Duplicates are skipped and existing schedules are never overwritten.</p>
        <p class="hint">Every entry is validated, and you review the exact lines and files before anything is written.</p>
        <div class="actions"><button class="btn gold" id="importFile">Choose backup file</button></div>
        <label class="field field-spaced">Or paste backup text
          <textarea id="importText" placeholder="Paste a CronForge JSON backup here.">${esc(state.importText)}</textarea></label>
        <div class="actions"><button class="btn primary" id="importGo">Review import</button></div>
      </article>
    </div>`;
}

function guideView() {
  return `<div class="prose">${(window.CF_GUIDE || []).map(([title, body]) =>
    `<h3>${esc(title)}</h3><p>${esc(body)}</p>`).join('')}</div>`;
}

function proView() {
  return `<div class="grid">
    <article class="card">
      <h3>CronForge Free</h3>
      <p class="explain">Complete schedule management is free: cron entries, systemd user timers, templates, explanations, next-run times, run-now, logs, backup import/export, missed-run catch-up and failure notifications, a 30-day calendar with collision detection, an environment editor, overlap locks, and a schedule health check.</p>
      <span class="badge on">ACTIVE</span>
    </article>
    <article class="card">
      <h3>CronForge Pro</h3>
      <p class="explain">A Pro path is prepared as architecture only. No Pro checkout, price, or license activation is active in this release. CronForge will never show a fake payment flow.</p>
      <span class="badge">NOT YET AVAILABLE</span>
      <label class="field field-spaced">License key
        <input type="text" id="licenseKey" placeholder="CF-XXXX-XXXX-XXXX" autocomplete="off" value="${esc(state.licenseKey)}">
        <small>Format check only. Activation is not available yet, and no key is sent anywhere.</small></label>
      <p class="error" id="licenseMsg"></p>
      <div class="actions"><button class="btn gold" id="licenseCheck">Check key format</button></div>
    </article>
    <article class="card">
      <h3>Sponsor</h3>
      <p class="explain">You can support A.R.J voluntarily through the coffee icon in this app, which opens the official donate page. No feature is locked behind a donation.</p>
    </article>
  </div>`;
}

function aboutView() {
  return `<div class="prose">
    <h3>CronForge 1.0.14</h3>
    <p>A friendly scheduler manager for Ubuntu and Linux desktops: your personal crontab and systemd user timers, with plain-English explanations, exact previews before every write, and automatic backups.</p>
    <p>Owner and author: <strong>A.R.J</strong>. FORGE brand.</p>
    <h3>Safety summary</h3>
    <p>Only your own crontab and your user unit folder are ever touched. System schedules and root jobs are never edited. Confirmations expire after 5 minutes, work once, and are refused if the underlying data changed after the preview. CronForge works fully offline.</p>
    <h3>License</h3>
    <p>Proprietary A.R.J license. See the LICENSE file distributed with the app.</p>
    <h3>Build</h3>
    <p>Native Linux x86_64, distributed as AppImage and .deb. Builds are unsigned; verify the SHA256 checksum from the release before installing.</p>
  </div>`;
}

function render() {
  const [id, title, sub] = VIEWS.find(v => v[0] === state.view) || VIEWS[0];
  $('#viewTitle').textContent = title;
  $('#viewSub').textContent = sub;
  $('#nav').innerHTML = VIEWS.map(([vid, label]) =>
    `<button data-view="${vid}" class="${vid === state.view ? 'active' : ''}">${esc(label)}</button>`).join('');
  const views = { schedules: schedulesView, health: healthView,
    environment: environmentView, templates: templatesView, logs: logsView,
    backup: backupView, guide: guideView, pro: proView, about: aboutView };
  $('#content').innerHTML = views[state.view]();
  bindView();
}

function findItem(id) { return allItems().find(i => i.id === id); }

function bindView() {
  document.querySelectorAll('#nav button').forEach(btn => btn.addEventListener('click', () => {
    state.view = btn.dataset.view;
    closeDrawer();
    render();
    $('#content').focus({ preventScroll: true });
  }));
  const search = $('#searchBox');
  if (search) {
    search.addEventListener('input', () => {
      state.query = search.value;
      const pos = search.selectionStart;
      render();
      const again = $('#searchBox');
      if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    });
    $('#typeFilter').addEventListener('change', e => { state.typeFilter = e.target.value; render(); });
    $('#statusFilter').addEventListener('change', e => { state.statusFilter = e.target.value; render(); });
  }
  const emptyNew = $('#emptyNew');
  if (emptyNew) emptyNew.addEventListener('click', () => openEditor());
  const emptyTemplates = $('#emptyTemplates');
  if (emptyTemplates) emptyTemplates.addEventListener('click', () => { state.view = 'templates'; render(); });
  const clear = $('#clearFilters');
  if (clear) clear.addEventListener('click', () => {
    state.query = ''; state.typeFilter = 'all'; state.statusFilter = 'all'; render();
  });
  document.querySelectorAll('[data-act]').forEach(btn => btn.addEventListener('click', async () => {
    const item = findItem(btn.dataset.id);
    if (!item) return;
    const act = btn.dataset.act;
    if (act === 'edit') openEditor({ editing: item });
    else if (act === 'logs') { state.view = 'logs'; state.logTimer = item.unitBase; render(); loadLogs(); }
    else if (item.type === 'cron') {
      if (act === 'run') await confirmAction({ kind: 'cron-run', lineIndex: item.lineIndex });
      else if (act === 'toggle') await confirmAction({ kind: 'cron-toggle', lineIndex: item.lineIndex, enabled: !item.enabled });
      else if (act === 'delete') await confirmAction({ kind: 'cron-delete', lineIndex: item.lineIndex });
    } else {
      if (act === 'run') await confirmAction({ kind: 'timer-run', unitBase: item.unitBase });
      else if (act === 'toggle') await confirmAction({ kind: 'timer-toggle', unitBase: item.unitBase, enabled: !item.enabled });
      else if (act === 'delete') await confirmAction({ kind: 'timer-delete', unitBase: item.unitBase });
    }
  }));
  document.querySelectorAll('[data-template]').forEach(btn => btn.addEventListener('click', () => {
    const t = TEMPLATES.find(x => x.id === btn.dataset.template);
    if (!t) return;
    openEditor({ type: btn.dataset.ttype, name: t.name, schedule: t.schedule,
      onCalendar: t.onCalendar, unitBase: t.unitBase, command: t.command,
      execStart: t.execStart, note: t.note, lock: t.lock, notify: t.notify,
      persistent: t.persistent });
  }));
  const loadBtn = $('#loadLogs');
  if (loadBtn) loadBtn.addEventListener('click', loadLogs);
  const logTimer = $('#logTimer');
  if (logTimer) logTimer.addEventListener('change', () => { state.logTimer = logTimer.value; });
  const importText = $('#importText');
  if (importText) importText.addEventListener('input', () => { state.importText = importText.value; });
  const envName = $('#envName');
  if (envName) {
    envName.addEventListener('input', () => { state.envName = envName.value; state.envDirty = true; });
    $('#envValue').addEventListener('input', e => { state.envValue = e.target.value; state.envDirty = true; });
    $('#envSave').addEventListener('click', async () => {
      const action = state.envEditingLine != null
        ? { kind: 'cron-env-update', lineIndex: state.envEditingLine,
            name: state.envName, value: state.envValue }
        : { kind: 'cron-env-create', name: state.envName, value: state.envValue };
      const done = await confirmAction(action);
      if (done) {
        state.envName = ''; state.envValue = '';
        state.envEditingLine = null; state.envDirty = false;
        render();
      }
    });
    const envCancel = $('#envCancel');
    if (envCancel) envCancel.addEventListener('click', () => {
      state.envName = ''; state.envValue = '';
      state.envEditingLine = null; state.envDirty = false;
      render();
    });
    document.querySelectorAll('[data-env-edit]').forEach(btn =>
      btn.addEventListener('click', () => {
        if (state.envDirty) {
          toast('Save or cancel the current environment edit first; nothing was discarded.');
          return;
        }
        const entry = (state.snapshot.cronEnv || [])
          .find(e => e.lineIndex === Number(btn.dataset.envEdit));
        if (!entry) return;
        state.envName = entry.name; state.envValue = entry.value;
        state.envEditingLine = entry.lineIndex; state.envDirty = false;
        render();
        const el = $('#envValue'); if (el) el.focus();
      }));
    document.querySelectorAll('[data-env-delete]').forEach(btn =>
      btn.addEventListener('click', async () => {
        // Deleting a line above the one being edited would shift its
        // line index, so the pending edit could land on the wrong
        // assignment. Same guard as switching the edit target.
        if (state.envDirty) {
          toast('Save or cancel the current environment edit first; nothing was discarded.');
          return;
        }
        await confirmAction({ kind: 'cron-env-delete',
          lineIndex: Number(btn.dataset.envDelete) });
      }));
  }
  const licenseKey = $('#licenseKey');
  if (licenseKey) licenseKey.addEventListener('input', () => { state.licenseKey = licenseKey.value; });
  const exportFile = $('#exportFile');
  if (exportFile) exportFile.addEventListener('click', async () => {
    if (fileDialogBusy) return; fileDialogBusy = true;
    try {
      const data = unwrap(await window.cronForge.exportFile());
      toast(data.saved ? `Backup saved to ${data.path}` : 'Export cancelled. Nothing was written.');
    } catch (e) { toast(e.message); } finally { fileDialogBusy = false; }
  });
  const exportShow = $('#exportShow');
  if (exportShow) exportShow.addEventListener('click', async () => {
    try {
      state.exportText = unwrap(await window.cronForge.exportData());
      const el = $('#exportText');
      if (el) el.value = state.exportText;
    } catch (e) { toast(e.message); }
  });
  const importFile = $('#importFile');
  if (importFile) importFile.addEventListener('click', async () => {
    if (fileDialogBusy) return; fileDialogBusy = true;
    try {
      const data = unwrap(await window.cronForge.importFile());
      if (data.text) {
        state.importText = data.text;
        const el = $('#importText');
        if (el) el.value = data.text;
        toast('Backup loaded. Review the import to continue.');
      }
    } catch (e) { toast(e.message); } finally { fileDialogBusy = false; }
  });
  const importGo = $('#importGo');
  if (importGo) importGo.addEventListener('click', async () => {
    await confirmAction({ kind: 'import', text: $('#importText').value });
  });
  const licenseCheck = $('#licenseCheck');
  if (licenseCheck) licenseCheck.addEventListener('click', () => {
    const v = $('#licenseKey').value.trim().toUpperCase();
    $('#licenseMsg').textContent = /^CF-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(v)
      ? 'The key format looks right. Activation is not available yet, so nothing was unlocked or sent anywhere.'
      : 'That does not match the expected format CF-XXXX-XXXX-XXXX.';
    $('#licenseMsg').classList.add('muted-text');
  });
}

let logsSeq = 0;
let fileDialogBusy = false;
async function loadLogs() {
  const sel = $('#logTimer');
  const out = $('#logOutput');
  if (!sel || !out) return;
  const seq = ++logsSeq;
  const unitBase = sel.value;
  state.logTimer = unitBase;
  out.textContent = 'Loading logs...';
  try {
    const data = unwrap(await window.cronForge.logs(unitBase));
    if (seq !== logsSeq) return; // a newer log request owns the output
    state.logOutput = data.text;
    const current = $('#logOutput');
    if (current && $('#logTimer') && $('#logTimer').value === unitBase) {
      current.textContent = data.text;
    }
  } catch (e) {
    if (seq !== logsSeq) return;
    state.logOutput = e.message;
    const current = $('#logOutput');
    if (current) current.textContent = e.message;
  }
}

/* ---------- drawer, header, motion ---------- */
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').hidden = true;
}
$('#menuBtn').addEventListener('click', () => {
  $('#drawer').classList.add('open');
  $('#scrim').hidden = false;
});
$('#scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (editorGuard) editorGuard.close();
    else if (confirmGuard) confirmGuard();
    else if ($('#modalRoot').innerHTML) $('#modalRoot').innerHTML = '';
    else closeDrawer();
    return;
  }
  if (e.key === 'Tab') {
    // Focus trap: keyboard focus must not escape a modal to the header
    // buttons behind it (which could open a second modal over the first).
    const scope = document.querySelector('.back-law-overlay') || $('#modalRoot');
    if (!scope || !scope.innerHTML) return;
    const focusable = [...scope.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]')]
      .filter(el => el.offsetParent !== null || el === document.activeElement);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    } else if (!scope.contains(document.activeElement)) {
      e.preventDefault(); first.focus();
    }
  }
});
$('#refreshBtn').addEventListener('click', refresh);
$('#newBtn').addEventListener('click', () => openEditor());
const reduce = $('#reduceMotion');
if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  reduce.checked = true;
  document.body.classList.add('reduce-motion');
}
reduce.addEventListener('change', () => document.body.classList.toggle('reduce-motion', reduce.checked));

render();
refresh();

/* ---------- Back law (2026-12-17) ----------
   Internal Back/navigation is immediate unless unsaved changes or a running
   operation would be lost; then a clear Keep/Discard (or Stay/Cancel)
   choice is shown. The renderer also reports dirty/running state to the
   main process, which asks Stay / Exit before the window closes. */
function backLawConfirm({ title, body, keepLabel = 'Keep editing', discardLabel = 'Discard' }) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.className = 'back-law-overlay';
    const card = document.createElement('div');
    card.className = 'back-law-card';
    const h = document.createElement('h2');
    h.textContent = title;
    h.className = 'back-law-title';
    const p = document.createElement('p');
    p.textContent = body;
    p.className = 'back-law-body';
    const row = document.createElement('div');
    row.className = 'back-law-row';
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = keepLabel;
    keep.className = 'back-law-keep';
    const discard = document.createElement('button');
    discard.type = 'button'; discard.textContent = discardLabel;
    discard.className = 'back-law-discard';
    const done = value => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    };
    document.addEventListener('keydown', onKey, true);
    keep.addEventListener('click', () => done(false));
    discard.addEventListener('click', () => done(true));
    overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
    row.append(keep, discard);
    card.append(h, p, row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    keep.focus();
  });
}
let __backLawLastState = '';
function backLawReport(bridge, dirty, running, detail) {
  const state = { dirty: !!dirty, running: !!running, detail: detail || '' };
  const key = JSON.stringify(state);
  if (key === __backLawLastState) return;
  __backLawLastState = key;
  try {
    if (bridge && typeof bridge.reportExitState === 'function') bridge.reportExitState(state);
  } catch { /* main process also tracks running work itself */ }
}
function backLawWatch(bridge, check) {
  const tick = () => {
    try {
      const r = check() || {};
      backLawReport(bridge, r.dirty, r.running, r.detail);
    } catch { /* a transient DOM state must never break the app */ }
  };
  tick();
  setInterval(tick, 600);
}

backLawWatch(window.cronForge, () => ({
  dirty: editorDirty || state.envDirty,
  detail: editorDirty ? 'The schedule editor has unsaved changes.'
    : state.envDirty ? 'The environment form has unsaved changes.' : '',
}));
