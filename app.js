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
  return new Intl.DateTimeFormat('en-US', { weekday:'short', month:'short', day:'numeric',
    year:'numeric', hour:'2-digit', minute:'2-digit', hour12:false }).format(d);
};
const num = n => new Intl.NumberFormat('en-US').format(n);

const TEMPLATES = [
  { id:'daily-backup', title:'Daily backup', name:'Daily backup', schedule:'30 2 * * *',
    onCalendar:'*-*-* 02:30:00', unitBase:'daily-backup',
    command:'/usr/bin/rsync -a --delete ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a --delete /home/USER/Documents/ /home/USER/Backups/Documents/',
    note:'Copies your Documents folder to a Backups folder every night at 02:30. Edit the paths to match your folders before saving.' },
  { id:'weekly-cleanup', title:'Weekly cleanup', name:'Weekly cleanup', schedule:'0 9 * * 0',
    onCalendar:'Sun *-*-* 09:00:00', unitBase:'weekly-cleanup',
    command:'/usr/bin/find ~/.cache -type f -mtime +30 -delete',
    execStart:'/usr/bin/find /home/USER/.cache -type f -mtime +30 -delete',
    note:'Deletes cache files older than 30 days every Sunday at 09:00. Review the folder carefully before saving.' },
  { id:'hourly-check', title:'Hourly check', name:'Hourly disk check', schedule:'0 * * * *',
    onCalendar:'hourly', unitBase:'hourly-disk-check',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    note:'Records free disk space once an hour. The cron version appends to a log file in your home folder.' },
  { id:'custom', title:'Custom schedule', name:'', schedule:'0 9 * * 1-5',
    onCalendar:'Mon..Fri *-*-* 09:00:00', unitBase:'',
    command:'', execStart:'',
    note:'Start from a weekday 09:00 schedule and make it your own.' },
];

const VIEWS = [
  ['schedules', 'Schedules', 'Your cron jobs and systemd timers'],
  ['templates', 'Templates', 'Proven starting points, reviewed before saving'],
  ['logs', 'Logs', 'Recent output from your timers'],
  ['backup', 'Backup', 'Export and import your schedules'],
  ['guide', 'Guide', 'Complete user guide'],
  ['pro', 'Pro', 'Pro and sponsor path'],
  ['about', 'About', 'Version, owner and safety summary'],
];

let state = { view: 'schedules', snapshot: null, query: '', typeFilter: 'all', statusFilter: 'all', loading: true };

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 4200);
}
function unwrap(result) {
  if (!result || result.ok !== true) throw new Error((result && result.error) || 'Something went wrong.');
  return result.data;
}

async function refresh() {
  state.loading = true; render();
  try {
    state.snapshot = unwrap(await window.cronForge.snapshot());
  } catch (e) {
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
    if (state.statusFilter === 'enabled' && !item.enabled) return false;
    if (state.statusFilter === 'disabled' && item.enabled) return false;
    if (!q) return true;
    const hay = [item.name, item.schedule, item.onCalendar, item.command, item.execStart,
      item.description, item.explanation, item.unitBase].filter(Boolean).join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  });
}

/* ---------- confirmation flow: plan -> preview -> execute ---------- */
async function confirmAction(action, { onDone } = {}) {
  let plan;
  try {
    plan = unwrap(await window.cronForge.plan(action));
  } catch (e) { toast(e.message); return false; }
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
    const close = value => { confirmGuard = null; root.innerHTML = ''; resolve(value); };
    confirmGuard = () => close(false);
    $('#confirmCancel').addEventListener('click', () => close(false));
    root.querySelector('.modal-back').addEventListener('click', e => {
      if (e.target.classList.contains('modal-back')) close(false);
    });
    $('#confirmOk').addEventListener('click', async () => {
      const btn = $('#confirmOk');
      btn.disabled = true; btn.textContent = 'Working...';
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
        $('#confirmError').textContent = e.message;
        btn.disabled = false; btn.textContent = 'Confirm';
        // A consumed/expired token cannot be retried; offer a clean exit.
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
        <textarea id="fCommand" maxlength="2000" placeholder="/usr/bin/rsync -a ~/Documents/ ~/Backups/Documents/">${value('command', editing ? editing.command : '')}</textarea>
        <small>One line, run by your shell exactly as cron runs it. Absolute paths are safest because cron uses a minimal environment.</small></label>`;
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
      <label class="switch-row"><span>Run missed jobs at next login (Persistent)</span>
        <input type="checkbox" id="fPersistent" ${prefill.persistent != null
          ? (prefill.persistent ? 'checked' : '')
          : (!editing || editing.persistent !== false ? 'checked' : '')}></label>`;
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
  editorGuard = {
    close: async () => {
      if (!(await confirmDiscardEditor('close the editor'))) return;
      root.innerHTML = ''; editorGuard = null; editorDirty = false;
    },
  };
  root.addEventListener('input', () => { editorDirty = editorIsDirty(); });
  root.addEventListener('change', () => { editorDirty = editorIsDirty(); });
  async function updateExplain() {
    const scheduleEl = $('#fSchedule');
    if (!scheduleEl) return;
    try {
      const data = unwrap(await window.cronForge.explain(type, scheduleEl.value));
      $('#editorExplain').textContent = data.explanation;
      $('#editorNext').textContent = data.nextRun ? `Next run: ${fmtDate(data.nextRun)}` : 'Next run: systemd will report the exact time after saving.';
      $('#editorError').textContent = '';
    } catch (e) {
      $('#editorExplain').textContent = '';
      $('#editorNext').textContent = '';
      $('#editorError').textContent = e.message;
    }
  }
  function mountFields() {
    $('#editorFields').innerHTML = fieldsHtml();
    initialValues = prefill.__dirty ? '__unsaved__' : editorValues();
    editorDirty = !!prefill.__dirty;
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
        command: $('#fCommand').value, enabled: editing ? editing.enabled : true };
      action = editing
        ? { kind: 'cron-update', lineIndex: editing.lineIndex, entry }
        : { kind: 'cron-create', entry };
    } else {
      const entry = { unitBase: $('#fUnit').value.trim(), description: $('#fName').value,
        name: $('#fName').value, onCalendar: $('#fSchedule').value,
        execStart: $('#fCommand').value, workingDirectory: $('#fWorkdir').value,
        persistent: $('#fPersistent').checked };
      action = editing
        ? { kind: 'timer-update', unitBase: editing.unitBase, entry }
        : { kind: 'timer-create', unitBase: entry.unitBase, entry };
    }
    const reopen = {
      editing, type, note: prefill.note, __dirty: true,
      name: $('#fName').value,
      schedule: type === 'cron' ? $('#fSchedule').value : undefined,
      onCalendar: type === 'timer' ? $('#fSchedule').value : undefined,
      command: type === 'cron' ? $('#fCommand').value : undefined,
      execStart: type === 'timer' ? $('#fCommand').value : undefined,
      unitBase: type === 'timer' ? $('#fUnit').value : undefined,
      workingDirectory: type === 'timer' ? $('#fWorkdir').value : undefined,
      persistent: type === 'timer' ? $('#fPersistent').checked : undefined,
    };
    root.innerHTML = '';
    editorGuard = null; editorDirty = false;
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
      <span class="badge ${item.enabled ? 'on' : 'off'}">${item.enabled ? 'ENABLED' : 'DISABLED'}</span>
      ${item.external ? '<span class="badge">READ-ONLY</span>' : ''}
    </div>
    <p class="meta"><code>${esc(scheduleText)}</code></p>
    <p class="explain">${esc(item.explanation || '')}</p>
    <p class="meta">Next run: <strong>${esc(item.enabled ? fmtDate(item.nextRun) : 'Not scheduled while disabled')}</strong></p>
    ${commandText ? `<code class="cmd">${esc(commandText)}</code>` : ''}
    ${item.external ? `<p class="hint">${esc(item.raw || '')}</p>` : `
    <div class="actions">
      <button class="btn small gold" data-act="edit" data-id="${key}">Edit</button>
      <button class="btn small" data-act="run" data-id="${key}">Run now</button>
      <button class="btn small" data-act="toggle" data-id="${key}">${item.enabled ? 'Disable' : 'Enable'}</button>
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
    body = `<div class="grid">${items.map(cardHtml).join('')}</div>`;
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

function logsView() {
  const s = state.snapshot;
  const timers = s ? s.timers : [];
  return `${bannersHtml()}
    <div class="section prose">
      <p>Systemd timers write their output to your user journal. Choose a timer to read its recent entries.</p>
      <p>Cron has no standard per-job log. Unless a cron command redirects its own output to a file (the hourly-check template does this), there is no history to show, and CronForge will not invent one.</p>
    </div>
    ${timers.length ? `<div class="toolbar">
        <select id="logTimer" class="log-timer-select" aria-label="Timer for logs">
          ${timers.map(t => `<option value="${esc(t.unitBase)}">${esc(t.name)} (${esc(t.unitBase)}.service)</option>`).join('')}
        </select>
        <button class="btn gold" id="loadLogs">Load logs</button>
      </div>
      <pre class="preview" id="logOutput">Choose a timer and load its logs.</pre>`
    : '<div class="empty"><h3>No user timers yet</h3><p>Create a systemd timer first, then its journal output will appear here.</p></div>'}`;
}

function backupView() {
  const s = state.snapshot;
  return `${bannersHtml()}
    <div class="grid">
      <article class="card">
        <h3>Export backup</h3>
        <p class="explain">Save every cron schedule and user timer as one JSON backup file.</p>
        <p class="hint">Automatic backups of your previous crontab and timer files are also kept in:<br><code>${esc(s ? s.backupDir : '')}</code></p>
        <div class="actions">
          <button class="btn gold" id="exportFile">Export to file</button>
          <button class="btn" id="exportShow">Show backup text</button>
        </div>
        <label class="field field-spaced">Backup text
          <textarea id="exportText" readonly placeholder="Your exported backup will appear here."></textarea></label>
      </article>
      <article class="card">
        <h3>Import backup</h3>
        <p class="explain">Restore schedules from a CronForge backup. Duplicates are skipped and existing schedules are never overwritten.</p>
        <p class="hint">Every entry is validated, and you review the exact lines and files before anything is written.</p>
        <div class="actions"><button class="btn gold" id="importFile">Choose backup file</button></div>
        <label class="field field-spaced">Or paste backup text
          <textarea id="importText" placeholder="Paste a CronForge JSON backup here."></textarea></label>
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
      <p class="explain">Complete schedule management is free: cron entries, systemd user timers, templates, explanations, next-run times, run-now, logs, and backup import/export.</p>
      <span class="badge on">ACTIVE</span>
    </article>
    <article class="card">
      <h3>CronForge Pro</h3>
      <p class="explain">A Pro path is prepared as architecture only. No checkout, price or payment wallet is active until A.R.J publishes official details. CronForge will never show a fake payment flow.</p>
      <span class="badge">NOT YET AVAILABLE</span>
      <label class="field field-spaced">License key
        <input type="text" id="licenseKey" placeholder="CF-XXXX-XXXX-XXXX" autocomplete="off">
        <small>Format check only. Activation is not available yet, and no key is sent anywhere.</small></label>
      <p class="error" id="licenseMsg"></p>
      <div class="actions"><button class="btn gold" id="licenseCheck">Check key format</button></div>
    </article>
    <article class="card">
      <h3>Sponsor</h3>
      <p class="explain">Sponsor details will be published by A.R.J through the official GitHub account when they are ready. Until then there is nothing to pay and no address to copy.</p>
      <div class="actions"><button class="btn" id="proGithub">Open official GitHub</button></div>
    </article>
  </div>`;
}

function aboutView() {
  return `<div class="prose">
    <h3>CronForge 1.0.2</h3>
    <p>A friendly scheduler manager for Ubuntu and Linux desktops: your personal crontab and systemd user timers, with plain-English explanations, exact previews before every write, and automatic backups.</p>
    <p>Owner and author: <strong>A.R.J</strong>. FORGE brand.</p>
    <p>Official GitHub: github.com/ARJ-CODEX<br>Repository: https://github.com/ARJ-CODEX/cronforge</p>
    <div class="actions"><button class="btn gold" id="aboutGithub">Open repository</button></div>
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
  const views = { schedules: schedulesView, templates: templatesView, logs: logsView,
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
    else if (act === 'logs') { state.view = 'logs'; render(); const sel = $('#logTimer'); if (sel) { sel.value = item.unitBase; loadLogs(); } }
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
      execStart: t.execStart, note: t.note });
  }));
  const loadBtn = $('#loadLogs');
  if (loadBtn) loadBtn.addEventListener('click', loadLogs);
  const exportFile = $('#exportFile');
  if (exportFile) exportFile.addEventListener('click', async () => {
    try {
      const data = unwrap(await window.cronForge.exportFile());
      toast(data.saved ? `Backup saved to ${data.path}` : 'Export cancelled. Nothing was written.');
    } catch (e) { toast(e.message); }
  });
  const exportShow = $('#exportShow');
  if (exportShow) exportShow.addEventListener('click', async () => {
    try { $('#exportText').value = unwrap(await window.cronForge.exportData()); }
    catch (e) { toast(e.message); }
  });
  const importFile = $('#importFile');
  if (importFile) importFile.addEventListener('click', async () => {
    try {
      const data = unwrap(await window.cronForge.importFile());
      if (data.text) { $('#importText').value = data.text; toast('Backup loaded. Review the import to continue.'); }
    } catch (e) { toast(e.message); }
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
    $('#licenseMsg').style.color = 'var(--muted)';
  });
  for (const id of ['proGithub', 'aboutGithub']) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => window.cronForge.openGithub());
  }
}

async function loadLogs() {
  const sel = $('#logTimer');
  const out = $('#logOutput');
  if (!sel || !out) return;
  out.textContent = 'Loading logs...';
  try {
    const data = unwrap(await window.cronForge.logs(sel.value));
    out.textContent = data.text;
  } catch (e) { out.textContent = e.message; }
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
    closeDrawer();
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
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;' +
      'align-items:center;justify-content:center;padding:18px;box-sizing:border-box;' +
      'background:rgba(0,0,0,.72)';
    const card = document.createElement('div');
    card.style.cssText = 'box-sizing:border-box;width:min(440px,92vw);max-height:88vh;overflow:auto;' +
      'background:linear-gradient(160deg,#1c1a17,#0a0a0c 55%);color:#f5efe2;' +
      'border:1px solid #e8b33c;border-radius:16px;padding:22px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.14);' +
      'font:15px/1.5 system-ui,sans-serif';
    const h = document.createElement('h2');
    h.textContent = title;
    h.style.cssText = 'margin:0 0 10px;font-size:19px;color:#ffd977;overflow-wrap:anywhere';
    const p = document.createElement('p');
    p.textContent = body;
    p.style.cssText = 'margin:0 0 18px;color:#e8e0cd;overflow-wrap:anywhere';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap';
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = keepLabel;
    keep.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:transparent;color:#ffd977;border:1px solid #e8b33c;font:inherit;font-weight:600';
    const discard = document.createElement('button');
    discard.type = 'button'; discard.textContent = discardLabel;
    discard.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:linear-gradient(160deg,#ff4d55,#b3001b);color:#fff;border:1px solid #ff8a90;' +
      'font:inherit;font-weight:700;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)';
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
  dirty: editorDirty,
  detail: editorDirty ? 'The schedule editor has unsaved changes.' : '',
}));
