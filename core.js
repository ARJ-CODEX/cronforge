'use strict';
/* CronForge core: pure parsing, validation, explanation and next-run logic.
   No I/O, no shell. Shared by main process and unit tests. Owner: A.R.J. */

const ALIASES = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};
const MONTH_NAMES = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
const DOW_NAMES = { sun:0,mon:1,tue:2,wed:3,thu:4,fri:5,sat:6 };
const MONTH_LABEL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DOW_LABEL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const FIELDS = [
  { key:'minute', label:'minute', min:0, max:59 },
  { key:'hour', label:'hour', min:0, max:23 },
  { key:'dayOfMonth', label:'day of month', min:1, max:31 },
  { key:'month', label:'month', min:1, max:12, names:MONTH_NAMES },
  { key:'dayOfWeek', label:'day of week', min:0, max:7, names:DOW_NAMES },
];

function fail(msg) { const e = new Error(msg); e.code = 'VALIDATION'; throw e; }

function parseField(text, spec) {
  if (typeof text !== 'string' || !text || text.length > 64) fail(`Invalid ${spec.label} field.`);
  if (!/^[A-Za-z0-9*,\/-]+$/.test(text)) fail(`Invalid characters in ${spec.label} field: "${text}".`);
  const values = new Set();
  const restricted = text !== '*';
  for (const part of text.split(',')) {
    if (!part) fail(`Empty item in ${spec.label} field.`);
    const [rangePart, stepPart, ...extra] = part.split('/');
    if (extra.length) fail(`Invalid ${spec.label} field: "${text}".`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) fail(`Invalid step in ${spec.label} field: "${part}".`);
      step = Number(stepPart);
      // cronie accepts steps larger than the range (*/100 = first value
      // only); a single start value with a step (2/5) is refused by
      // cronie, so it is refused here instead of failing at install.
      if (step < 1 || step > 9999) fail(`Step out of range in ${spec.label} field: "${part}".`);
      if (rangePart !== '*' && !rangePart.includes('-')) {
        fail(`Invalid step in ${spec.label} field: "${part}". A step needs * or a range, for example */5 or 2-59/5.`);
      }
    }
    let lo, hi;
    const resolve = (tok) => {
      const lower = tok.toLowerCase();
      if (spec.names && lower in spec.names) return spec.names[lower];
      if (!/^\d+$/.test(tok)) fail(`Invalid value "${tok}" in ${spec.label} field.`);
      return Number(tok);
    };
    if (rangePart === '*') { lo = spec.min; hi = spec.max; }
    else if (rangePart.includes('-')) {
      const bits = rangePart.split('-');
      if (bits.length !== 2 || !bits[0] || !bits[1]) fail(`Invalid range in ${spec.label} field: "${part}".`);
      lo = resolve(bits[0]); hi = resolve(bits[1]);
    } else {
      lo = resolve(rangePart);
      hi = stepPart !== undefined ? spec.max : lo; // "2/5" means 2-max/5 in Vixie cron
    }
    if (lo < spec.min || lo > spec.max || hi < spec.min || hi > spec.max) {
      fail(`Value out of range in ${spec.label} field: "${part}" (allowed ${spec.min}-${spec.max}).`);
    }
    if (hi < lo) fail(`Reversed range in ${spec.label} field: "${part}".`);
    for (let v = lo; v <= hi; v += step) values.add(spec.key === 'dayOfWeek' && v === 7 ? 0 : v);
  }
  if (!values.size) fail(`No values in ${spec.label} field.`);
  // cronie sets DOM_STAR/DOW_STAR from the field's FIRST character, so
  // */2 counts as a star for the day-rule combination (AND, not OR).
  return { text, values: [...values].sort((a,b)=>a-b), set: values, restricted,
    star: text.startsWith('*') };
}

/* Parse a 5-field cron expression or a supported @alias. @reboot is special. */
const _parseCache = new Map();
function parseCronExpression(expr) {
  if (typeof expr === 'string' && _parseCache.has(expr)) return _parseCache.get(expr);
  const result = parseCronExpressionUncached(expr);
  if (typeof expr === 'string') {
    if (_parseCache.size >= 256) _parseCache.clear();
    _parseCache.set(expr, result);
  }
  return result;
}
function parseCronExpressionUncached(expr) {
  if (typeof expr !== 'string') fail('Schedule must be text.');
  const trimmed = expr.trim().replace(/\s+/g, ' ');
  if (!trimmed) fail('Schedule is empty.');
  if (trimmed.length > 128) fail('Schedule is too long.');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"]/.test(trimmed)) fail('Schedule contains characters that are not allowed in a cron expression.');
  if (trimmed === '@reboot') return { expression: '@reboot', reboot: true, fields: null };
  const expanded = ALIASES[trimmed.toLowerCase()] || trimmed;
  const parts = expanded.split(' ');
  if (parts.length !== 5) fail('A cron schedule needs exactly 5 fields: minute hour day-of-month month day-of-week (or an alias such as @daily).');
  const fields = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { expression: trimmed, expanded, reboot: false, fields };
}
function isValidCronExpression(expr) { try { parseCronExpression(expr); return true; } catch { return false; } }

function pad(n) { return String(n).padStart(2, '0'); }
function fmtTime(h, m) { return `${pad(h)}:${pad(m)}`; }

function describeField(field, spec) {
  if (field.text === '*') return null;
  const label = (v) => spec.key === 'month' ? MONTH_LABEL[v-1]
    : spec.key === 'dayOfWeek' ? DOW_LABEL[v] : String(v);
  if (/^\*\/(\d+)$/.test(field.text)) {
    const unit = { minute: 'minutes', hour: 'hours', dayOfMonth: 'days',
      month: 'months', dayOfWeek: 'days of the week' }[spec.key] || `${spec.label}s`;
    return field.text === '*/1' ? `every ${unit.replace(/s$/, '')}` : `every ${field.text.slice(2)} ${unit}`;
  }
  const list = field.values.map(label);
  const joined = list.length > 6 ? `${list.slice(0,6).join(', ')} and ${list.length-6} more`
    : list.length > 1 ? `${list.slice(0,-1).join(', ')} and ${list[list.length-1]}` : list[0];
  if (spec.key === 'dayOfWeek') return `on ${joined}`;
  if (spec.key === 'dayOfMonth') return `on day ${joined} of the month`;
  if (spec.key === 'month') return `in ${joined}`;
  if (spec.key === 'minute') return `at minute ${joined}`;
  if (spec.key === 'hour') return `at hour ${joined}`;
  return joined;
}

function explainCron(expr) {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  if (parsed.reboot) return 'Runs once each time the computer starts (at reboot).';
  const [minute, hour, dom, month, dow] = parsed.fields;
  let when;
  if (minute.values.length === 1 && hour.values.length === 1) when = `at ${fmtTime(hour.values[0], minute.values[0])}`;
  else if (minute.text.startsWith('*/') && hour.text === '*') when = `every ${minute.text.slice(2)} minutes`;
  else if (minute.values.length === 1 && hour.text === '*') when = `at minute ${minute.values[0]} of every hour`;
  else {
    const bits = [describeField(minute, FIELDS[0]), describeField(hour, FIELDS[1])].filter(Boolean);
    when = bits.length ? bits.join(', ') : 'every minute';
  }
  const dayBits = [];
  if (dom.restricted && dow.restricted && !dom.star && !dow.star) {
    // Standard cron OR semantics: either day condition can trigger the job.
    dayBits.push(`${describeField(dom, FIELDS[2])} or ${describeField(dow, FIELDS[4])} (cron runs when either day rule matches)`);
  } else if (dom.restricted && dow.restricted) {
    // A day field starting with * (including */2) flips cron to AND:
    // both day rules must match. Saying OR here promised extra runs.
    dayBits.push(`${describeField(dom, FIELDS[2])} and ${describeField(dow, FIELDS[4])} (both day rules must match)`);
  } else {
    if (dom.restricted) dayBits.push(describeField(dom, FIELDS[2]));
    if (dow.restricted) dayBits.push(describeField(dow, FIELDS[4]));
  }
  if (!dom.restricted && !dow.restricted) dayBits.push('every day');
  if (month.restricted) dayBits.push(describeField(month, FIELDS[3]));
  return `Runs ${when}, ${dayBits.join(', ')}.`;
}

/* Next run strictly after `from`. Day-granular search, then sorted times in the
   day, so even a February 29 schedule resolves in well under a millisecond. */
function nextCronRun(expr, from = new Date()) {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  if (parsed.reboot) return null;
  const [minute, hour, dom, month, dow] = parsed.fields;
  const start = new Date(from.getTime());
  start.setSeconds(0, 0);
  start.setMinutes(start.getMinutes() + 1); // strictly after, minute precision
  const times = [];
  for (const h of hour.values) for (const m of minute.values) times.push(h * 60 + m);
  times.sort((a,b)=>a-b);
  // Arithmetic day iteration (no Date allocation per day) so even an
  // impossible schedule such as February 30 resolves quickly.
  let year = start.getFullYear(), mon = start.getMonth(), date = start.getDate();
  let weekday = start.getDay();
  const daysInMonth = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
  // 12 years: February 29 can be 8 years away across a non-leap century
  // year (2096 -> 2104), so a 6-year window wrongly reported no next run.
  for (let i = 0; i < 366 * 12; i++) {
    if (month.set.has(mon + 1)) {
      const domMatch = dom.set.has(date);
      const dowMatch = dow.set.has(weekday);
      // cronie: OR only when neither day field starts with *; a star
      // field (including */2) requires BOTH day rules to match.
      const dayMatch = (dom.star || dow.star)
        ? (domMatch && dowMatch) : (domMatch || dowMatch);
      if (dayMatch) {
        const earliest = i === 0 ? start.getHours() * 60 + start.getMinutes() : 0;
        for (const t of times) {
          if (t < earliest) continue;
          return new Date(year, mon, date, Math.floor(t / 60), t % 60, 0, 0);
        }
      }
    }
    date++; weekday = (weekday + 1) % 7;
    if (date > daysInMonth(year, mon)) { date = 1; mon++; if (mon > 11) { mon = 0; year++; } }
  }
  return null; // e.g. February 30 never occurs
}

/* ---------- structured-field validation (injection defence) ---------- */
const INJECTION_RE = /[\n\r\0;|&$`\\<>(){}\[\]!#~'"*?]/;
function validateName(name, what = 'Name') {
  if (typeof name !== 'string') fail(`${what} must be text.`);
  const v = name.trim();
  if (!v) fail(`${what} is required.`);
  if (v.length > 80) fail(`${what} is too long (maximum 80 characters).`);
  if (INJECTION_RE.test(v)) fail(`${what} contains characters that are not allowed here. Use letters, numbers, spaces, hyphens and underscores.`);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.\-]*$/u.test(v)) fail(`${what} must start with a letter or number and use only letters, numbers, spaces, hyphens, underscores and dots.`);
  return v;
}
function validateDescription(desc) {
  if (desc == null || desc === '') return '';
  if (typeof desc !== 'string' || desc.length > 200) fail('Description is too long (maximum 200 characters).');
  // % starts a systemd specifier (%h = home, %n = unit name): a plain
  // description must never silently expand into something else.
  if (/[\n\r\0;|&$`\\<>%]/.test(desc)) fail('Description contains characters that are not allowed here (including %, which systemd would expand as a specifier).');
  return desc.trim();
}
function validateUnitBase(base) {
  if (typeof base !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(base)) {
    fail('Timer name must use only lowercase letters, numbers and hyphens, start with a letter or number, and be at most 63 characters.');
  }
  if (base.includes('--')) fail('Timer name must not contain consecutive hyphens.');
  return base;
}
const DANGEROUS_COMMANDS = [
  { re: /\brm\s+((-[a-z]*[rf][a-z]*|--recursive|--force)\s+|--\s+)+(\/(\s|$|\*)|\/(home|etc|usr|var|boot|sys|proc|root)(\/|\s|$|\*)|~(\/|\s|$|\*)|\$HOME(\/|\s|$|\*)|\.(\/|\s|$))/i, why: 'recursive deletion of a root or home path' },
  { re: /\bmkfs(\.| )/i, why: 'formatting a filesystem' },
  { re: /\bdd\b[^|]*\bof=\/dev\//i, why: 'writing directly to a device' },
  { re: />\s*\/dev\/(sd|nvme|hd|vd)/i, why: 'writing directly to a disk device' },
  { re: /\b(shutdown|poweroff|reboot|halt)\b/i, why: 'shutting down or rebooting the computer' },
  { re: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i, why: 'downloading and immediately executing a script' },
  { re: /:\s*\(\s*\)\s*\{/, why: 'a fork bomb pattern' },
  { re: /\bchmod\s+(-[a-z]+\s+)*777\s+\//i, why: 'making system paths world-writable' },
];
function validateCronCommand(command) {
  if (typeof command !== 'string') fail('Command must be text.');
  const v = command.trim();
  if (!v) fail('Command is required.');
  if (v.length > 2000) fail('Command is too long (maximum 2000 characters).');
  if (/[\n\r\0]/.test(v)) fail('Command must be a single line. New lines would create extra crontab entries and are rejected.');
  if (/^\s*#/.test(v)) fail('Command must not start with #.');
  // cron rewrites an unescaped % into a newline and feeds the rest of
  // the line to the command as stdin, so "/bin/date +%Y" would not run
  // as written. Refuse it and name the escape instead of silently
  // scheduling a different command.
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\' && v[i + 1] === '%') { i++; continue; }
    if (v[i] === '%') {
      fail('Command contains an unescaped %. In a crontab, % starts a new line and the rest is sent to the command as input, so this would not run as written. Escape each literal percent as \\% (for example /bin/date +\\%Y).');
    }
  }
  for (const d of DANGEROUS_COMMANDS) {
    if (d.re.test(v)) fail(`Command rejected for safety: it looks like ${d.why}. CronForge will not schedule that.`);
  }
  return v;
}
/* systemd ExecStart is not a shell: require an absolute program path and reject
   shell metacharacters outright. */
function validateExecStart(execStart) {
  if (typeof execStart !== 'string') fail('Program must be text.');
  const v = execStart.trim();
  if (!v) fail('Program is required. Use an absolute path such as /usr/bin/rsync.');
  if (v.length > 1000) fail('Program line is too long (maximum 1000 characters).');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"*?%]/.test(v)) {
    fail('Program contains shell characters or a % systemd specifier. A systemd service does not run through a shell, so characters such as ; | & $ and quotes are rejected. Use an absolute program path with plain arguments.');
  }
  const first = v.split(/\s+/)[0];
  if (!first.startsWith('/')) fail('Program must be an absolute path, for example /usr/bin/rsync.');
  if (!/^\/[A-Za-z0-9._+\/-]+$/.test(first)) fail('Program path contains characters that are not allowed here.');
  if (/\/(sh|bash|zsh|dash)$/.test(first)) fail('Running a shell directly from a timer is rejected. Point the timer at the real program instead.');
  // Wrapper programs must not smuggle a shell/interpreter past that rule
  // (/usr/bin/env bash -c ..., /usr/bin/python3 -c ...).
  const tokens = v.split(/\s+/);
  const base = t => t.split('/').filter(Boolean).pop() || t;
  if (tokens.slice(1).some(t => /^(sh|bash|zsh|dash)$/.test(base(t)))) {
    fail('Running a shell through a wrapper program is rejected. Point the timer at the real program instead.');
  }
  if (/^(python[0-9.]*|perl|ruby|node|php)$/.test(base(first)) &&
      tokens.slice(1).some(t => /^-[ce]$/.test(t))) {
    fail('Inline interpreter code (-c/-e) is rejected. Point the timer at a script file instead.');
  }
  for (const d of DANGEROUS_COMMANDS) if (d.re.test(v)) fail(`Program rejected for safety: it looks like ${d.why}.`);
  return v.replace(/\s+/g, ' ');
}
function validateWorkingDirectory(dir) {
  if (dir == null || dir === '') return '';
  if (typeof dir !== 'string' || dir.length > 300) fail('Working folder is too long.');
  const v = dir.trim();
  if (!v.startsWith('/') && !v.startsWith('~/')) fail('Working folder must be an absolute path or start with ~/.');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"*?%]/.test(v.replace(/^~\//, '/'))) fail('Working folder contains characters that are not allowed here (including %, which systemd would expand as a specifier).');
  return v;
}

/* ---------- crontab text model ----------
   Lines are preserved verbatim unless they are the entry being changed.
   CronForge metadata lives in a comment directly above an entry:
     # CronForge name: Daily backup
   Disabled entries are commented with a marker so they can be re-enabled:
     # CronForge disabled: 30 2 * * * /usr/bin/...
*/
const NAME_PREFIX = '# CronForge name: ';
const DISABLED_PREFIX = '# CronForge disabled: ';

function splitCronLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return { kind: 'blank' };
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)) return { kind: 'env' };
  if (trimmed.startsWith('@')) {
    const m = trimmed.match(/^(@\w+)\s+(.+)$/);
    if (m && (ALIASES[m[1].toLowerCase()] || m[1].toLowerCase() === '@reboot')) {
      return { kind: 'entry', schedule: m[1].toLowerCase(), command: m[2].trim() };
    }
    return { kind: 'other' };
  }
  // Keep the command substring verbatim (internal spacing inside quotes
  // is part of the command); only the field separators are normalised.
  const m = trimmed.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/);
  if (m) {
    const schedule = m.slice(1, 6).join(' ');
    if (isValidCronExpression(schedule)) {
      return { kind: 'entry', schedule, command: m[6] };
    }
  }
  return { kind: 'other' };
}

function deriveName(command, schedule) {
  const first = (command || '').trim().split(/\s+/)[0] || 'Schedule';
  const base = first.split('/').filter(Boolean).pop() || 'Schedule';
  const clean = base.replace(/[^A-Za-z0-9 _.\-]/g, '').slice(0, 60) || 'Schedule';
  return schedule === '@reboot' ? `${clean} at startup` : clean;
}

function parseCrontab(text) {
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  // Drop a single trailing empty line caused by the final newline; serialization re-adds it.
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  const lines = rawLines.map((raw) => ({ raw }));
  const entries = [];
  // Lines that are neither entries nor plain comments/blanks (invalid
  // schedules such as */0, unknown @aliases, environment assignments).
  // They are preserved verbatim by every mutation, but they must be
  // disclosed: the list view cannot show them and a backup cannot
  // restore them, so silence would read as "everything is here".
  // Only the line number/kind/variable name are kept, never the raw
  // text, which may hold a secret in an assignment value.
  const otherLines = [];
  let pendingName = null, pendingNameLine = -1;
  lines.forEach((line, index) => {
    const raw = line.raw;
    if (raw.startsWith(NAME_PREFIX)) { pendingName = raw.slice(NAME_PREFIX.length).trim(); pendingNameLine = index; return; }
    let enabled = true, body = raw;
    if (raw.startsWith(DISABLED_PREFIX)) { enabled = false; body = raw.slice(DISABLED_PREFIX.length); }
    const parsed = splitCronLine(body);
    if (parsed.kind !== 'entry') {
      const trimmed = body.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const env = parsed.kind === 'env'
          ? trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/) : null;
        otherLines.push({ lineIndex: index, kind: parsed.kind,
          envName: env ? env[1] : '' });
      }
    }
    if (parsed.kind === 'entry') {
      let explanation = '', nextRun = null, valid = true;
      try {
        explanation = explainCron(parsed.schedule);
        nextRun = enabled ? nextCronRun(parsed.schedule) : nextCronRun(parsed.schedule);
      } catch { valid = false; }
      entries.push({
        id: `cron:${index}`, type: 'cron', lineIndex: index,
        nameLineIndex: pendingNameLine >= 0 && pendingNameLine === index - 1 ? pendingNameLine : -1,
        name: pendingName && pendingNameLine === index - 1 ? pendingName : deriveName(parsed.command, parsed.schedule),
        named: Boolean(pendingName && pendingNameLine === index - 1),
        schedule: parsed.schedule, command: parsed.command, enabled, valid,
        explanation, nextRun: nextRun ? nextRun.toISOString() : null, raw,
      });
    }
    pendingName = null; pendingNameLine = -1;
  });
  return { lines, entries, otherLines };
}

function cronEntryLines({ name, schedule, command, enabled }) {
  const out = [];
  if (name) out.push(NAME_PREFIX + name);
  const body = `${schedule} ${command}`;
  out.push(enabled === false ? DISABLED_PREFIX + body : body);
  return out;
}
function serializeLines(lines) {
  const raws = lines.map(l => (typeof l === 'string' ? l : l.raw));
  return raws.length ? raws.join('\n') + '\n' : '';
}

/* Apply a mutation to parsed crontab lines; returns new text. Pure. */
function applyCronMutation(text, mutation) {
  const { lines, entries } = parseCrontab(text);
  const raws = lines.map(l => l.raw);
  if (mutation.kind === 'create') {
    const entry = cronEntryLines(mutation.entry);
    if (raws.length && raws[raws.length - 1] !== '') raws.push('');
    raws.push(...entry);
    return serializeLines(raws);
  }
  const target = entries.find(e => e.lineIndex === mutation.lineIndex);
  if (!target) fail('That schedule no longer exists in your crontab. Refresh and try again.');
  if (mutation.expectedRaw && target.raw !== mutation.expectedRaw) {
    fail('Your crontab changed since this schedule was loaded. Refresh and try again; nothing was written.');
  }
  let start = target.nameLineIndex >= 0 ? target.nameLineIndex : target.lineIndex;
  // Contiguous CronForge name comments above the entry are its metadata:
  // leaving an orphan behind would silently rename the next entry.
  while (start > 0 && raws[start - 1].startsWith(NAME_PREFIX)) start--;
  const count = target.lineIndex - start + 1;
  if (mutation.kind === 'delete') {
    raws.splice(start, count);
  } else if (mutation.kind === 'toggle') {
    // Toggle only the marker on the exact original line: rebuilding it
    // from parsed fields collapsed spacing inside quoted commands.
    const body = target.enabled ? target.raw
      : target.raw.slice(DISABLED_PREFIX.length);
    raws.splice(target.lineIndex, 1,
      mutation.enabled ? body : DISABLED_PREFIX + body);
  } else if (mutation.kind === 'update') {
    raws.splice(start, count, ...cronEntryLines(mutation.entry));
  } else fail('Unknown crontab change.');
  // Unrelated lines, including blank-line runs anywhere in the file,
  // are preserved verbatim.
  return serializeLines(raws);
}

/* ---------- systemd user timer model ---------- */
function buildTimerUnit({ description, onCalendar, unitBase, persistent = true, randomizedDelaySec = 0 }) {
  const lines = ['[Unit]', `Description=${description || unitBase}`, '',
    '[Timer]', `OnCalendar=${onCalendar}`, 'Persistent=' + (persistent ? 'true' : 'false')];
  if (randomizedDelaySec > 0) lines.push(`RandomizedDelaySec=${randomizedDelaySec}`);
  lines.push(`Unit=${unitBase}.service`, '', '[Install]', 'WantedBy=timers.target', '');
  return lines.join('\n');
}
function buildServiceUnit({ description, execStart, workingDirectory = '' }) {
  const lines = ['[Unit]', `Description=${description || 'CronForge task'}`, '',
    '[Service]', 'Type=oneshot'];
  if (workingDirectory) lines.push(`WorkingDirectory=${workingDirectory}`);
  lines.push(`ExecStart=${execStart}`, '');
  return lines.join('\n');
}
function parseUnitFile(text) {
  const sections = {};
  let current = '';
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = line.match(/^\[([A-Za-z]+)\]$/);
    if (sec) { current = sec[1]; sections[current] = sections[current] || {}; continue; }
    const eq = line.indexOf('=');
    if (eq > 0 && current) {
      const key = line.slice(0, eq).trim(), value = line.slice(eq + 1).trim();
      if (sections[current][key] === undefined) sections[current][key] = value;
      else if (Array.isArray(sections[current][key])) sections[current][key].push(value);
      else sections[current][key] = [sections[current][key], value];
    }
  }
  return sections;
}
const ONCALENDAR_KEYWORDS = ['minutely','hourly','daily','weekly','monthly','quarterly','semiannually','annually','yearly'];
function validateOnCalendar(value) {
  if (typeof value !== 'string') fail('Timer schedule must be text.');
  const v = value.trim().replace(/\s+/g, ' ');
  if (!v) fail('Timer schedule is required, for example "daily" or "*-*-* 02:30:00".');
  if (v.length > 120) fail('Timer schedule is too long.');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"]/.test(v)) fail('Timer schedule contains characters that are not allowed here.');
  if (ONCALENDAR_KEYWORDS.includes(v.toLowerCase())) return v.toLowerCase();
  // Supported explicit forms (weekday list optional):
  //   [Mon..Sun[,..]] YYYY-MM-DD HH:MM[:SS]  with * and */n and ranges in date/time parts
  const re = /^((Mon|Tue|Wed|Thu|Fri|Sat|Sun)(\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(,(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?)*\s+)?(\*|\d{4})-(\*|\d{1,2})(\/\d{1,2})?-(\*|\d{1,2})(\/\d{1,2})?(\s+(\*|\d{1,2})(\/\d{1,2})?:(\*|\d{1,2})(\/\d{1,2})?(:(\*|\d{1,2})(\/\d{1,2})?)?)?$/;
  const timeOnly = /^(\*|\d{1,2})(\/\d{1,2})?:(\*|\d{1,2})(\/\d{1,2})?(:(\*|\d{1,2})(\/\d{1,2})?)?$/;
  if (!re.test(v) && !timeOnly.test(v)) {
    fail('Timer schedule is not in a form CronForge can verify. Use a keyword such as daily or weekly, or a form such as "*-*-* 02:30:00" or "Mon *-*-* 09:00:00".');
  }
  // Range-check every numeric part. The shape regex alone accepted
  // *-13-40, *-02-30, Fri..Mon and */0 steps, which systemd then refuses
  // at enable time — after the unit files were already written.
  for (const step of v.matchAll(/\/(\d{1,2})/g)) {
    if (Number(step[1]) < 1) fail('Timer schedule step must be at least 1 (for example */15, not */0).');
  }
  // A step larger than its component can never repeat inside it; the
  // shape regex alone accepted *:*/99, which no explanation/next-run
  // could then honour.
  const stepCaps = [[/(?:^|\s)(?:\*|\d{4})-(?:\*|\d{1,2})\/(\d{1,2})-/, 12, 'month'],
    [/(?:^|\s)(?:\*|\d{4})-(?:\*|\d{1,2})(?:\/\d{1,2})?-(?:\*|\d{1,2})\/(\d{1,2})(?:\s|$)/, 31, 'day'],
    [/(?:^|\s)(?:\*|\d{1,2})\/(\d{1,2}):/, 24, 'hour'],
    [/:(?:\*|\d{1,2})\/(\d{1,2})(?::|\s|$)/, 60, 'minute/second']];
  for (const [re, cap, label] of stepCaps) {
    const sm = v.match(re);
    if (sm && Number(sm[1]) > cap) fail(`Timer schedule ${label} step is too large (maximum ${cap}).`);
  }
  const dowOrder = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };
  for (const range of v.matchAll(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/g)) {
    if (dowOrder[range[2].toLowerCase()] < dowOrder[range[1].toLowerCase()]) {
      fail(`Timer weekday range "${range[0]}" runs backwards. Use a forward range such as Mon..Fri.`);
    }
  }
  const dateMatch = v.match(/(?:^|\s)(\*|\d{4})-(\*|\d{1,2})(?:\/\d{1,2})?-(\*|\d{1,2})(?:\/\d{1,2})?(?:\s|$)/);
  if (dateMatch) {
    const [, year, month, day] = dateMatch;
    if (year !== '*' && Number(year) < 1970) fail('Timer year is out of range.');
    if (month !== '*' && (Number(month) < 1 || Number(month) > 12)) {
      fail('Timer month is out of range. Months run 1-12.');
    }
    if (day !== '*' && (Number(day) < 1 || Number(day) > 31)) {
      fail('Timer day of month is out of range. Days run 1-31.');
    }
    // A fixed month/day that can never occur (February 30) is refused
    // here instead of being written as a timer that never runs.
    if (month !== '*' && day !== '*') {
      const maxDay = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Number(month) - 1];
      if (Number(day) > maxDay) {
        fail(`Timer date can never occur: month ${Number(month)} has at most ${maxDay} days.`);
      }
      if (year !== '*' && Number(month) === 2 && Number(day) === 29) {
        const y = Number(year);
        if (!((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0)) {
          fail(`Timer date can never occur: ${y} is not a leap year, so it has no February 29.`);
        }
      }
    }
  }
  const timeMatch = v.match(/(\*|\d{1,2})(?:\/\d{1,2})?:(\*|\d{1,2})(?:\/\d{1,2})?(?::(\*|\d{1,2})(?:\/\d{1,2})?)?\s*$/);
  if (timeMatch) {
    const [, hour, minute, second] = timeMatch;
    if (hour !== '*' && Number(hour) > 23) fail('Timer time is out of range. Hours run 0-23 and minutes 0-59.');
    if (minute !== '*' && Number(minute) > 59) fail('Timer time is out of range. Hours run 0-23 and minutes 0-59.');
    if (second && second !== '*' && Number(second) > 59) fail('Timer seconds are out of range (0-59).');
  }
  return v;
}
function explainOnCalendar(value) {
  const v = String(value || '').trim();
  const map = {
    minutely: 'Runs every minute.', hourly: 'Runs every hour, on the hour.',
    daily: 'Runs every day at 00:00.', weekly: 'Runs every Monday at 00:00.',
    monthly: 'Runs on day 1 of every month at 00:00.',
    quarterly: 'Runs on day 1 of January, April, July and October at 00:00.',
    semiannually: 'Runs on day 1 of January and July at 00:00.',
    annually: 'Runs on January 1 at 00:00.', yearly: 'Runs on January 1 at 00:00.',
  };
  if (map[v.toLowerCase()]) return map[v.toLowerCase()];
  const m = v.match(/^(?:((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(?:,(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))?)*)\s+)?\*-\*-(\*|\d{1,2})\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/i);
  // A hand-written invalid form (day 99, 25:99) must not be explained
  // as if it were a real schedule.
  if (m && (m[2] === '*' || (Number(m[2]) >= 1 && Number(m[2]) <= 31)) &&
      Number(m[3]) <= 23 && Number(m[4]) <= 59 &&
      (!m[5] || Number(m[5]) <= 59)) {
    const time = fmtTime(Number(m[3]), Number(m[4])) +
      (m[5] && Number(m[5]) ? `:${pad(Number(m[5]))}` : '');
    if (m[1]) {
      // Expand ranges/lists fully: Mon..Fri must not read as "every Monday".
      const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
      const days = [];
      for (const part of m[1].split(',')) {
        const [a, b] = part.split('..');
        const from = order.indexOf(a.toLowerCase());
        const to = b ? order.indexOf(b.toLowerCase()) : from;
        if (from < 0 || to < from) return `Runs on the systemd calendar schedule "${v}". systemd shows the exact next run.`;
        for (let i = from; i <= to; i++) {
          const label = DOW_LABEL[(i + 1) % 7];
          if (!days.includes(label)) days.push(label);
        }
      }
      const joined = days.length > 1
        ? `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}` : days[0];
      const dayNote = m[2] !== '*' ? `, when that is also day ${Number(m[2])} of the month` : '';
      return `Runs every ${joined} at ${time}${dayNote}.`;
    }
    if (m[2] !== '*') return `Runs on day ${Number(m[2])} of every month at ${time}.`;
    return `Runs every day at ${time}.`;
  }
  const stepForm = v.match(/^\*:(\d{1,2})\/(\d{1,2})(?::(\d{1,2}))?$/);
  if (stepForm && Number(stepForm[1]) <= 59 &&
      Number(stepForm[2]) >= 1 && Number(stepForm[2]) <= 60 &&
      (!stepForm[3] || Number(stepForm[3]) <= 59)) {
    return `Runs every ${Number(stepForm[2])} minutes, starting at minute ${Number(stepForm[1])}.`;
  }
  return `Runs on the systemd calendar schedule "${v}". systemd shows the exact next run.`;
}
/* Next run for the forms CronForge can compute exactly; otherwise null and the
   caller falls back to the value reported by systemd itself. */
function nextOnCalendarRun(value, from = new Date()) {
  const v = String(value || '').trim();
  const keywordCron = {
    minutely: '* * * * *', hourly: '0 * * * *', daily: '0 0 * * *',
    weekly: '0 0 * * 1', monthly: '0 0 1 * *', quarterly: '0 0 1 1,4,7,10 *',
    semiannually: '0 0 1 1,7 *', annually: '0 0 1 1 *', yearly: '0 0 1 1 *',
  };
  if (keywordCron[v.toLowerCase()]) return nextCronRun(keywordCron[v.toLowerCase()], from);
  const m = v.match(/^(?:((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(?:,(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))?)*)\s+)?\*-\*-(\*|\d{1,2})\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/i);
  if (m) {
    if (Number(m[3]) > 23 || Number(m[4]) > 59) return null;
    let dow = '*';
    if (m[1]) {
      const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
      const days = new Set();
      for (const part of m[1].split(',')) {
        const [a, b] = part.split('..');
        const from = order.indexOf(a.toLowerCase());
        const to = b ? order.indexOf(b.toLowerCase()) : from;
        if (from < 0 || to < from) return null;
        for (let i = from; i <= to; i++) days.add((i + 1) % 7);
      }
      dow = [...days].sort((a, b) => a - b).join(',');
    }
    const dom = m[2] === '*' ? '*' : String(Number(m[2]));
    // systemd requires both day rules to match; cron ORs them. Only translate
    // when at most one day rule is restricted, where both meanings agree.
    if (!(m[1] && m[2] !== '*')) {
      // Seconds are part of the schedule: shift the minute search back
      // by the seconds offset, then add it to the result.
      const sec = Number(m[5] || 0);
      if (sec > 59) return null;
      const base = nextCronRun(`${Number(m[4])} ${Number(m[3])} ${dom} * ${dow}`,
        new Date(from.getTime() - sec * 1000));
      return base ? new Date(base.getTime() + sec * 1000) : null;
    }
    return null;
  }
  const step = v.match(/^\*:(\d{1,2})\/(\d{1,2})(?::(\d{1,2}))?$/);
  // A hand-written invalid step (*/0, */99) must yield "unknown", never
  // throw into snapshot/explain paths that only asked for a next run.
  if (step && Number(step[1]) <= 59 && Number(step[2]) >= 1 && Number(step[2]) <= 60) {
    const sec = Number(step[3] || 0);
    if (sec > 59) return null;
    const base = nextCronRun(`${Number(step[1])}-59/${step[2]} * * * *`,
      new Date(from.getTime() - sec * 1000));
    return base ? new Date(base.getTime() + sec * 1000) : null;
  }
  return null;
}

/* Parse `systemctl --user list-timers --all --no-legend` output defensively. */
function parseListTimers(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const unitMatch = line.match(/([\w@.\-]+\.timer)\s+([\w@.\-]+\.service)\s*$/);
    if (!unitMatch) continue;
    rows.push({ timer: unitMatch[1], service: unitMatch[2], raw: line.trim() });
  }
  return rows;
}

/* Directives in a hand-written unit pair that CronForge's editor cannot
   represent. Editing/exporting such a timer would silently drop them
   (a second OnCalendar, Environment=, After=, a different Unit=...),
   so they are named and the edit/export is refused or skipped instead. */
function timerUnitExtras(timerText, serviceText, unitBase) {
  const extras = [];
  const known = {
    timer: { Unit: ['Description'], Timer: ['OnCalendar', 'Persistent', 'RandomizedDelaySec', 'Unit'],
      Install: ['WantedBy'] },
    service: { Unit: ['Description'], Service: ['Type', 'WorkingDirectory', 'ExecStart'] },
  };
  for (const [label, text] of [['timer', timerText], ['service', serviceText]]) {
    if (!text) continue;
    const sections = parseUnitFile(text);
    for (const [section, keys] of Object.entries(sections)) {
      for (const [key, value] of Object.entries(keys)) {
        if (!(known[label][section] || []).includes(key)) {
          extras.push(`${label} [${section}] ${key}=`);
        } else if (Array.isArray(value)) {
          extras.push(`${label} [${section}] repeated ${key}=`);
        }
      }
    }
  }
  const t = parseUnitFile(timerText || '');
  const s = parseUnitFile(serviceText || '');
  if (t.Timer && t.Timer.Unit && t.Timer.Unit !== `${unitBase}.service`) {
    extras.push(`timer activates ${t.Timer.Unit}, not ${unitBase}.service`);
  }
  if (t.Install && t.Install.WantedBy && t.Install.WantedBy !== 'timers.target') {
    extras.push(`timer [Install] WantedBy=${t.Install.WantedBy}`);
  }
  if (s.Service && s.Service.Type && s.Service.Type !== 'oneshot') {
    extras.push(`service [Service] Type=${s.Service.Type}`);
  }
  return extras;
}
function parseRandomizedDelaySec(value) {
  if (value == null || value === '') return 0;
  const m = String(value).trim().match(/^(\d+)(us|ms|s|sec|seconds?|min|minutes?|h|hr|hours?|d|days?|w|weeks?)?$/i);
  if (!m) return null;
  const mult = { us: 0, ms: 0, s: 1, sec: 1, second: 1, seconds: 1, min: 60,
    minute: 60, minutes: 60, h: 3600, hr: 3600, hour: 3600, hours: 3600,
    d: 86400, day: 86400, days: 86400, w: 604800, week: 604800, weeks: 604800 };
  const sec = Number(m[1]) * (m[2] ? mult[m[2].toLowerCase()] : 1);
  return Number.isSafeInteger(sec) && sec <= 7 * 86400 ? sec : null;
}
function validateRandomizedDelaySec(value) {
  if (value == null || value === '') return 0;
  const sec = typeof value === 'number' ? value : parseRandomizedDelaySec(value);
  if (!Number.isInteger(sec) || sec < 0 || sec > 7 * 86400) {
    fail('Randomized delay must be a whole number of seconds between 0 and 604800.');
  }
  return sec;
}

/* ---------- templates ---------- */
const TEMPLATES = [
  { id:'daily-backup', title:'Daily backup', type:'cron', name:'Daily backup',
    schedule:'30 2 * * *', onCalendar:'*-*-* 02:30:00',
    command:'/usr/bin/rsync -a --delete ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a --delete /home/USER/Documents/ /home/USER/Backups/Documents/',
    note:'Copies your Documents folder to a Backups folder every night at 02:30. Edit the paths to match your folders before saving.' },
  { id:'weekly-cleanup', title:'Weekly cleanup', type:'cron', name:'Weekly cleanup',
    schedule:'0 9 * * 0', onCalendar:'Sun *-*-* 09:00:00',
    command:'/usr/bin/find ~/.cache -type f -mtime +30 -delete',
    execStart:'/usr/bin/find /home/USER/.cache -type f -mtime +30 -delete',
    note:'Deletes cache files older than 30 days every Sunday at 09:00. Review the folder carefully before saving.' },
  { id:'hourly-check', title:'Hourly check', type:'cron', name:'Hourly disk check',
    schedule:'0 * * * *', onCalendar:'hourly',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    note:'Records free disk space once an hour. The cron version appends to a log file in your home folder.' },
  { id:'custom', title:'Custom schedule', type:'cron', name:'',
    schedule:'0 9 * * 1-5', onCalendar:'Mon..Fri *-*-* 09:00:00',
    command:'', execStart:'',
    note:'Start from a weekday 09:00 schedule and make it your own.' },
];

/* ---------- import / export ---------- */
function normalizeCronSchedule(schedule) {
  const v = String(schedule).trim().replace(/\s+/g, ' ');
  return v.startsWith('@') ? v.toLowerCase() : v;
}
/* Export only entries a later import can actually restore. A hand-written
   crontab/timer can hold entries CronForge validation refuses (a shell
   ExecStart with quotes, an uppercase unit name, a destructive command);
   exporting them verbatim made the whole backup unimportable. They are
   listed under `skipped` with the reason, never silently dropped, and
   the 500-per-kind import cap is applied the same honest way. */
function buildExport({ cronEntries, timers, cronOtherLines = [], exportedAt }) {
  const cron = [], timerList = [], skipped = [];
  for (const e of cronEntries) {
    try {
      parseCronExpression(e.schedule);
      const entry = { name: validateName(e.name || deriveName(e.command, e.schedule)),
        schedule: normalizeCronSchedule(e.schedule),
        command: validateCronCommand(e.command), enabled: e.enabled !== false };
      if (cron.length >= 500) throw new Error('over the 500-schedule backup limit');
      cron.push(entry);
    } catch (err) {
      skipped.push({ kind: 'cron', label: String(e.name || e.schedule || 'cron schedule').slice(0, 80),
        reason: String(err.message || err).slice(0, 200) });
    }
  }
  for (const t of timers) {
    try {
      if (t.extraDirectives && t.extraDirectives.length) {
        throw new Error(`unit files contain directives a backup cannot restore (${t.extraDirectives.join(', ')})`);
      }
      const entry = { unitBase: validateUnitBase(t.unitBase),
        description: validateDescription(t.description || ''),
        onCalendar: validateOnCalendar(t.onCalendar),
        execStart: validateExecStart(t.execStart),
        workingDirectory: validateWorkingDirectory(t.workingDirectory || ''),
        persistent: t.persistent === true,
        randomizedDelaySec: validateRandomizedDelaySec(t.randomizedDelaySec || 0),
        // Enabled state is part of the schedule: a disabled timer must
        // not come back enabled after a restore. Unknown stays unknown
        // (null) and import treats it as enable, disclosed in preview.
        enabled: t.enabled === true ? true : t.enabled === false ? false : null };
      if (timerList.length >= 500) throw new Error('over the 500-timer backup limit');
      timerList.push(entry);
    } catch (err) {
      skipped.push({ kind: 'timer', label: String(t.unitBase || t.name || 'timer').slice(0, 80),
        reason: String(err.message || err).slice(0, 200) });
    }
  }
  // Invalid/unrecognized crontab lines and environment assignments are
  // preserved in the crontab itself but cannot be restored from a
  // backup; list them (without their raw text) instead of omitting
  // them silently. Capped, with a summary entry for the remainder.
  const other = Array.isArray(cronOtherLines) ? cronOtherLines : [];
  for (const o of other.slice(0, 1000)) {
    skipped.push(o && o.kind === 'env'
      ? { kind: 'cron', label: `${String(o.envName || 'environment').slice(0, 40)}= assignment`,
          reason: 'environment assignments are not restored by a backup; set this line again in the crontab if the restored jobs need it' }
      : { kind: 'cron', label: `crontab line ${(Number(o && o.lineIndex) || 0) + 1}`,
          reason: 'line is not a schedule CronForge can restore (invalid or unrecognized), so it was left out of this backup' });
  }
  if (other.length > 1000) {
    skipped.push({ kind: 'cron', label: `${other.length - 1000} more crontab lines`,
      reason: 'further invalid, unrecognized or environment lines were left out of this backup' });
  }
  return {
    app: 'CronForge', version: 1, exportedAt: exportedAt || new Date().toISOString(),
    cron, timers: timerList, skipped,
  };
}
function parseImport(text) {
  if (typeof text !== 'string' || !text.trim()) fail('Import data is empty.');
  if (text.length > 2_000_000) fail('Import data is too large (maximum about 2 MB).');
  let data;
  try { data = JSON.parse(text); } catch { fail('Import data is not valid JSON. Export a backup from CronForge and import that file.'); }
  if (!data || data.app !== 'CronForge' || data.version !== 1) fail('This file is not a CronForge backup (app/version marker missing).');
  if (!Array.isArray(data.cron) || !Array.isArray(data.timers)) fail('Backup is missing its cron or timers list.');
  if (data.cron.length > 500 || data.timers.length > 500) fail('Backup contains too many schedules (maximum 500 of each).');
  const cron = data.cron.map((e, i) => {
    if (!e || typeof e !== 'object') fail(`Cron entry ${i + 1} in the backup is malformed.`);
    parseCronExpression(e.schedule);
    return { name: validateName(e.name || deriveName(e.command, e.schedule)),
      schedule: normalizeCronSchedule(e.schedule),
      command: validateCronCommand(e.command), enabled: e.enabled !== false };
  });
  const timers = data.timers.map((t, i) => {
    if (!t || typeof t !== 'object') fail(`Timer ${i + 1} in the backup is malformed.`);
    return { unitBase: validateUnitBase(t.unitBase), description: validateDescription(t.description),
      onCalendar: validateOnCalendar(t.onCalendar), execStart: validateExecStart(t.execStart),
      workingDirectory: validateWorkingDirectory(t.workingDirectory), persistent: t.persistent === true,
      randomizedDelaySec: validateRandomizedDelaySec(t.randomizedDelaySec),
      enabled: t.enabled === false ? false : t.enabled === true ? true : null };
  });
  const seen = new Set();
  for (const t of timers) { if (seen.has(t.unitBase)) fail(`Backup contains the timer "${t.unitBase}" twice.`); seen.add(t.unitBase); }
  // Entries the exporting copy could not make importable, carried through
  // so the import preview can disclose them instead of pretending the
  // backup held everything.
  const skipped = Array.isArray(data.skipped)
    ? data.skipped.slice(0, 1000).filter(s => s && typeof s === 'object')
      .map(s => ({ kind: String(s.kind || '').slice(0, 20),
        label: String(s.label || '').slice(0, 80),
        reason: String(s.reason || '').slice(0, 200) }))
    : [];
  return { cron, timers, skipped };
}

/* ---------- search / filter ---------- */
function filterSchedules(items, { query = '', type = 'all', status = 'all' } = {}) {
  const q = String(query).trim().toLowerCase();
  return items.filter(item => {
    if (type !== 'all' && item.type !== type) return false;
    if (status === 'enabled' && item.enabled !== true) return false;
    if (status === 'disabled' && item.enabled !== false) return false;
    if (!q) return true;
    const hay = [item.name, item.schedule, item.onCalendar, item.command, item.execStart,
      item.description, item.explanation, item.unitBase].filter(Boolean).join(' ').toLowerCase();
    return q.split(/\s+/).every(word => hay.includes(word));
  });
}

function formatDateTimeEnUS(iso) {
  if (!iso) return 'Not scheduled';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not scheduled';
  return new Intl.DateTimeFormat('en-US', { weekday:'short', month:'short', day:'numeric',
    hour:'2-digit', minute:'2-digit', hour12:false }).format(d);
}

module.exports = {
  ALIASES, TEMPLATES, NAME_PREFIX, DISABLED_PREFIX,
  parseCronExpression, isValidCronExpression, explainCron, nextCronRun,
  validateName, validateDescription, validateUnitBase, validateCronCommand,
  validateExecStart, validateWorkingDirectory,
  parseCrontab, applyCronMutation, cronEntryLines, serializeLines, deriveName, splitCronLine,
  buildTimerUnit, buildServiceUnit, parseUnitFile, validateOnCalendar,
  explainOnCalendar, nextOnCalendarRun, parseListTimers,
  buildExport, parseImport, filterSchedules, formatDateTimeEnUS, normalizeCronSchedule,
  timerUnitExtras, parseRandomizedDelaySec, validateRandomizedDelaySec,
};
