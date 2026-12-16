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
      if (step < 1 || step > spec.max + 1) fail(`Step out of range in ${spec.label} field: "${part}".`);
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
  return { text, values: [...values].sort((a,b)=>a-b), set: values, restricted };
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
  if (/^\*\/(\d+)$/.test(field.text)) return `every ${field.text.slice(2)} ${spec.label}s`;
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
  if (dom.restricted && dow.restricted) {
    // Standard cron OR semantics: either day condition can trigger the job.
    dayBits.push(`${describeField(dom, FIELDS[2])} or ${describeField(dow, FIELDS[4])} (cron runs when either day rule matches)`);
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
  for (let i = 0; i < 366 * 6; i++) {
    if (month.set.has(mon + 1)) {
      const domMatch = dom.set.has(date);
      const dowMatch = dow.set.has(weekday);
      let dayMatch;
      if (dom.restricted && dow.restricted) dayMatch = domMatch || dowMatch;
      else if (dom.restricted) dayMatch = domMatch;
      else if (dow.restricted) dayMatch = dowMatch;
      else dayMatch = true;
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
  if (/[\n\r\0;|&$`\\<>]/.test(desc)) fail('Description contains characters that are not allowed here.');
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
  { re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/(\s|$|\*)|\/(home|etc|usr|var|boot|sys|proc|root)(\/|\s|$|\*)|~(\/|\s|$|\*)|\$HOME(\/|\s|$|\*)|\.(\/|\s|$))/i, why: 'recursive deletion of a root or home path' },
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
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"*?]/.test(v)) {
    fail('Program contains shell characters. A systemd service does not run through a shell, so characters such as ; | & $ and quotes are rejected. Use an absolute program path with plain arguments.');
  }
  const first = v.split(/\s+/)[0];
  if (!first.startsWith('/')) fail('Program must be an absolute path, for example /usr/bin/rsync.');
  if (!/^\/[A-Za-z0-9._+\/-]+$/.test(first)) fail('Program path contains characters that are not allowed here.');
  if (/\/(sh|bash|zsh|dash)$/.test(first)) fail('Running a shell directly from a timer is rejected. Point the timer at the real program instead.');
  for (const d of DANGEROUS_COMMANDS) if (d.re.test(v)) fail(`Program rejected for safety: it looks like ${d.why}.`);
  return v.replace(/\s+/g, ' ');
}
function validateWorkingDirectory(dir) {
  if (dir == null || dir === '') return '';
  if (typeof dir !== 'string' || dir.length > 300) fail('Working folder is too long.');
  const v = dir.trim();
  if (!v.startsWith('/') && !v.startsWith('~/')) fail('Working folder must be an absolute path or start with ~/.');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#~'"*?]/.test(v.replace(/^~\//, '/'))) fail('Working folder contains characters that are not allowed here.');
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
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 6) {
    const schedule = parts.slice(0, 5).join(' ');
    if (isValidCronExpression(schedule)) {
      return { kind: 'entry', schedule, command: parts.slice(5).join(' ') };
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
  let pendingName = null, pendingNameLine = -1;
  lines.forEach((line, index) => {
    const raw = line.raw;
    if (raw.startsWith(NAME_PREFIX)) { pendingName = raw.slice(NAME_PREFIX.length).trim(); pendingNameLine = index; return; }
    let enabled = true, body = raw;
    if (raw.startsWith(DISABLED_PREFIX)) { enabled = false; body = raw.slice(DISABLED_PREFIX.length); }
    const parsed = splitCronLine(body);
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
  return { lines, entries };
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
  const start = target.nameLineIndex >= 0 ? target.nameLineIndex : target.lineIndex;
  const count = target.lineIndex - start + 1;
  if (mutation.kind === 'delete') {
    raws.splice(start, count);
  } else if (mutation.kind === 'update' || mutation.kind === 'toggle') {
    const entry = mutation.kind === 'toggle'
      ? { name: target.named ? target.name : '', schedule: target.schedule, command: target.command, enabled: mutation.enabled }
      : mutation.entry;
    raws.splice(start, count, ...cronEntryLines(entry));
  } else fail('Unknown crontab change.');
  // Collapse 3+ blank lines left behind by a deletion, but never touch other content.
  const cleaned = [];
  for (const r of raws) {
    if (r === '' && cleaned.length >= 2 && cleaned[cleaned.length-1] === '' && cleaned[cleaned.length-2] === '') continue;
    cleaned.push(r);
  }
  while (cleaned.length && cleaned[cleaned.length - 1] === '') cleaned.pop();
  return serializeLines(cleaned);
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
  const re = /^((Mon|Tue|Wed|Thu|Fri|Sat|Sun)(\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(,(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?)*\s+)?(\*|\d{4})\s*-\s*(\*|\d{1,2})(\/\d{1,2})?\s*-\s*(\*|\d{1,2})(\/\d{1,2})?(\s+(\*|\d{1,2})(\/\d{1,2})?:(\*|\d{1,2})(\/\d{1,2})?(:(\*|\d{1,2})(\/\d{1,2})?)?)?$/;
  const timeOnly = /^(\*|\d{1,2})(\/\d{1,2})?:(\*|\d{1,2})(\/\d{1,2})?(:(\*|\d{1,2})(\/\d{1,2})?)?$/;
  if (!re.test(v) && !timeOnly.test(v)) {
    fail('Timer schedule is not in a form CronForge can verify. Use a keyword such as daily or weekly, or a form such as "*-*-* 02:30:00" or "Mon *-*-* 09:00:00".');
  }
  // Range-check numeric time parts.
  const timeMatch = v.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*$/);
  if (timeMatch) {
    if (Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59 || (timeMatch[3] && Number(timeMatch[3]) > 59)) {
      fail('Timer time is out of range. Hours run 0-23 and minutes 0-59.');
    }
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
  const m = v.match(/^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z,.\s]*?)?\*-\*-(\*|\d{1,2})\s+(\d{1,2}):(\d{2})/i);
  if (m) {
    const time = fmtTime(Number(m[3]), Number(m[4]));
    if (m[1]) {
      const day = DOW_LABEL.find(d => d.toLowerCase().startsWith(m[1].toLowerCase()));
      return `Runs every ${day} at ${time}.`;
    }
    if (m[2] !== '*') return `Runs on day ${Number(m[2])} of every month at ${time}.`;
    return `Runs every day at ${time}.`;
  }
  if (/^\*:(\d{1,2})\/(\d{1,2})/.test(v)) {
    const mm = v.match(/^\*:(\d{1,2})\/(\d{1,2})/);
    return `Runs every ${mm[2]} minutes, starting at minute ${mm[1]}.`;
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
  const m = v.match(/^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+)?\*-\*-(\*|\d{1,2})\s+(\d{1,2}):(\d{1,2})(?::\d{1,2})?$/i);
  if (m) {
    const dow = m[1] ? DOW_NAMES[m[1].toLowerCase()] : '*';
    const dom = m[2] === '*' ? '*' : String(Number(m[2]));
    // systemd requires both day rules to match; cron ORs them. Only translate
    // when at most one day rule is restricted, where both meanings agree.
    if (!(m[1] && m[2] !== '*')) {
      return nextCronRun(`${Number(m[4])} ${Number(m[3])} ${dom} * ${dow}`, from);
    }
    return null;
  }
  const step = v.match(/^\*:(\d{1,2})\/(\d{1,2})(?::\d{1,2})?$/);
  if (step) return nextCronRun(`${step[1]}/${step[2]} * * * *`, from);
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
function buildExport({ cronEntries, timers, exportedAt }) {
  return {
    app: 'CronForge', version: 1, exportedAt: exportedAt || new Date().toISOString(),
    cron: cronEntries.map(e => ({ name:e.name, schedule:e.schedule, command:e.command, enabled:e.enabled !== false })),
    timers: timers.map(t => ({ unitBase:t.unitBase, description:t.description || '', onCalendar:t.onCalendar,
      execStart:t.execStart, workingDirectory:t.workingDirectory || '', persistent:t.persistent !== false })),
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
    return { name: validateName(e.name || deriveName(e.command, e.schedule)), schedule: String(e.schedule).trim(),
      command: validateCronCommand(e.command), enabled: e.enabled !== false };
  });
  const timers = data.timers.map((t, i) => {
    if (!t || typeof t !== 'object') fail(`Timer ${i + 1} in the backup is malformed.`);
    return { unitBase: validateUnitBase(t.unitBase), description: validateDescription(t.description),
      onCalendar: validateOnCalendar(t.onCalendar), execStart: validateExecStart(t.execStart),
      workingDirectory: validateWorkingDirectory(t.workingDirectory), persistent: t.persistent !== false };
  });
  const seen = new Set();
  for (const t of timers) { if (seen.has(t.unitBase)) fail(`Backup contains the timer "${t.unitBase}" twice.`); seen.add(t.unitBase); }
  return { cron, timers };
}

/* ---------- search / filter ---------- */
function filterSchedules(items, { query = '', type = 'all', status = 'all' } = {}) {
  const q = String(query).trim().toLowerCase();
  return items.filter(item => {
    if (type !== 'all' && item.type !== type) return false;
    if (status === 'enabled' && !item.enabled) return false;
    if (status === 'disabled' && item.enabled) return false;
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
  buildExport, parseImport, filterSchedules, formatDateTimeEnUS,
};
