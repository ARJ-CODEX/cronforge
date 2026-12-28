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
    const step = Number(field.text.slice(2));
    const unit = { minute: 'minutes', hour: 'hours', dayOfMonth: 'days',
      month: 'months', dayOfWeek: 'days of the week' }[spec.key] || `${spec.label}s`;
    // A step wider than the field (*/100 in minutes) matches only the
    // first value; "every 100 minutes" promised runs that never happen.
    // Fall through to the explicit value list for those.
    if (step <= spec.max - spec.min) {
      return step === 1 ? `every ${unit.replace(/s$/, '')}` : `every ${step} ${unit}`;
    }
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
  else if (minute.values.length === 1 && hour.text === '*') when = `at minute ${minute.values[0]} of every hour`;
  else if (minute.text === '*/1' && hour.text === '*') when = 'every minute';
  else if (/^\*\/(\d+)$/.test(minute.text) && hour.text === '*' &&
      Number(minute.text.slice(2)) <= 59) when = `every ${minute.text.slice(2)} minutes`;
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

/* Recursive-rm guard. The old single regex was bypassed by ordinary
   spellings: --no-preserve-root, ${HOME}, "$HOME", //, /., .., *,
   ~root and /./etc, while falsely blocking rm -rf ./build. Tokenise
   (quote-aware, flags may follow operands as GNU rm permutes them)
   and normalise each operand before deciding. */
function shellTokensForRm(command) {
  const tokens = [];
  let cur = '', has = false, quote = null;
  const flush = () => { if (has) tokens.push({ text: cur, op: false }); cur = ''; has = false; };
  const src = String(command);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote === "'") {
      if (ch === "'") quote = null; else cur += ch;
      has = true; continue;
    }
    if (quote === '"') {
      if (ch === '"') { quote = null; has = true; continue; }
      if (ch === '\\' && /[$`"\\]/.test(src[i + 1] || '')) { cur += src[++i]; has = true; continue; }
      if (ch === '`' || (ch === '$' && src[i + 1] === '(')) {
        flush(); tokens.push({ text: ch === '`' ? '`' : '$(', op: true });
        if (ch === '$') i++;
        continue;
      }
      cur += ch; has = true; continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < src.length) { cur += src[++i]; has = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    if (ch === '#' && !has) break; // comment to end of line
    // $IFS / ${IFS} is a word separator when unquoted: rm${IFS}-rf${IFS}/
    if (ch === '$' && (src.startsWith('IFS', i + 1) && !/[A-Za-z0-9_]/.test(src[i + 4] || '') ||
        src.startsWith('{IFS}', i + 1))) {
      flush(); i += src[i + 1] === '{' ? 5 : 3; continue;
    }
    if (ch === '$' && (src[i + 1] === "'" || src[i + 1] === '"')) continue; // $'...' / $"..."
    if (ch === '$' && src[i + 1] === '(') {
      flush(); tokens.push({ text: '$(', op: true }); i++; continue;
    }
    if (';&|()<>`'.includes(ch)) {
      flush();
      let op = ch;
      if (';&|'.includes(ch)) while (src[i + 1] && ';&|'.includes(src[i + 1])) op += src[++i];
      else if ('<>'.includes(ch)) {
        while (src[i + 1] && '<>'.includes(src[i + 1])) op += src[++i];
        if (src[i + 1] === '&') { op += src[++i]; while (/[0-9-]/.test(src[i + 1] || '')) op += src[++i]; }
      }
      tokens.push({ text: op, op: true });
      continue;
    }
    cur += ch; has = true;
  }
  flush();
  return tokens;
}
function expandBraceOperand(op) {
  const m = op.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/);
  if (!m) return [op];
  return m[2].split(',').flatMap(part => expandBraceOperand(m[1] + part + m[3]));
}
function isDangerousRm(command) {
  const tokens = shellTokensForRm(command);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].op || !/(^|\/)rm$/.test(tokens[i].text)) continue;
    let recursive = false, force = false, noPreserve = false, seenDashDash = false;
    const operands = [];
    for (let j = i + 1; j < tokens.length; j++) {
      const tok = tokens[j];
      if (tok.op) {
        if (/^[<>]/.test(tok.text)) { j++; continue; } // skip redirection target
        break;
      }
      const t = tok.text;
      if (!seenDashDash && t === '--') { seenDashDash = true; continue; }
      if (!seenDashDash && /^--(recursive|force|no-preserve-root)$/.test(t)) {
        if (t === '--recursive') recursive = true;
        if (t === '--force') force = true;
        if (t === '--no-preserve-root') noPreserve = true;
        continue;
      }
      if (!seenDashDash && /^-[a-zA-Z]+$/.test(t)) {
        if (/[rR]/.test(t)) recursive = true;
        if (/f/.test(t)) force = true;
        continue;
      }
      operands.push(t);
    }
    if (!recursive && !force && !noPreserve) continue;
    for (const rawOp of operands) for (let op of expandBraceOperand(rawOp)) {
      if (/^~[^/]*(\/|$)/.test(op)) return true;
      if (/^\$\{?HOME(\}|[^A-Za-z0-9_]|$)/.test(op)) return true;
      if (op === '*' || op === './*' || op === '.' || op === './') return true;
      if (/^\.\.(\/|$)/.test(op)) return true;
      if (op.startsWith('/')) {
        const norm = ('/' + op.split('/').filter(x => x && x !== '.')
          .reduce((acc, x) => { if (x === '..') acc.pop(); else acc.push(x); return acc; }, []).join('/'));
        if (norm === '/' || /^\/(home|etc|usr|var|boot|sys|proc|root|bin|sbin|lib|lib64|opt|srv|mnt|media)(\/|$)/.test(norm)) return true;
        if (/\/\*$/.test(op) && norm.split('/').length <= 2) return true;
      }
      if (/\/(home|etc|usr|var|boot|sys|proc|root)\/\.\.(\/|$)/.test(op)) return true;
    }
  }
  return false;
}
const DANGEROUS_COMMANDS = [
  { test: isDangerousRm, why: 'recursive deletion of a root or home path' },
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
  // 2400, not 2000: a lock/notify-wrapped command CronForge itself
  // wrote can reach 2400 characters, and it must stay exportable and
  // importable instead of being skipped by its own backup. The editor
  // still limits the unwrapped command it accepts to 2000.
  if (v.length > 2400) fail('Command is too long (maximum 2400 characters).');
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
    if (d.test ? d.test(v) : d.re.test(v)) fail(`Command rejected for safety: it looks like ${d.why}. CronForge will not schedule that.`);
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
  for (const d of DANGEROUS_COMMANDS) if (d.test ? d.test(v) : d.re.test(v)) fail(`Program rejected for safety: it looks like ${d.why}.`);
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

function parseCrontab(text, { detailLimit = Infinity } = {}) {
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
  const envEntries = [];
  let pendingName = null, pendingNameLine = -1;
  lines.forEach((line, index) => {
    const raw = line.raw;
    if (raw.startsWith(NAME_PREFIX)) { pendingName = raw.slice(NAME_PREFIX.length).trim(); pendingNameLine = index; return; }
    let enabled = true, body = raw;
    if (raw.startsWith(DISABLED_PREFIX)) { enabled = false; body = raw.slice(DISABLED_PREFIX.length); }
    const parsed = splitCronLine(body);
    if (parsed.kind === 'env' && enabled) {
      const envParsed = parseEnvAssignmentLine(body);
      if (envParsed) envEntries.push({ lineIndex: index, name: envParsed.name,
        value: envParsed.value, valid: envParsed.valid, reason: envParsed.reason || '', raw });
    }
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
      // Explanation/next-run detail is only computed for the entries a
      // caller will actually show: a crontab near the 2 MB read cap can
      // hold tens of thousands of never-occurring schedules, and
      // resolving every next run hung the snapshot for seconds. Lines,
      // counts and mutations still cover the whole crontab.
      if (entries.length < detailLimit) {
        try {
          explanation = explainCron(parsed.schedule);
          nextRun = nextCronRun(parsed.schedule);
        } catch { valid = false; }
      }
      const unwrapped = unwrapCronCommand(parsed.command);
      entries.push({
        id: `cron:${index}`, type: 'cron', lineIndex: index,
        nameLineIndex: pendingNameLine >= 0 && pendingNameLine === index - 1 ? pendingNameLine : -1,
        name: pendingName && pendingNameLine === index - 1 ? pendingName : deriveName(parsed.command, parsed.schedule),
        named: Boolean(pendingName && pendingNameLine === index - 1),
        schedule: parsed.schedule, command: parsed.command, enabled, valid,
        lock: unwrapped.lock, notify: unwrapped.notify,
        innerCommand: unwrapped.command,
        explanation, nextRun: nextRun ? nextRun.toISOString() : null, raw,
      });
    }
    pendingName = null; pendingNameLine = -1;
  });
  // An environment assignment only affects entries below it in the
  // crontab, so each one reports how many entries it actually reaches.
  for (const env of envEntries) {
    env.appliesTo = entries.filter(e => e.lineIndex > env.lineIndex).length;
    env.entriesBefore = entries.filter(e => e.lineIndex < env.lineIndex).length;
  }
  return { lines, entries, otherLines, envEntries };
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
  const { lines, entries } = parseCrontab(text, { detailLimit: 0 });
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
function buildServiceUnit({ description, execStart, workingDirectory = '',
  environment = [], notifyOnFailure = false, unitBase = '' }) {
  const lines = ['[Unit]', `Description=${description || 'CronForge task'}`];
  if (notifyOnFailure) {
    // OnFailure lives in [Unit] of the service. The shared template unit
    // cronforge-notify@.service turns a failure into a desktop
    // notification even while CronForge itself is closed.
    lines.push(`OnFailure=cronforge-notify@${validateUnitBase(unitBase)}.service`);
  }
  lines.push('', '[Service]', 'Type=oneshot');
  if (workingDirectory) lines.push(`WorkingDirectory=${workingDirectory}`);
  for (const e of validateEnvironmentList(environment)) {
    lines.push(`Environment="${e.name}=${e.value}"`);
  }
  lines.push(`ExecStart=${execStart}`, '');
  return lines.join('\n');
}
const NOTIFY_TEMPLATE_UNIT = 'cronforge-notify@.service';
function buildNotifyTemplateUnit() {
  return ['[Unit]', 'Description=CronForge failure notification', '',
    '[Service]', 'Type=oneshot',
    'ExecStart=/usr/bin/notify-send --urgency=critical "CronForge schedule failed" "Failed unit: %i. Open CronForge and check the Logs view."',
    ''].join('\n');
}
function parseUnitFile(text) {
  const sections = {};
  let current = '';
  // systemd joins a line ending in a backslash with the next line.
  // The old parser dropped continuation lines and any section whose
  // name was not plain letters ([X-Foo], [Timer ]), so timerUnitExtras
  // never saw those directives and an edit silently deleted them.
  const joined = String(text || '').replace(/\\\r?\n/g, ' ');
  for (const rawLine of joined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      current = sec[1].trim();
      sections[current] = sections[current] || {};
      continue;
    }
    const eq = line.indexOf('=');
    const key = eq > 0 ? line.slice(0, eq).trim() : line;
    const value = eq > 0 ? line.slice(eq + 1).trim() : '';
    sections[current] = sections[current] || {};
    if (sections[current][key] === undefined) sections[current][key] = value;
    else if (Array.isArray(sections[current][key])) sections[current][key].push(value);
    else sections[current][key] = [sections[current][key], value];
  }
  return sections;
}
const ONCALENDAR_KEYWORDS = ['minutely','hourly','daily','weekly','monthly','quarterly','semiannually','annually','yearly'];
/* One systemd calendar component as an exact value set: "*", a plain
   value, base/step, a range a..b, a range with step, or a comma list
   of those. systemd does NOT accept a star/step (verified against
   systemd-analyze: a star-step hour is invalid, "0/2" is the form),
   and a stepped base must satisfy base+step <= max ("23/2" hours is
   invalid, "21/2" is valid). Returns a sorted array, or null. */
function parseCalendarComponent(text, min, max) {
  if (typeof text !== 'string' || !text) return null;
  const values = new Set();
  for (const item of text.split(',')) {
    if (item === '*') { for (let v = min; v <= max; v++) values.add(v); continue; }
    const m = item.match(/^(\d{1,4})(?:\.\.(\d{1,4}))?(?:\/(\d{1,4}))?$/);
    if (!m) return null;
    const base = Number(m[1]);
    const step = m[3] === undefined ? 1 : Number(m[3]);
    if (step < 1) return null;
    if (m[2] !== undefined) {
      const hi = Number(m[2]);
      if (base < min || hi > max || hi < base) return null;
      for (let v = base; v <= hi; v += step) values.add(v);
    } else if (m[3] !== undefined) {
      if (base < min || base > max || base + step > max) return null;
      for (let v = base; v <= max; v += step) values.add(v);
    } else {
      if (base < min || base > max) return null;
      values.add(base);
    }
  }
  return values.size ? [...values].sort((a, b) => a - b) : null;
}
/* Last-day component: plain, list, range a..b[/step] ascending from the
   month end, or base/step descending toward the month end (~3/2 means
   3 and 1 days from the end; ~1/2 and ~2/2 are rejected by systemd
   because the next step would pass the month end). */
function parseFromEndComponent(text) {
  const values = new Set();
  for (const item of text.split(',')) {
    if (item === '*') { for (let v = 1; v <= 28; v++) values.add(v); continue; }
    const m = item.match(/^(\d{1,4})(?:\.\.(\d{1,4}))?(?:\/(\d{1,4}))?$/);
    if (!m) return null;
    const base = Number(m[1]);
    const step = m[3] === undefined ? 1 : Number(m[3]);
    if (step < 1 || base < 1 || base > 28) return null;
    if (m[2] !== undefined) {
      const hi = Number(m[2]);
      if (hi > 28 || hi < base) return null;
      for (let v = base; v <= hi; v += step) values.add(v);
    } else if (m[3] !== undefined) {
      if (base - step < 1) return null;
      for (let v = base; v >= 1; v -= step) values.add(v);
    } else values.add(base);
  }
  return values.size ? [...values].sort((a, b) => a - b) : null;
}
const WEEKDAY_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(?:,(Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:\.\.(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?)*$/i;
function parseWeekdays(text) {
  if (!WEEKDAY_RE.test(text)) return null;
  const order = ['mon','tue','wed','thu','fri','sat','sun'];
  const days = new Set();
  for (const part of text.split(',')) {
    const [a, b] = part.split('..');
    const from = order.indexOf(a.toLowerCase());
    const to = b ? order.indexOf(b.toLowerCase()) : from;
    if (from < 0 || to < from) return null;
    for (let i = from; i <= to; i++) days.add((i + 1) % 7);
  }
  return days;
}
/* Parse every OnCalendar form CronForge computes exactly:
   [weekday-list] [YYYY-MM-DD] [HH:MM[:SS]] with exact value sets in
   each component (lists, ranges, base/step). Anything else (a star/step
   systemd itself rejects, a timezone suffix, fractional seconds)
   returns null and the caller reports it honestly instead of
   inventing a schedule. Weekday AND date must both match. */
function parseOnCalendarParts(value) {
  const v = String(value || '').trim().replace(/\s+/g, ' ');
  if (!v || ONCALENDAR_KEYWORDS.includes(v.toLowerCase())) return null;
  const tokens = v.split(' ');
  if (tokens.length > 4) return null;
  let timeZone = null;
  if (tokens.length > 1 && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(tokens[tokens.length - 1]) ||
      tokens.length > 1 && /^(UTC|GMT)$/.test(tokens[tokens.length - 1])) {
    timeZone = tokens.pop();
    try { new Intl.DateTimeFormat('en', { timeZone }); } catch { return null; }
  }
  let weekdays = null, years = null, months = null, doms = null, domsFromEnd = null, fractionMs = 0;
  let hourText = '0', minuteText = '0', secondText = '0';
  let dateText = null, timeText = null;
  for (const token of tokens) {
    if (WEEKDAY_RE.test(token) && !weekdays && !dateText && !timeText) {
      weekdays = parseWeekdays(token);
      if (!weekdays) return null;
    } else if (/^[0-9*,./]+-[0-9*,./]+(?:-[0-9*,./]+|~[0-9,./]+)$/.test(token) && !dateText && !timeText) {
      dateText = token;
    } else if (/^[0-9*,./]+:[0-9*,./]+(?::[0-9*,./]+(?:\.\d+)?)?$/.test(token) && !timeText) {
      timeText = token;
    } else return null;
  }
  if (!weekdays && !dateText && !timeText) return null;
  if (dateText) {
    const tilde = dateText.indexOf('~');
    if (tilde >= 0) {
      const [y, mo] = dateText.slice(0, tilde).split('-');
      const tail = dateText.slice(tilde + 1);
      years = y === '*' ? null : parseCalendarComponent(y, 1970, 2199);
      months = parseCalendarComponent(mo, 1, 12);
      domsFromEnd = parseFromEndComponent(tail);
      if ((y !== '*' && !years) || !months || !domsFromEnd) return null;
    } else {
      const [y, mo, d] = dateText.split('-');
      years = y === '*' ? null : parseCalendarComponent(y, 1970, 2199);
      months = parseCalendarComponent(mo, 1, 12);
      doms = parseCalendarComponent(d, 1, 31);
      if ((y !== '*' && !years) || !months || !doms) return null;
    }
  }
  if (timeText) {
    const parts = timeText.split(':');
    hourText = parts[0]; minuteText = parts[1];
    const secParts = (parts[2] || '0').split('.');
    secondText = secParts[0];
    if (secParts[1]) fractionMs = Math.round(Number('0.' + secParts[1]) * 1000);
  }
  const hours = parseCalendarComponent(hourText, 0, 23);
  const minutes = parseCalendarComponent(minuteText, 0, 59);
  const seconds = parseCalendarComponent(secondText, 0, 59);
  if (!hours || !minutes || !seconds) return null;
  const times = [];
  for (const h of hours) for (const mi of minutes) for (const sec of seconds) {
    times.push(h * 3600 + mi * 60 + sec);
  }
  times.sort((a, b) => a - b);
  return { weekdays, years, months, doms, domsFromEnd, timeZone, fractionMs,
    dom: doms && doms.length === 1 ? doms[0] : null,
    hours, minutes, seconds, times, hourText, minuteText, secondText,
    dateText, timeText };
}
function calendarDatePossible(parts) {
  const months = parts.months || [1,2,3,4,5,6,7,8,9,10,11,12];
  const doms = parts.doms || [1];
  // A wildcard year must be checked over a full 400-year Gregorian
  // cycle: checking one fixed leap year (2028) falsely rejected real
  // dates such as Fri *-01-01 (2027) and Mon *-02-29 (2044), whose
  // weekday simply does not fall that way in 2028.
  const cycleYears = Array.from({ length: 400 }, (_, i) => 2000 + i);
  if (parts.domsFromEnd) {
    const years2 = parts.years || cycleYears;
    for (const y of years2) for (const mo of months) {
      const maxDay = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
        31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
      for (const back of parts.domsFromEnd) {
        const d = maxDay - back + 1;
        if (d < 1) continue;
        if (parts.weekdays && !parts.weekdays.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay())) continue;
        return true;
      }
    }
    return false;
  }
  const years = parts.years || cycleYears;
  for (const y of years) for (const mo of months) {
    const maxDay = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
      31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
    for (const d of doms) {
      if (d > maxDay) continue;
      if (parts.weekdays &&
          !parts.weekdays.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay())) continue;
      return true;
    }
  }
  return false;
}
function validateOnCalendar(value) {
  if (typeof value !== 'string') fail('Timer schedule must be text.');
  const v = value.trim().replace(/\s+/g, ' ');
  if (!v) fail('Timer schedule is required, for example "daily" or "*-*-* 02:30:00".');
  if (v.length > 120) fail('Timer schedule is too long.');
  if (/[\n\r\0;|&$`\\<>(){}[\]!#'"+]/.test(v)) fail('Timer schedule contains characters that are not allowed here.');
  if (ONCALENDAR_KEYWORDS.includes(v.toLowerCase())) return v.toLowerCase();
  const kwTz = v.match(/^(\w+)\s+(\S+)$/);
  if (kwTz && ONCALENDAR_KEYWORDS.includes(kwTz[1].toLowerCase())) {
    try { new Intl.DateTimeFormat('en', { timeZone: kwTz[2] }); }
    catch { fail(`Timer schedule timezone "${kwTz[2]}" is not a timezone systemd knows.`); }
    return kwTz[1].toLowerCase() + ' ' + kwTz[2];
  }
  if (v.includes('*/')) {
    fail('Timer schedule step needs an explicit starting value: systemd rejects "*/2" here. Write the first value instead, for example "0/2" for every two hours from 00:00, or "1/2" for odd days of the month.');
  }
  const yearToken = v.match(/(?:^|\s)(\d{4})(?:\.\.(\d{4}))?(?:\/(\d+))?-/);
  if (yearToken && (Number(yearToken[1]) > 2199 || Number(yearToken[2] || 0) > 2199 ||
      (yearToken[3] && Number(yearToken[1]) + Number(yearToken[3]) > 2199))) {
    fail('Timer schedule year is beyond 2199: systemd calendar years end at 2199, so systemd would refuse this timer.');
  }
  const parts = parseOnCalendarParts(v);
  if (!parts) {
    fail('Timer schedule is not in a form CronForge can verify. Use a keyword such as daily or weekly, or a form such as "*-*-* 02:30:00", "Mon *-*-* 09:00:00", "*-*-1,15 02:00:00" or "*-*-* 09..17:00:00". A stepped value needs base+step inside its range, for example "21/2" hours, not "23/2".');
  }
  if (!calendarDatePossible(parts)) {
    fail('Timer date can never occur: no day matches that year/month/day/weekday combination (for example February 30, or February 29 in a non-leap year).');
  }
  // Normalise weekday capitalisation the way systemd does.
  return v.replace(/\b(mon|tue|wed|thu|fri|sat|sun)\b/gi,
    w => w[0].toUpperCase() + w.slice(1).toLowerCase());
}
function explainOnCalendar(value) {
  const v = String(value || '').trim();
  if (!v) return 'No calendar schedule is set in this timer file, so systemd has no calendar time to run it.';
  const map = {
    minutely: 'Runs every minute.', hourly: 'Runs every hour, on the hour.',
    daily: 'Runs every day at 00:00.', weekly: 'Runs every Monday at 00:00.',
    monthly: 'Runs on day 1 of every month at 00:00.',
    quarterly: 'Runs on day 1 of January, April, July and October at 00:00.',
    semiannually: 'Runs on day 1 of January and July at 00:00.',
    annually: 'Runs on January 1 at 00:00.', yearly: 'Runs on January 1 at 00:00.',
  };
  if (map[v.toLowerCase()]) return map[v.toLowerCase()];
  const kwTz = v.match(/^(\w+)\s+(\S+)$/);
  if (kwTz && map[kwTz[1].toLowerCase()]) return map[kwTz[1].toLowerCase()] + ` Times are in the ${kwTz[2]} timezone.`;
  if (v.includes('*/')) {
    return `The schedule "${v}" is not valid systemd calendar syntax (a step needs an explicit starting value such as 0/2, not */2), so systemd will refuse this timer. Edit it to a valid schedule.`;
  }
  const parts = parseOnCalendarParts(v);
  if (parts) {
    if (!calendarDatePossible(parts)) {
      return `The schedule "${v}" can never occur (no day matches that year/month/day/weekday combination, for example February 29 in a non-leap year), so systemd will never run this timer. Edit it to a date that exists.`;
    }
    const dayBits = [];
    if (parts.weekdays) {
      const days = [...parts.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
        .map(d => DOW_LABEL[d]);
      dayBits.push(`every ${days.length > 1
        ? `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}` : days[0]}`);
    }
    if (parts.domsFromEnd) {
      dayBits.push(parts.domsFromEnd.map(b => b === 1 ? 'on the last day of the month' : `${b - 1} day(s) before the last day of the month`).join(', '));
    }
    if (parts.doms && parts.doms.length < 31) {
      const list = parts.doms.length > 12 ? `${parts.doms.slice(0, 12).join(', ')} and ${parts.doms.length - 12} more days` : parts.doms.join(', ');
      dayBits.push(parts.weekdays
        ? `when that is also day ${list} of the month`
        : `on day ${list} of every month`);
    }
    if (parts.months && parts.months.length < 12) {
      dayBits.push(`in ${parts.months.map(m => MONTH_LABEL[m - 1]).join(', ')}`);
    }
    if (parts.years) dayBits.push(parts.years.length > 12 ? `in ${parts.years[0]}, ${parts.years[1]}, ... (${parts.years.length} years)` : `in ${parts.years.join(', ')}`);
    if (!dayBits.length) dayBits.push('every day');
    const dayText = dayBits.join(', ') + (parts.timeZone ? ` (${parts.timeZone} time)` : '');
    if (parts.times.length === 1) {
      const t = parts.times[0];
      const time = fmtTime(Math.floor(t / 3600), Math.floor(t / 60) % 60) +
        (t % 60 ? `:${pad(t % 60)}` : '');
      return `Runs ${dayText} at ${time}.`;
    }
    const hourText = parts.hours.length === 24 ? ''
      : ` during hour${parts.hours.length > 1 ? 's' : ''} ${parts.hours.length > 12
        ? `${parts.hours[0]} to ${parts.hours[parts.hours.length - 1]}`
        : parts.hours.join(', ')}`;
    const minuteStep = parts.minuteText.match(/^(\d{1,2})\/(\d{1,2})$/);
    if (minuteStep && parts.seconds.length === 1 &&
        60 % Number(minuteStep[2]) === 0) {
      return `Runs ${dayText}, every ${Number(minuteStep[2])} minutes${hourText}, starting at minute ${Number(minuteStep[1])}` +
        (parts.seconds[0] ? ` and ${parts.seconds[0]} seconds` : '') + '.';
    }
    if (parts.minutes.length === 1 && parts.seconds.length === 1) {
      return `Runs ${dayText}, ${parts.hours.length === 24 ? 'every hour' : 'each listed hour'} at minute ${parts.minutes[0]}${hourText}` +
        (parts.seconds[0] ? ` and ${parts.seconds[0]} seconds` : '') + '.';
    }
    if (parts.minutes.length === 60 && parts.seconds.length === 1) {
      return `Runs ${dayText}, every minute${hourText}` +
        (parts.seconds[0] ? ` at ${parts.seconds[0]} seconds` : '') + '.';
    }
    const secondStep = parts.secondText.match(/^(\d{1,2})\/(\d{1,2})$/);
    if (parts.minutes.length === 60 && secondStep && 60 % Number(secondStep[2]) === 0) {
      return `Runs ${dayText}, every ${Number(secondStep[2])} seconds${hourText}.`;
    }
    if (parts.minutes.length === 60 && parts.seconds.length === 60) {
      return `Runs ${dayText}, every second${hourText}.`;
    }
    if (parts.times.length <= 12) {
      const list = parts.times.map(t => fmtTime(Math.floor(t / 3600), Math.floor(t / 60) % 60) +
        (t % 60 ? `:${pad(t % 60)}` : '')).join(', ');
      return `Runs ${dayText} at ${list}.`;
    }
    return `Runs ${dayText}, ${parts.times.length} times a day${hourText} on the systemd calendar schedule "${v}".`;
  }
  return `Runs on the systemd calendar schedule "${v}". systemd shows the exact next run.`;
}
/* Next run for the forms CronForge can compute exactly; otherwise null and the
   caller falls back to the value reported by systemd itself. Candidate
   years/months/days come from the exact value sets, so a stepped or
   listed month/day (1/2, 1,15, 1..7) resolves exactly. */
const _tzFormatters = new Map();
function tzFormatter(timeZone) {
  if (!_tzFormatters.has(timeZone)) {
    _tzFormatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  return _tzFormatters.get(timeZone);
}
function tzOffsetMs(instantMs, timeZone) {
  const parts = tzFormatter(timeZone).formatToParts(new Date(instantMs));
  const get = t => Number(parts.find(p => p.type === t).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'),
    get('hour') % 24, get('minute'), get('second')) - Math.floor(instantMs / 1000) * 1000;
}
/* Offset segments covering one wall date in a zone, cached per
   date+zone. Converting each run with Intl (the old wallTimeInZone
   loop) blocked the calendar for ~0.7s on a dense DST-transition
   day and also mapped a nonexistent spring-forward time onto the
   hour before the gap and an ambiguous fall-back time onto its
   second occurrence — systemd skips the nonexistent time entirely
   and elapses the ambiguous one at its first occurrence. With
   segments, conversion is arithmetic: a wall time is valid under a
   segment only if the resulting instant lies inside that segment;
   no valid segment means the wall time never occurs (null), two
   means ambiguous and the earlier instant wins. */
const _tzDaySegments = new Map();
function tzDaySegments(dateUtcMs, timeZone) {
  const key = timeZone + '|' + dateUtcMs;
  if (_tzDaySegments.has(key)) return _tzDaySegments.get(key);
  const start = dateUtcMs - 20 * 3600000, end = dateUtcMs + 44 * 3600000;
  const sample = [];
  for (let t = start; t <= end; t += 6 * 3600000) sample.push([t, tzOffsetMs(t, timeZone)]);
  let segments;
  if (sample.every(([, o]) => o === sample[0][1])) {
    segments = [{ from: start, to: end, offset: sample[0][1] }];
  } else {
    segments = [];
    let segFrom = start, segOffset = tzOffsetMs(start, timeZone);
    for (let t = start + 3600000; t <= end; t += 3600000) {
      const o = tzOffsetMs(t, timeZone);
      if (o === segOffset) continue;
      let lo = t - 3600000, hi = t; // transition in (lo, hi], second precision
      while (hi - lo > 1000) {
        const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
        if (tzOffsetMs(mid, timeZone) === segOffset) lo = mid; else hi = mid;
      }
      segments.push({ from: segFrom, to: hi, offset: segOffset });
      segFrom = hi; segOffset = tzOffsetMs(hi, timeZone);
    }
    segments.push({ from: segFrom, to: end, offset: segOffset });
  }
  if (_tzDaySegments.size > 5000) _tzDaySegments.clear();
  _tzDaySegments.set(key, segments);
  return segments;
}
function wallTimeInZone(year, month, day, hour, minute, second, ms, timeZone) {
  const dateUtc = Date.UTC(year, month - 1, day);
  const wallMs = dateUtc + ((hour * 60 + minute) * 60 + second) * 1000 + ms;
  let best = null;
  for (const seg of tzDaySegments(dateUtc, timeZone)) {
    const instant = wallMs - seg.offset;
    if (instant >= seg.from && instant < seg.to && (best === null || instant < best)) best = instant;
  }
  return best === null ? null : new Date(best);
}
function nextOnCalendarRun(value, from = new Date()) {
  const v = String(value || '').trim();
  const keywordCron = {
    minutely: '* * * * *', hourly: '0 * * * *', daily: '0 0 * * *',
    weekly: '0 0 * * 1', monthly: '0 0 1 * *', quarterly: '0 0 1 1,4,7,10 *',
    semiannually: '0 0 1 1,7 *', annually: '0 0 1 1 *', yearly: '0 0 1 1 *',
  };
  if (keywordCron[v.toLowerCase()]) return nextCronRun(keywordCron[v.toLowerCase()], from);
  const kwTz = v.match(/^(\w+)\s+(\S+)$/);
  if (kwTz && keywordCron[kwTz[1].toLowerCase()]) {
    const equiv = { minutely: '*-*-* *:*:00', hourly: '*-*-* *:00:00', daily: '*-*-* 00:00:00',
      weekly: 'Mon *-*-* 00:00:00', monthly: '*-*-1 00:00:00',
      quarterly: '*-1,4,7,10-1 00:00:00', semiannually: '*-1,7-1 00:00:00',
      annually: '*-1-1 00:00:00', yearly: '*-1-1 00:00:00' }[kwTz[1].toLowerCase()];
    return nextOnCalendarRun(equiv + ' ' + kwTz[2], from);
  }
  const parts = parseOnCalendarParts(v);
  if (!parts) return null;
  // Wildcard years search a full 400-year Gregorian cycle: the next
  // Mon *-02-29 can be 40 years away across a non-leap century, so a
  // 13-year horizon falsely reported no next run for a real schedule.
  const years = parts.years
    ? parts.years.filter(y => y >= from.getFullYear())
    : Array.from({ length: 401 }, (_, i) => from.getFullYear() + i);
  const months = parts.months || [1,2,3,4,5,6,7,8,9,10,11,12];
  for (const year of years) {
    for (const month of months) {
      if (year === from.getFullYear() && month < from.getMonth() + 1) continue;
      const maxDay = [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28,
        31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
      const doms = (parts.domsFromEnd
        ? parts.domsFromEnd.map(b => maxDay - b + 1)
        : parts.doms || Array.from({ length: maxDay }, (_, i) => i + 1))
        .filter(d => d >= 1 && d <= maxDay).sort((a, b) => a - b);
      for (const dom of doms) {
        if (parts.weekdays &&
            !parts.weekdays.has(new Date(Date.UTC(year, month - 1, dom)).getUTCDay())) continue;
        // Skip whole past dates and binary-search today's times: a
        // dense per-second schedule otherwise rescans up to 86,400
        // times per candidate date (quadratic freeze in the calendar,
        // which asks for the next run again after every run).
        const dateUtc = Date.UTC(year, month - 1, dom);
        if (!parts.timeZone && dateUtc < Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) continue;
        if (parts.timeZone && dateUtc < from.getTime() - 2 * 86400000) continue;
        let startIdx = 0;
        if (dateUtc <= from.getTime() + 2 * 86400000) {
          const approx = parts.timeZone
            ? ((from.getTime() + tzOffsetMs(from.getTime(), parts.timeZone) - dateUtc) / 1000) - 7200
            : ((from.getTime() - dateUtc) / 1000) - 2 * 86400;
          let lo = 0, hi = parts.times.length;
          while (lo < hi) { const mid = (lo + hi) >> 1;
            if (parts.times[mid] < approx) lo = mid + 1; else hi = mid; }
          startIdx = lo;
        }
        const candidateTimes = dateUtc > from.getTime() + 2 * 86400000
          ? parts.times.slice(0, 1) : parts.times.slice(startIdx);
        for (const t of candidateTimes) {
          const run = parts.timeZone
            ? wallTimeInZone(year, month, dom, Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60, parts.fractionMs || 0, parts.timeZone)
            : new Date(year, month - 1, dom,
              Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60, parts.fractionMs || 0);
          if (run && run.getTime() > from.getTime()) return run;
        }
      }
    }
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
    service: { Unit: ['Description', 'OnFailure'], Service: ['Type', 'WorkingDirectory', 'ExecStart', 'Environment'] },
  };
  for (const [label, text] of [['timer', timerText], ['service', serviceText]]) {
    if (!text) continue;
    const sections = parseUnitFile(text);
    for (const [section, keys] of Object.entries(sections)) {
      for (const [key, value] of Object.entries(keys)) {
        if (!(known[label][section] || []).includes(key)) {
          extras.push(`${label} [${section}] ${key}=`);
        } else if (Array.isArray(value) &&
            !(label === 'service' && section === 'Service' && key === 'Environment')) {
          // Repeated Environment= lines are the normal systemd form and
          // are represented; any other repeated key is not.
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
  if (s.Unit && s.Unit.OnFailure && !Array.isArray(s.Unit.OnFailure) &&
      s.Unit.OnFailure !== `cronforge-notify@${unitBase}.service`) {
    extras.push(`service [Unit] OnFailure=${s.Unit.OnFailure}`);
  }
  if (serviceText && !parseServiceEnvironment(serviceText).valid) {
    extras.push('service [Service] Environment= values CronForge cannot represent');
  }
  // A compound or sub-second delay ("1h 30min" is representable, but
  // "500ms" is not a whole number of seconds) and an invalid
  // Persistent= value must not be silently rewritten to 0/false by
  // an edit that never showed them.
  if (t.Timer && t.Timer.RandomizedDelaySec !== undefined &&
      !Array.isArray(t.Timer.RandomizedDelaySec) &&
      parseRandomizedDelaySec(t.Timer.RandomizedDelaySec) === null) {
    extras.push(`timer [Timer] RandomizedDelaySec=${t.Timer.RandomizedDelaySec}`);
  }
  if (t.Timer && t.Timer.Persistent !== undefined &&
      !Array.isArray(t.Timer.Persistent) &&
      !['true', 'yes', 'on', '1', 'false', 'no', 'off', '0']
        .includes(String(t.Timer.Persistent).trim().toLowerCase())) {
    extras.push(`timer [Timer] Persistent=${t.Timer.Persistent}`);
  }
  return extras;
}
function parseRandomizedDelaySec(value) {
  if (value == null || value === '') return 0;
  // systemd timespans can be compound ("1h 30min", "2min 30s"); the
  // single-token parser read those as 0, so merely saving the timer
  // silently dropped the delay. A total that is not a whole number
  // of seconds (500ms) returns null so editing is refused instead.
  const text = String(value).trim();
  const mult = { us: 1e-6, ms: 1e-3, s: 1, sec: 1, second: 1, seconds: 1,
    min: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hour: 3600,
    hours: 3600, d: 86400, day: 86400, days: 86400, w: 604800,
    week: 604800, weeks: 604800 };
  const tokenRe = /(\d+(?:\.\d+)?)\s*(us|ms|s|sec|seconds?|min|minutes?|h|hr|hours?|d|days?|w|weeks?)?/gi;
  let sec = 0, consumed = 0, tokens = 0;
  for (const m of text.matchAll(tokenRe)) {
    if (!m[0]) continue;
    if (m.index !== consumed && text.slice(consumed, m.index).trim() !== '') return null;
    // A bare number is only valid as the whole value (seconds).
    if (!m[2] && text.trim() !== m[0].trim()) return null;
    sec += Number(m[1]) * (m[2] ? mult[m[2].toLowerCase()] : 1);
    consumed = m.index + m[0].length;
    tokens++;
  }
  if (!tokens || text.slice(consumed).trim() !== '') return null;
  const rounded = Math.round(sec);
  return Math.abs(sec - rounded) < 1e-9 && rounded <= 7 * 86400
    ? rounded : null;
}
function validateRandomizedDelaySec(value) {
  if (value == null || value === '') return 0;
  const sec = typeof value === 'number' ? value : parseRandomizedDelaySec(value);
  if (!Number.isInteger(sec) || sec < 0 || sec > 7 * 86400) {
    fail('Randomized delay must be a whole number of seconds between 0 and 604800.');
  }
  return sec;
}


/* ---------- environment assignments (crontab + systemd) ---------- */
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/* Names safe to carry in a JSON backup: paths, locale, timezone and the
   failure-mail address. Anything else (a token, a password) stays in the
   crontab only and is listed as skipped in exports, never copied out. */
const EXPORTABLE_ENV_NAMES = ['PATH', 'SHELL', 'HOME', 'MAILTO', 'LANG', 'LC_ALL',
  'TZ', 'CRON_TZ', 'USER', 'LOGNAME'];
function validateEnvName(name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name.trim())) {
    fail('Environment name must start with a letter or underscore and use only letters, numbers and underscores (maximum 64 characters).');
  }
  return name.trim();
}
function validateEnvValue(name, value) {
  if (typeof value !== 'string') fail(`Value for ${name} must be text.`);
  const v = value.trim();
  if (v.length > 1000) fail(`Value for ${name} is too long (maximum 1000 characters).`);
  if (/[\n\r\0]/.test(v)) fail(`Value for ${name} must be a single line.`);
  if (v.includes('%')) fail(`Value for ${name} must not contain %. Cron and systemd would expand it instead of using it literally.`);
  if (/[$`\\"']/.test(v)) fail(`Value for ${name} must not contain $, backticks, backslashes or quotes. CronForge writes plain values only, so nothing is expanded or reinterpreted.`);
  if (v && !/^[A-Za-z0-9_@:.,\/\-+=~ ]+$/.test(v)) {
    fail(`Value for ${name} contains characters CronForge does not write into environment assignments. Use letters, numbers and @ : . , / - + = ~ or spaces.`);
  }
  if (name === 'PATH' && v) {
    for (const entry of v.split(':')) {
      if (!entry) fail('PATH must not contain an empty entry (a leading, trailing or doubled colon means the current folder, which is unsafe for scheduled jobs).');
      if (!entry.startsWith('/')) fail(`PATH entry "${entry}" is not an absolute folder. Scheduled jobs need absolute PATH entries such as /usr/bin.`);
    }
  }
  if ((name === 'SHELL' || name === 'HOME') && v && !v.startsWith('/')) {
    fail(`${name} must be an absolute path.`);
  }
  if (name === 'MAILTO' && v && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v.replace('%', ''))) {
    fail('MAILTO must be empty (no failure mail) or one email address.');
  }
  return v;
}
function serializeEnvAssignment(name, value) {
  const n = validateEnvName(name);
  const v = validateEnvValue(n, value);
  if (v === '') return `${n}=""`;
  return v.includes(' ') ? `${n}="${v}"` : `${n}=${v}`;
}
function parseEnvAssignmentLine(raw) {
  const m = String(raw || '').trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (!m) return null;
  let value = m[2].trim();
  if (value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
       (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1);
  }
  try {
    return { name: m[1], value: validateEnvValue(m[1], value), valid: true };
  } catch (e) {
    return { name: m[1], value: value.slice(0, 1000), valid: false, reason: e.message };
  }
}
/* Create/update/delete one crontab environment assignment. New assignments
   go at the very top so they reach every entry below them; updates keep
   their position, because moving a line would silently change which jobs
   it affects. Pure: returns the new crontab text. */
function applyEnvMutation(text, mutation) {
  const { lines, envEntries } = parseCrontab(text, { detailLimit: 0 });
  const raws = lines.map(l => l.raw);
  if (mutation.kind === 'create') {
    const name = validateEnvName(mutation.name);
    if (envEntries.some(e => e.name === name)) {
      fail(`${name} is already set in your crontab. Edit that assignment instead of adding a second one; with two, only the later one would win for the jobs below it.`);
    }
    raws.unshift(serializeEnvAssignment(name, mutation.value));
    return serializeLines(raws);
  }
  const target = envEntries.find(e => e.lineIndex === mutation.lineIndex);
  if (!target) fail('That environment assignment no longer exists in your crontab. Refresh and try again.');
  if (mutation.expectedRaw && target.raw !== mutation.expectedRaw) {
    fail('Your crontab changed since this assignment was loaded. Refresh and try again; nothing was written.');
  }
  if (mutation.kind === 'delete') {
    raws.splice(target.lineIndex, 1);
  } else if (mutation.kind === 'update') {
    const name = validateEnvName(mutation.name);
    if (envEntries.some(e => e.name === name && e.lineIndex !== target.lineIndex)) {
      fail(`${name} is already set elsewhere in your crontab. Delete or rename that assignment first.`);
    }
    raws.splice(target.lineIndex, 1, serializeEnvAssignment(name, mutation.value));
  } else fail('Unknown environment change.');
  return serializeLines(raws);
}
function validateEnvironmentList(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) fail('Environment must be a list of NAME=value assignments.');
  if (list.length > 32) fail('Too many environment assignments (maximum 32).');
  const seen = new Set();
  return list.map(item => {
    let name, value;
    if (typeof item === 'string') {
      const parsed = parseEnvAssignmentLine(item);
      if (!parsed) fail(`Environment assignment "${String(item).slice(0, 60)}" is not in NAME=value form.`);
      if (!parsed.valid) fail(parsed.reason);
      name = parsed.name; value = parsed.value;
    } else if (item && typeof item === 'object') {
      name = validateEnvName(item.name);
      value = validateEnvValue(name, item.value == null ? '' : item.value);
    } else fail('Environment assignment is malformed.');
    if (seen.has(name)) fail(`Environment assignment ${name} is listed twice. Keep one value per name.`);
    seen.add(name);
    return { name, value };
  });
}
function parseEnvironmentText(text) {
  if (text == null || String(text).trim() === '') return [];
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return validateEnvironmentList(lines);
}
/* Read Environment= from a service unit. Repeated lines accumulate; an
   empty Environment= resets the list, matching systemd. Values CronForge
   cannot represent (specifiers, quotes inside, duplicates) are reported
   invalid so editing is refused instead of silently dropping them. */
function parseServiceEnvironment(serviceText) {
  const sections = parseUnitFile(serviceText || '');
  const raw = sections.Service && sections.Service.Environment;
  if (raw === undefined) return { list: [], valid: true };
  const values = Array.isArray(raw) ? raw : [raw];
  let list = [];
  try {
    for (const value of values) {
      if (String(value).trim() === '') { list = []; continue; }
      const tokens = String(value).match(/"([^"]*)"|(\S+)/g) || [];
      for (const token of tokens) {
        const clean = token.startsWith('"') && token.endsWith('"')
          ? token.slice(1, -1) : token;
        const parsed = parseEnvAssignmentLine(clean);
        if (!parsed || !parsed.valid) {
          return { list: [], valid: false,
            reason: parsed ? parsed.reason : `Environment value "${clean.slice(0, 60)}" is not NAME=value.` };
        }
        list = list.filter(e => e.name !== parsed.name);
        list.push({ name: parsed.name, value: parsed.value });
      }
    }
    return { list: validateEnvironmentList(list), valid: true };
  } catch (e) {
    return { list: [], valid: false, reason: e.message };
  }
}

/* ---------- overlap lock + failure notification wrappers (cron) ----------
   Cron has no built-in "do not overlap" or "notify on failure", so the
   command itself carries them, visibly, in the exact preview:
   - lock:   /usr/bin/flock -n "$HOME/.cronforge-<slug>.lock" -c '<cmd>'
     A second start while the first still runs exits at once instead of
     running the job twice. The lock file lives in the home folder, not
     a shared temporary folder another account could pre-plant.
   - notify: ( <cmd> ); __cronforge_rc=$?; if [ $__cronforge_rc -ne 0 ];
     then <notify-send with the session bus>; exit $__cronforge_rc; fi
     The subshell keeps `exit N` inside the job, the captured code is
     re-exited unchanged (the old `|| { ...; exit 1; }` form flattened
     every failure to 1), and notify-send is pointed at the user's
     session bus under /run/user/<uid>/bus when cron's minimal
     environment has no DBUS_SESSION_BUS_ADDRESS/XDG_RUNTIME_DIR —
     without that, notify-send under cron cannot reach the desktop
     notification daemon and the alert silently never appears.
   Notify sits inside the lock, so a skipped overlapping start never
   raises a false failure notification. */
function lockSlug(name) {
  const slug = String(name || 'schedule').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return slug || 'schedule';
}
/* Scan a shell command for a real # comment and for unfinished
   quoting/expansion. A # only starts a comment at the beginning of a
   word in a command context: inside single/double/ANSI-C quotes,
   ${...} and $((...)) it is literal or an operator, while inside
   $(...) and backticks (including inside double quotes) a fresh
   command context starts, so a # there really is a comment and would
   eat the closing delimiter and the one-line wrapper after it.
   The old scanner tracked only plain quotes, so it missed
   echo $'a\'b' # note (the escaped quote desynchronised it) and
   echo "$(echo hi # note)", and falsely refused ${x:-a # b}. */
function scanShellCommand(command, depth = 0) {
  let comment = false;
  let backtickIncomplete = depth > 32;
  // Backticks are extracted, not stack-tracked: the matching close is
  // the first unescaped backtick (a plain backtick inside inner quotes
  // closes it in bash too), and the inner command is rescanned after
  // removing the backslash before $ ` \ " ' exactly as the outer
  // level does. That makes nesting work at any depth: \` in the
  // source becomes a plain backtick in the rescanned inner command,
  // \\\` becomes \`, and so on. The old stack pushed a new frame
  // for every \`, so a valid nested substitution never closed and
  // was falsely refused as unfinished, and \" never closed its
  // quote either.
  const consumeBacktick = start => {
    for (let j = start + 1; j < command.length; j++) {
      if (command[j] === '\\') { j++; continue; }
      if (command[j] === '`') {
        const inner = command.slice(start + 1, j)
          .replace(/\\([$`\\"'])/g, '$1');
        const sub = scanShellCommand(inner, depth + 1);
        if (sub.comment) comment = true;
        if (sub.incomplete) backtickIncomplete = true;
        return j;
      }
    }
    backtickIncomplete = true;
    return command.length;
  };
  // Stack frames: cmd (wordStart, paren depth for subshells),
  // subst $( ), param ${ }, arith $(( )), sq, dq, ansi.
  const stack = [{ type: 'cmd', wordStart: true, paren: 0 }];
  const top = () => stack[stack.length - 1];
  for (let i = 0; i < command.length; i++) {
    const c = command[i], next = command[i + 1] || '';
    const frame = top();
    if (frame.type === 'sq') { if (c === "'") stack.pop(); continue; }
    if (frame.type === 'ansi') {
      if (c === '\\') i++;
      else if (c === "'") stack.pop();
      continue;
    }
    if (frame.type === 'dq') {
      if (c === '\\' && /[$`"\\]/.test(next)) { i++; continue; }
      if (c === '"') { stack.pop(); continue; }
      if (c === '`') { i = consumeBacktick(i); continue; }
      if (c === '$' && next === '(') {
        if (command[i + 2] === '(') { stack.push({ type: 'arith', depth: 2 }); i += 2; }
        else { stack.push({ type: 'subst', wordStart: true, paren: 0 }); i++; }
        continue;
      }
      if (c === '$' && next === '{') { stack.push({ type: 'param', depth: 1 }); i++; continue; }
      continue;
    }
    if (frame.type === 'param') {
      if (c === '\\') { i++; continue; }
      if (c === "'") { stack.push({ type: 'sq' }); continue; }
      if (c === '"') { stack.push({ type: 'dq' }); continue; }
      if (c === '$' && next === '{') { frame.depth++; i++; continue; }
      if (c === '$' && next === '(') {
        if (command[i + 2] === '(') { stack.push({ type: 'arith', depth: 2 }); i += 2; }
        else { stack.push({ type: 'subst', wordStart: true, paren: 0 }); i++; }
        continue;
      }
      if (c === '`') { i = consumeBacktick(i); continue; }
      if (c === '{') frame.depth++;
      else if (c === '}') { frame.depth--; if (frame.depth === 0) stack.pop(); }
      continue;
    }
    if (frame.type === 'arith') {
      // Nested expansions inside $((...)) start fresh contexts: a #
      // comment inside $(( $(echo hi # note) + 1 )) eats the closing
      // delimiters in bash, so it must be seen here too. The old
      // frame only counted parentheses and missed it entirely.
      if (c === '`') { i = consumeBacktick(i); continue; }
      if (c === "'") { stack.push({ type: 'sq' }); continue; }
      if (c === '"') { stack.push({ type: 'dq' }); continue; }
      if (c === '$' && next === '(') {
        if (command[i + 2] === '(') { stack.push({ type: 'arith', depth: 2 }); i += 2; }
        else { stack.push({ type: 'subst', wordStart: true, paren: 0 }); i++; }
        continue;
      }
      if (c === '$' && next === '{') { stack.push({ type: 'param', depth: 1 }); i++; continue; }
      if (c === '(') frame.depth++;
      else if (c === ')') { frame.depth--; if (frame.depth === 0) stack.pop(); }
      continue;
    }
    // Command contexts: cmd, subst.
    if (c === '#' && frame.wordStart) { comment = true; break; }
    if (c === '$' && next === "'") { stack.push({ type: 'ansi' }); i++; frame.wordStart = false; continue; }
    if (c === "'") { stack.push({ type: 'sq' }); frame.wordStart = false; continue; }
    if (c === '"') { stack.push({ type: 'dq' }); frame.wordStart = false; continue; }
    if (c === '`') {
      i = consumeBacktick(i); frame.wordStart = false; continue;
    }
    if (c === '$' && next === '(') {
      if (command[i + 2] === '(') { stack.push({ type: 'arith', depth: 2 }); i += 2; }
      else { stack.push({ type: 'subst', wordStart: true, paren: 0 }); i++; }
      frame.wordStart = false; continue;
    }
    if (c === '$' && next === '{') {
      stack.push({ type: 'param', depth: 1 }); i++; frame.wordStart = false; continue;
    }
    if (c === '(') { frame.paren = (frame.paren || 0) + 1; frame.wordStart = true; continue; }
    if (c === ')') {
      if (frame.type === 'subst' && !frame.paren) { stack.pop(); continue; }
      frame.paren = Math.max(0, (frame.paren || 0) - 1);
      frame.wordStart = true; continue;
    }
    if (/[\s;&|<>]/.test(c)) { frame.wordStart = true; continue; }
    if ((c === '{' || c === '}' || c === '!') && frame.wordStart) {
      frame.wordStart = true; continue;
    }
    frame.wordStart = false;
  }
  const trailing = command.match(/\\+$/);
  return { comment, incomplete: backtickIncomplete || stack.length > 1 ||
    Boolean(trailing && trailing[0].length % 2 === 1) };
}
function hasShellComment(command) { return scanShellCommand(command).comment; }
function wrapCronCommand(command, { name = 'Schedule', lock = false, notify = false } = {}) {
  const inner = validateCronCommand(command);
  if (!lock && !notify) return inner;
  const scan = scanShellCommand(inner);
  if (scan.comment) {
    fail('This command contains a # comment, so a lock/notification wrapper would be commented out and never run. Remove the comment from the command, then enable the wrapper.');
  }
  if (scan.incomplete) {
    fail('This command has an unfinished quote or expansion (for example an unclosed quote, $(...) or ${...}), so it cannot be wrapped safely. Finish the command first, then enable the wrapper.');
  }
  if (/\\\s*$/.test(inner)) {
    fail('This command ends with a backslash, so it cannot be wrapped safely. Remove the trailing backslash first.');
  }
  if (/(\&\&|\|\||\|)\s*$/.test(inner)) {
    fail('This command ends with an operator (&&, || or |) waiting for another command, so it cannot be wrapped safely. Finish the command first.');
  }
  if (/^exec\s/.test(inner)) {
    fail('This command starts with exec, which replaces the shell, so a failure notification wrapper would never run. Remove exec and let the command run normally.');
  }
  if (/(^|[^&])&\s*$/.test(inner)) {
    fail('This command ends with & and backgrounds itself, so a lock would be released immediately and a failure notification would never fire. Remove the trailing & and let cron wait for the job.');
  }
  let out = inner;
  if (notify) {
    const label = validateName(name).replace(/'/g, '');
    out = `( ${out} ); __cronforge_rc=$?; if [ $__cronforge_rc -ne 0 ]; then ` +
      `DBUS_SESSION_BUS_ADDRESS=\${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(/usr/bin/id -u)/bus} ` +
      `XDG_RUNTIME_DIR=\${XDG_RUNTIME_DIR:-/run/user/$(/usr/bin/id -u)} ` +
      `/usr/bin/notify-send --urgency=critical 'CronForge schedule failed' ` +
      `'${label} failed. Open CronForge to review.'; exit $__cronforge_rc; fi`;
  }
  if (lock) {
    const escaped = out.replace(/'/g, "'\\''");
    out = `/usr/bin/flock -n "$HOME/.cronforge-${lockSlug(name)}.lock" -c '${escaped}'`;
  }
  if (out.length > 2400) {
    fail('This command is too long to wrap with a lock/notification (maximum 2400 characters wrapped). Shorten the command or move it into a script file.');
  }
  return out;
}
function unwrapCronCommand(command) {
  let out = String(command || '');
  let lock = false, notify = false, lockFile = '';
  const lockMatch = out.match(/^\/usr\/bin\/flock -n "\$HOME\/(\.cronforge-[a-z0-9-]+\.lock)" -c '((?:[^']|'\\'')*)'$/);
  if (lockMatch) {
    lock = true; lockFile = lockMatch[1];
    out = lockMatch[2].replace(/'\\''/g, "'");
  }
  const notifyMatch = out.match(/^\( (.*) \); __cronforge_rc=\$\?; if \[ \$__cronforge_rc -ne 0 \]; then .*\/usr\/bin\/notify-send --urgency=critical 'CronForge schedule failed' '[^']*'; exit \$__cronforge_rc; fi$/)
    // Legacy 1.0.6 wrapper, still recognised so existing jobs keep
    // their notify switch (and gain the fixed wrapper on next save).
    || out.match(/^\( (.*) \) \|\| \{ \/usr\/bin\/notify-send --urgency=critical 'CronForge schedule failed' '[^']*'; exit 1; \}$/);
  if (notifyMatch) { notify = true; out = notifyMatch[1]; }
  return { command: out, lock, notify, lockFile };
}

/* ---------- previous run, run windows, calendar + health analysis ---------- */
function prevCronRun(expr, from = new Date()) {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  if (parsed.reboot) return null;
  const [minute, hour, dom, month, dow] = parsed.fields;
  const start = new Date(from.getTime());
  start.setSeconds(0, 0);
  if (start.getTime() >= from.getTime()) start.setMinutes(start.getMinutes() - 1);
  const times = [];
  for (const h of hour.values) for (const m of minute.values) times.push(h * 60 + m);
  times.sort((a, b) => b - a);
  let year = start.getFullYear(), mon = start.getMonth(), date = start.getDate();
  let weekday = start.getDay();
  const daysInMonth = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
  for (let i = 0; i < 366 * 12; i++) {
    if (month.set.has(mon + 1)) {
      const domMatch = dom.set.has(date);
      const dowMatch = dow.set.has(weekday);
      const dayMatch = (dom.star || dow.star)
        ? (domMatch && dowMatch) : (domMatch || dowMatch);
      if (dayMatch) {
        const latest = i === 0 ? start.getHours() * 60 + start.getMinutes() : 1439;
        for (const t of times) {
          if (t > latest) continue;
          return new Date(year, mon, date, Math.floor(t / 60), t % 60, 0, 0);
        }
      }
    }
    date--; weekday = (weekday + 6) % 7;
    if (date < 1) { mon--; if (mon < 0) { mon = 11; year--; } date = daysInMonth(year, mon); }
  }
  return null;
}
/* Every cron run in (from, to], capped. Day-granular like nextCronRun so
   a minutely schedule over 30 days stays cheap and honest about its cap. */
function cronRunsBetween(expr, from, to, cap = 1500) {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  if (parsed.reboot) return { runs: [], truncated: false, reboot: true };
  const [minute, hour, dom, month, dow] = parsed.fields;
  const times = [];
  for (const h of hour.values) for (const m of minute.values) times.push(h * 60 + m);
  times.sort((a, b) => a - b);
  const runs = [];
  const daysInMonth = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m];
  let year = from.getFullYear(), mon = from.getMonth(), date = from.getDate();
  let weekday = from.getDay();
  const maxDays = Math.ceil((to.getTime() - from.getTime()) / 86400000) + 2;
  for (let i = 0; i < maxDays; i++) {
    if (month.set.has(mon + 1)) {
      const domMatch = dom.set.has(date);
      const dowMatch = dow.set.has(weekday);
      const dayMatch = (dom.star || dow.star)
        ? (domMatch && dowMatch) : (domMatch || dowMatch);
      if (dayMatch) {
        for (const t of times) {
          const run = new Date(year, mon, date, Math.floor(t / 60), t % 60, 0, 0);
          if (run.getTime() <= from.getTime()) continue;
          if (run.getTime() > to.getTime()) return { runs, truncated: false, reboot: false };
          if (runs.length >= cap) return { runs, truncated: true, reboot: false };
          runs.push(run);
        }
      }
    }
    date++; weekday = (weekday + 1) % 7;
    if (date > daysInMonth(year, mon)) { date = 1; mon++; if (mon > 11) { mon = 0; year++; } }
  }
  return { runs, truncated: false, reboot: false };
}
function timerRunsBetween(onCalendar, from, to, cap = 1500) {
  // Direct date/time generation, capped. The old loop called
  // nextOnCalendarRun again after every run, and each call reparsed
  // the schedule and rescanned the day's times from midnight, so a
  // dense per-second timer froze the calendar for seconds
  // (quadratic in the run cap).
  const v = String(onCalendar || '').trim();
  const equiv = { minutely: '*-*-* *:*:00', hourly: '*-*-* *:00:00',
    daily: '*-*-* 00:00:00', weekly: 'Mon *-*-* 00:00:00',
    monthly: '*-*-1 00:00:00', quarterly: '*-1,4,7,10-1 00:00:00',
    semiannually: '*-1,7-1 00:00:00', annually: '*-1-1 00:00:00',
    yearly: '*-1-1 00:00:00' };
  let text = v;
  if (equiv[v.toLowerCase()]) text = equiv[v.toLowerCase()];
  else {
    const kwTz = v.match(/^(\w+)\s+(\S+)$/);
    if (kwTz && equiv[kwTz[1].toLowerCase()]) text = equiv[kwTz[1].toLowerCase()] + ' ' + kwTz[2];
  }
  const parts = parseOnCalendarParts(text);
  if (!parts) return { runs: [], truncated: false, unknown: true };
  const runs = [];
  const years = parts.years
    ? parts.years.filter(y => y >= from.getFullYear() - 1 && y <= to.getFullYear() + 1)
    : Array.from({ length: to.getFullYear() - from.getFullYear() + 3 },
        (_, i) => from.getFullYear() - 1 + i);
  const months = parts.months || [1,2,3,4,5,6,7,8,9,10,11,12];
  for (const year of years) for (const month of months) {
    const maxDay = [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28,
      31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    const doms = (parts.domsFromEnd
      ? parts.domsFromEnd.map(b => maxDay - b + 1)
      : parts.doms || Array.from({ length: maxDay }, (_, i) => i + 1))
      .filter(d => d >= 1 && d <= maxDay).sort((a, b) => a - b);
    for (const dom of doms) {
      const dateUtc = Date.UTC(year, month - 1, dom);
      if (dateUtc < from.getTime() - 2 * 86400000) continue;
      if (dateUtc > to.getTime() + 2 * 86400000) continue;
      if (parts.weekdays &&
          !parts.weekdays.has(new Date(dateUtc).getUTCDay())) continue;
      // Segment conversion (cached per date+zone), never Intl per
      // run: a dense per-second timer on a DST-transition day
      // otherwise blocks the calendar converting up to 86,400 wall
      // times. Binary-search the first time that can fall after
      // `from` so a window starting late in a dense day is not
      // scanned from midnight either.
      const convert = t => parts.timeZone
        ? wallTimeInZone(year, month, dom, Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60, parts.fractionMs || 0, parts.timeZone)
        : new Date(year, month - 1, dom,
          Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60, parts.fractionMs || 0);
      let startIdx = 0;
      if (dateUtc < from.getTime() + 2 * 86400000) {
        // Approximate wall-clock position of `from` on this date,
        // minus a 3-hour buffer for a DST offset change between
        // `from` and the run. (Binary-searching converted runs is
        // unsafe here: nonexistent spring-forward times convert to
        // null in the middle of the day, breaking monotonicity and
        // skipping valid runs before the gap.)
        const approxWallSec = parts.timeZone
          ? (from.getTime() + tzOffsetMs(from.getTime(), parts.timeZone) - dateUtc) / 1000
          : (from.getTime() - new Date(year, month - 1, dom).getTime()) / 1000;
        let lo = 0, hi = parts.times.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (parts.times[mid] < approxWallSec - 3 * 3600) lo = mid + 1; else hi = mid;
        }
        startIdx = lo;
      }
      for (let ti = startIdx; ti < parts.times.length; ti++) {
        const run = convert(parts.times[ti]);
        if (!run || run.getTime() <= from.getTime()) continue;
        if (run.getTime() > to.getTime()) {
          if (!parts.timeZone && dateUtc > to.getTime()) return { runs, truncated: false, unknown: false };
          continue;
        }
        if (runs.length >= cap) return { runs, truncated: true, unknown: false };
        runs.push(run);
      }
    }
  }
  runs.sort((a, b) => a - b);
  return { runs, truncated: false, unknown: runs.length === 0 &&
    !calendarDatePossible(parts) };
}
function scheduleIntervalSec(item, from) {
  try {
    let first = null, second = null;
    if (item.type === 'cron') {
      first = nextCronRun(item.schedule, from);
      if (first) second = nextCronRun(item.schedule, first);
    } else {
      first = nextOnCalendarRun(item.onCalendar, from);
      if (first) second = nextOnCalendarRun(item.onCalendar, first);
    }
    if (first && second) return Math.round((second - first) / 1000);
  } catch { /* invalid schedule: health reports it separately */ }
  return null;
}
function parseSystemctlShow(text) {
  const blocks = [];
  let current = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) { if (current) { blocks.push(current); current = null; } continue; }
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    if (!current) current = {};
    current[line.slice(0, eq)] = line.slice(eq + 1);
  }
  if (current) blocks.push(current);
  return blocks;
}

const HEALTH_DEDUCTION = { error: 15, warning: 6, info: 1 };
function analyzeSchedules(items, { from = new Date(), days = 30, cronEnv = [],
  notifySendAvailable = null, flockAvailable = null,
  notifyTemplateState = null, incomplete = null } = {}) {
  // Schedules the caller could not include (beyond the listing caps,
  // external timers): the calendar/health set is incomplete, and that
  // must be disclosed instead of a clean-looking score over a subset.
  const incompleteCount = incomplete
    ? (Number(incomplete.cronTruncated) || 0) +
      (Number(incomplete.timersTruncated) || 0) +
      (Number(incomplete.external) || 0)
    : 0;
  const windowDays = Math.min(62, Math.max(1, Math.floor(days) || 30));
  // The window is the remainder of today plus the next windowDays-1
  // calendar days, so every counted run falls inside one of the day
  // buckets shown. A rolling from+30d window spilled runs into a
  // 31st calendar date that had no bucket: totalRuns and the day
  // grid disagreed and that date's collisions had no day card.
  const to = new Date(from.getFullYear(), from.getMonth(),
    from.getDate() + windowDays, 0, 0, -1); // local, DST-safe
  const issues = [];
  const add = (severity, item, code, message, fix) => issues.push({
    severity, code, message, fix: fix || '',
    itemId: item ? (item.id || '') : '', name: item ? (item.name || '') : 'Environment',
    type: item ? (item.type || '') : 'env',
  });
  const list = Array.isArray(items) ? items : [];

  /* Calendar first: collision participation feeds health advice. */
  const MAX_CALENDAR_ITEMS = 200;
  const minuteMap = new Map();
  const dayBuckets = [];
  const dayIndex = new Map();
  for (let i = 0; i < windowDays; i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const bucket = { date: key, runCount: 0, collisionMinutes: 0, samples: [] };
    dayBuckets.push(bucket); dayIndex.set(key, bucket);
  }
  let considered = 0, skippedDisabled = 0, skippedUnknown = 0, skippedOverCap = 0;
  let totalRuns = 0;
  const truncatedItems = [];
  const collisionIds = new Set();
  for (const item of list) {
    if (item.external || item.unreadable) { skippedUnknown++; continue; }
    if (item.enabled !== true) { skippedDisabled++; continue; }
    if (considered >= MAX_CALENDAR_ITEMS || totalRuns >= 120000) { skippedOverCap++; continue; }
    let result;
    try {
      result = item.type === 'cron'
        ? cronRunsBetween(item.schedule, from, to)
        : timerRunsBetween(item.onCalendar, from, to);
    } catch { skippedUnknown++; continue; }
    if (result.reboot || result.unknown) { skippedUnknown++; continue; }
    considered++;
    if (result.truncated) truncatedItems.push(item.name || item.id);
    for (const run of result.runs) {
      totalRuns++;
      const key = Math.floor(run.getTime() / 60000);
      let slot = minuteMap.get(key);
      if (!slot) { slot = { time: run, ids: new Set(), names: [] }; minuteMap.set(key, slot); }
      if (!slot.ids.has(item.id)) {
        slot.ids.add(item.id);
        if (slot.names.length < 8) slot.names.push(item.name || item.id);
      }
      const dayKey = `${run.getFullYear()}-${pad(run.getMonth() + 1)}-${pad(run.getDate())}`;
      const bucket = dayIndex.get(dayKey);
      if (bucket) {
        bucket.runCount++;
        if (bucket.samples.length < 6) {
          bucket.samples.push({ time: run.toISOString(), name: item.name || item.id });
        }
      }
    }
  }
  const collisionSlots = [...minuteMap.values()]
    .filter(s => s.ids.size >= 2).sort((a, b) => a.time - b.time);
  for (const slot of collisionSlots) {
    for (const id of slot.ids) collisionIds.add(id);
    const dayKey = `${slot.time.getFullYear()}-${pad(slot.time.getMonth() + 1)}-${pad(slot.time.getDate())}`;
    const bucket = dayIndex.get(dayKey);
    if (bucket) bucket.collisionMinutes++;
  }
  const collisions = collisionSlots.slice(0, 100).map(s => ({
    time: s.time.toISOString(), count: s.ids.size, names: s.names,
    more: Math.max(0, s.ids.size - s.names.length),
  }));

  /* Health checks. */
  const seenKeys = new Map();
  let failedCount = 0;
  for (const item of list) {
    const name = item.name || item.unitBase || 'Schedule';
    if (item.unreadable) {
      add('error', item, 'unreadable',
        `${name}: the unit file cannot be read safely (symbolic link, other owner, world-writable, or too large), so CronForge will not edit it.`,
        'Fix the file ownership/permissions in a terminal, or remove the link.');
      continue;
    }
    if (item.external) {
      add('info', item, 'external',
        `${name}: managed outside your user unit folder and read-only here.`, '');
      continue;
    }
    if (item.unsupported) {
      add('warning', item, 'unsupported-unit-name',
        `${name}: the unit name "${item.unitBase || name}" is not a name CronForge can manage (lowercase letters, numbers and hyphens), so it is read-only here and is left out of backups.`,
        'Rename the unit files in a terminal to a lowercase hyphenated name if CronForge should manage it.');
    }
    if (item.type === 'timer' && item.hasService === false) {
      add('error', item, 'missing-service',
        `${name}: the paired service file ${item.unitBase || name}.service is missing, so systemd has no program to run when this timer fires.`,
        'Edit and save the timer to recreate the service file, or delete the timer.');
    } else if (item.type === 'timer' && item.hasService !== false &&
        item.execStart === '') {
      add('error', item, 'missing-exec',
        `${name}: the service file sets no ExecStart program, so systemd has nothing to run when this timer fires.`,
        'Edit the timer and set the program, or review the service file in a terminal.');
    }
    if (item.type === 'timer' && item.onCalendar && !item.external) {
      try { validateOnCalendar(item.onCalendar); } catch (e) {
        add('error', item, 'invalid-calendar',
          `${name}: the OnCalendar schedule "${String(item.onCalendar).slice(0, 60)}" is not valid systemd calendar syntax, so systemd will refuse this timer. ${e.message}`,
          'Edit the timer and use a valid schedule, for example "*-*-* 02:30:00" or "*-*-* 0/2:00:00" (a step needs an explicit starting value).');
      }
    }
    if (item.type === 'timer' && !item.onCalendar &&
        !(item.extraDirectives || []).some(d => /On(Boot|Startup|UnitActive|UnitInactive)/.test(d))) {
      add('error', item, 'missing-calendar',
        `${name}: the timer file sets no OnCalendar schedule, so it never fires on a calendar time.`,
        'Edit the timer and set a schedule, or review the timer file in a terminal.');
    }
    if (item.type === 'cron' && item.enabled === true) {
      const dupKey = `cron\0${item.schedule}\0${item.command}`;
      if (seenKeys.has(dupKey)) {
        add('warning', item, 'duplicate',
          `${name}: an identical enabled cron schedule and command already exists, so this job runs twice at the same time.`,
          'Delete one of the duplicates.');
      } else seenKeys.set(dupKey, item.id);
      const unwrappedDup = unwrapCronCommand(item.command || '');
      if (unwrappedDup.lock) {
        const slugKey = `lock\0${unwrappedDup.lockFile}`;
        if (seenKeys.has(slugKey)) {
          add('warning', item, 'lock-shared',
            `${name}: shares the overlap lock file ${unwrappedDup.lockFile} with another enabled job, so the two jobs block each other even though they are different schedules.`,
            'Rename one job so each lock file is distinct.');
        } else seenKeys.set(slugKey, item.id);
      }
    }
    if (item.type === 'timer' && item.lastResult &&
        item.lastResult !== 'success' && item.lastStart) {
      failedCount++;
      add(item.enabled === false ? 'warning' : 'error', item, 'last-run-failed',
        `${name}: the last run failed (result: ${String(item.lastResult).slice(0, 40)}${item.lastExitStatus != null && item.lastExitStatus !== '' ? `, exit status ${String(item.lastExitStatus).slice(0, 12)}` : ''}).`,
        'Open the Logs view for this timer to see why.');
    }

    if (item.enabled === false) {
      add('info', item, 'disabled', `${name}: disabled, so it will not run.`,
        'Enable it if it should be running.');
      continue;
    }
    const interval = scheduleIntervalSec(item, from);
    if (item.type === 'cron') {
      const unwrapped = unwrapCronCommand(item.command || '');
      if (item.schedule === '@reboot') {
        add('info', item, 'reboot',
          `${name}: runs at startup only, so it has no calendar time and no missed-run catch-up.`, '');
      } else if (!item.nextRun) {
        add('error', item, 'never-runs',
          `${name}: this schedule can never occur (for example February 30), so it will never run.`,
          'Edit the schedule to a date that exists.');
      } else if (interval != null && interval >= 20 * 3600) {
        add('warning', item, 'cron-no-catchup',
          `${name}: cron does not catch up missed runs. If the computer is off at its scheduled time, this infrequent job is skipped until its next scheduled time.`,
          'Use a systemd timer with Persistent (run missed jobs at next login) for jobs that must not be skipped.');
      }
      if (interval != null && interval < 300 && !unwrapped.lock) {
        add('warning', item, 'overlap-risk',
          `${name}: runs every ${Math.max(1, Math.round(interval / 60))} minute(s) with no overlap lock, so a slow run can pile up copies of itself.`,
          'Edit it and enable "Prevent overlapping runs (lock)".');
      }
      if (unwrapped.lock && flockAvailable === false) {
        add('error', item, 'flock-missing',
          `${name}: uses an overlap lock, but /usr/bin/flock was not found on this computer, so the job cannot start.`,
          'Install the util-linux package, or remove the lock in the editor.');
      }
      if (!unwrapped.notify) {
        add('info', item, 'no-failure-notify',
          `${name}: no failure notification. If it fails while you are away, nothing tells you.`,
          'Edit it and enable "Notify me if this fails", or set MAILTO in the Environment view.');
      } else if (notifySendAvailable === false) {
        add('warning', item, 'notify-missing',
          `${name}: failure notification is on, but /usr/bin/notify-send was not found, so no notification can appear. The job itself still runs and its failure is still recorded by cron.`,
          'Install the libnotify-bin package.');
      }
      const inner = unwrapped.command;
      if (!/>>|2>|2>&1/.test(inner) && !unwrapped.notify) {
        add('info', item, 'no-output-record',
          `${name}: output is not redirected to a log file, so there is no per-job history to review after a failure.`,
          'Append >> ~/cronforge-job.log (or your own log path) to the command.');
      }
      const firstToken = inner.trim().split(/\s+/)
        .find(t => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) || '';
      if (firstToken && !firstToken.startsWith('/') && !firstToken.startsWith('~/') &&
          !firstToken.startsWith('(')) {
        add('warning', item, 'relative-program',
          `${name}: starts with "${firstToken.slice(0, 40)}", which cron must find through its minimal PATH. It can work in your terminal and fail under cron.`,
          'Use the absolute program path, or set PATH in the Environment view.');
      }
    } else {
      if (item.persistent !== true) {
        add('warning', item, 'timer-no-catchup',
          `${name}: missed runs are not caught up (Persistent is off). If the computer is off or you are logged out at its scheduled time, that run is skipped.`,
          'Edit it and enable "Run missed jobs at next login (Persistent)".');
      }
      if (!item.notifyOnFailure) {
        add('info', item, 'no-failure-notify',
          `${name}: no failure notification. A failed run is only visible in the journal.`,
          'Edit it and enable "Notify me if this fails".');
      } else if (notifySendAvailable === false) {
        add('warning', item, 'notify-missing',
          `${name}: failure notification is on, but /usr/bin/notify-send was not found, so no notification can appear. The failure is still in the journal.`,
          'Install the libnotify-bin package.');
      } else if (notifyTemplateState && notifyTemplateState !== 'ok') {
        add('warning', item, 'notify-template',
          `${name}: failure notification is on, but the shared cronforge-notify@.service template unit is ${notifyTemplateState}, so no notification can appear. The failure is still in the journal.`,
          'Edit and save this timer to recreate the template, or review that file in a terminal.');
      }
      if (!item.nextRun && item.enabled === true && item.onCalendar) {
        add('warning', item, 'next-unknown',
          `${name}: CronForge cannot compute the next run for this calendar form; systemd reports the exact time.`, '');
      }
      if (item.extraDirectives && item.extraDirectives.length) {
        add('warning', item, 'extra-directives',
          `${name}: unit files contain directives CronForge cannot edit without dropping them (${item.extraDirectives.join(', ')}).`,
          'Edit those files in a terminal.');
      }
      if (collisionIds.has(item.id) && !(item.randomizedDelaySec > 0)) {
        add('info', item, 'collision-no-delay',
          `${name}: starts in the same minute as another schedule in the next ${windowDays} days, with no randomized delay to spread the load.`,
          'Edit it and set a randomized delay, or move its minute.');
      }
      if (item.lastTrigger && interval != null && item.enabled === true) {
        const last = new Date(item.lastTrigger).getTime();
        if (!Number.isNaN(last) && from.getTime() - last > Math.max(2 * interval, interval + 86400) * 1000) {
          add('warning', item, 'possibly-missed',
            `${name}: systemd last triggered it long before its schedule interval suggests, so runs may have been missed while logged out or powered off.`,
            'Check the Logs view, and enable Persistent so missed runs catch up at login.');
        }
      }
    }
    if (collisionIds.has(item.id) && item.type === 'cron') {
      add('info', item, 'collision',
        `${name}: starts in the same minute as another schedule in the next ${windowDays} days. Heavy jobs starting together can slow each other down.`,
        'Move its minute by a few minutes to spread the load.');
    }
  }

  /* Environment health. */
  const envList = Array.isArray(cronEnv) ? cronEnv : [];
  const envNames = new Map();
  for (const env of envList) {
    if (envNames.has(env.name)) {
      add('warning', null, 'env-duplicate',
        `${env.name} is set more than once in your crontab. For jobs below both, only the later assignment wins.`,
        'Delete the assignment you do not want in the Environment view.');
    } else envNames.set(env.name, env);
    if (env.valid === false) {
      add('warning', null, 'env-invalid',
        `${env.name}: ${env.reason || 'this assignment is not in a form CronForge can edit safely.'}`,
        'Review it with crontab -e in a terminal.');
    }
    if (env.entriesBefore > 0) {
      add('info', null, 'env-position',
        `${env.name} sits below ${env.entriesBefore} schedule(s), so it only affects the ${env.appliesTo} schedule(s) below it, not the ones above.`,
        'Move it to the top of the crontab (crontab -e) if every job should see it.');
    }
    if (env.name === 'PATH' && env.valid !== false) {
      const entries = String(env.value || '').split(':');
      if (!entries.includes('/usr/bin') || !entries.includes('/bin')) {
        add('warning', null, 'env-path',
          'PATH in your crontab does not include both /usr/bin and /bin, so common programs may not be found by cron jobs.',
          'Set PATH to include /usr/local/bin:/usr/bin:/bin in the Environment view.');
      }
    }
    if (env.name === 'MAILTO' && env.value === '') {
      add('info', null, 'env-mailto-off',
        'MAILTO is empty, so cron sends no failure mail for any job below it.', '');
    }
  }
  if (list.some(i => i.type === 'cron' && i.enabled === true) &&
      !envNames.has('PATH')) {
    add('info', null, 'env-no-path',
      'No PATH is set in your crontab, so cron jobs use the minimal default PATH=/usr/bin:/bin. Programs installed elsewhere will not be found by name.',
      'Set PATH in the Environment view, or use absolute program paths.');
  }

  if (incompleteCount > 0) {
    add('info', null, 'incomplete-set',
      `This health check covers an incomplete set: ${incompleteCount} schedule(s) beyond the listing caps or managed outside your user unit folder are not counted in the calendar, collisions or score.`,
      'Manage the over-cap schedules in a terminal, or reduce the crontab/timer count so every schedule is listed.');
  }
  const severityRank = { error: 0, warning: 1, info: 2 };
  issues.sort((a, b) => severityRank[a.severity] - severityRank[b.severity] ||
    a.name.localeCompare(b.name));
  const counts = { error: 0, warning: 0, info: 0 };
  const codeDeduction = new Map();
  let deduction = 0;
  for (const issue of issues) {
    counts[issue.severity]++;
    const used = codeDeduction.get(issue.code) || 0;
    const addDeduction = Math.min(HEALTH_DEDUCTION[issue.severity],
      Math.max(0, 18 - used));
    codeDeduction.set(issue.code, used + addDeduction);
    deduction += addDeduction;
  }
  return {
    generatedAt: from.toISOString(), windowDays,
    score: Math.max(0, 100 - deduction),
    counts, failedCount, issueTotal: issues.length,
    issues: issues.slice(0, 200),
    calendar: {
      days: dayBuckets, collisions, collisionTotal: collisionSlots.length,
      considered, skippedDisabled, skippedUnknown, skippedOverCap,
      totalRuns, truncatedItems: truncatedItems.slice(0, 20),
      truncatedCount: truncatedItems.length,
      incompleteCount,
    },
  };
}

/* ---------- templates ---------- */
const TEMPLATES = [
  { id:'daily-backup', title:'Daily backup', type:'cron', name:'Daily backup',
    schedule:'30 2 * * *', onCalendar:'*-*-* 02:30:00',
    command:'/usr/bin/rsync -a --delete ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a --delete /home/USER/Documents/ /home/USER/Backups/Documents/',
    lock:false, notify:false, persistent:true,
    note:'Copies your Documents folder to a Backups folder every night at 02:30. Edit the paths to match your folders before saving.' },
  { id:'weekly-cleanup', title:'Weekly cleanup', type:'cron', name:'Weekly cleanup',
    schedule:'0 9 * * 0', onCalendar:'Sun *-*-* 09:00:00',
    command:'/usr/bin/find ~/.cache -type f -mtime +30 -delete',
    execStart:'/usr/bin/find /home/USER/.cache -type f -mtime +30 -delete',
    lock:false, notify:false, persistent:true,
    note:'Deletes cache files older than 30 days every Sunday at 09:00. Review the folder carefully before saving.' },
  { id:'hourly-check', title:'Hourly check', type:'cron', name:'Hourly disk check',
    schedule:'0 * * * *', onCalendar:'hourly',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    lock:false, notify:false, persistent:true,
    note:'Records free disk space once an hour. The cron version appends to a log file in your home folder.' },
  { id:'locked-backup', title:'Locked backup (no overlap)', type:'cron', name:'Locked backup',
    schedule:'*/30 * * * *', onCalendar:'*:00/30:00',
    command:'/usr/bin/rsync -a ~/Documents/ ~/Backups/Documents/',
    execStart:'/usr/bin/rsync -a /home/USER/Documents/ /home/USER/Backups/Documents/',
    lock:true, notify:false, persistent:true,
    note:'Backs up every 30 minutes with an overlap lock: if one backup is still running, the next start exits at once instead of running a second copy. Edit the paths before saving. A systemd timer already prevents overlapping itself.' },
  { id:'failure-alert', title:'Failure alert check', type:'cron', name:'Failure alert check',
    schedule:'15 * * * *', onCalendar:'*-*-* *:15:00',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    lock:false, notify:true, persistent:true,
    note:'Runs hourly, keeps a log, and shows a desktop notification if the job fails, even while CronForge is closed. Needs /usr/bin/notify-send (libnotify-bin package).' },
  { id:'catch-up-task', title:'Catch-up daily task', type:'timer', name:'Catch-up daily task',
    schedule:'0 9 * * *', onCalendar:'*-*-* 09:00:00',
    command:'/bin/df -h / >> ~/cronforge-disk-check.log',
    execStart:'/bin/df -h /',
    lock:false, notify:true, persistent:true,
    note:'A daily timer that catches up at next login if the computer was off at 09:00 (Persistent), and notifies you if it fails. Best saved as a systemd timer: cron cannot catch up missed runs.' },
  { id:'custom', title:'Custom schedule', type:'cron', name:'',
    schedule:'0 9 * * 1-5', onCalendar:'Mon..Fri *-*-* 09:00:00',
    command:'', execStart:'', lock:false, notify:false, persistent:true,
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
function buildExport({ cronEntries, timers, cronOtherLines = [], cronEnv = [], exportedAt }) {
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
        environment: validateEnvironmentList(t.environment || []),
        notifyOnFailure: t.notifyOnFailure === true,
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
  // Only allowlisted environment names (paths, locale, timezone, failure
  // mail) travel in a backup. Any other assignment may hold a secret, so
  // it stays in the crontab and is listed as skipped, never copied out.
  const exportedEnv = [];
  const exportedEnvNames = new Set();
  for (const env of (Array.isArray(cronEnv) ? cronEnv : [])) {
    if (env && EXPORTABLE_ENV_NAMES.includes(env.name) && env.valid !== false &&
        !exportedEnvNames.has(env.name)) {
      try {
        exportedEnv.push({ name: env.name, value: validateEnvValue(env.name, env.value) });
        exportedEnvNames.add(env.name);
        continue;
      } catch { /* falls through to skipped below */ }
    }
    const duplicate = env && exportedEnvNames.has(env.name);
    skipped.push({ kind: 'cron', label: `${String((env && env.name) || 'environment').slice(0, 40)}= assignment`,
      reason: duplicate
        ? 'this name is assigned more than once in your crontab and a backup carries only the first assignment; the later assignment was left out'
        : 'this environment assignment is not one a backup carries (only PATH, SHELL, HOME, MAILTO, LANG, LC_ALL, TZ, CRON_TZ, USER and LOGNAME are exported, so secrets are never copied into a backup file); set it again in the Environment view if restored jobs need it' });
  }
  // Environment lines that never became env entries (for example a
  // commented-out "# CronForge disabled: NAME=value" line) are not in
  // cronEnv, so they must be listed here instead of vanishing.
  const envLineIndexes = new Set((Array.isArray(cronEnv) ? cronEnv : [])
    .filter(e => e && Number.isInteger(e.lineIndex)).map(e => e.lineIndex));
  for (const o of other.slice(0, 1000)) {
    if (o && o.kind === 'env') {
      const envList = Array.isArray(cronEnv) ? cronEnv : [];
      if (envLineIndexes.has(o.lineIndex)) continue;
      // Legacy direct callers may pass env entries without line
      // indexes; those env lines were handled via cronEnv above.
      if (envList.length && !envLineIndexes.size) continue;
      skipped.push({ kind: 'cron',
        label: `${String(o.envName || 'environment').slice(0, 40)}= assignment`,
        reason: 'this environment assignment is disabled or not in a form CronForge can restore, so it was left out of this backup (its value was not copied)' });
      continue;
    }
    skipped.push({ kind: 'cron', label: `crontab line ${(Number(o && o.lineIndex) || 0) + 1}`,
      reason: 'line is not a schedule CronForge can restore (invalid or unrecognized), so it was left out of this backup' });
  }
  if (other.length > 1000) {
    skipped.push({ kind: 'cron', label: `${other.length - 1000} more crontab lines`,
      reason: 'further invalid, unrecognized or environment lines were left out of this backup' });
  }
  return {
    app: 'CronForge', version: 1, exportedAt: exportedAt || new Date().toISOString(),
    cron, timers: timerList, cronEnv: exportedEnv, skipped,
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
      environment: validateEnvironmentList(t.environment || []),
      notifyOnFailure: t.notifyOnFailure === true,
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
  const cronEnvRaw = data.cronEnv == null ? [] : data.cronEnv;
  if (!Array.isArray(cronEnvRaw) || cronEnvRaw.length > 32) {
    fail('Backup environment list is malformed or too large.');
  }
  const cronEnv = cronEnvRaw.map(e => {
    if (!e || typeof e !== 'object' || !EXPORTABLE_ENV_NAMES.includes(e.name)) {
      fail('Backup contains an environment assignment CronForge does not restore. Only PATH, SHELL, HOME, MAILTO, LANG, LC_ALL, TZ, CRON_TZ, USER and LOGNAME are carried in backups.');
    }
    return { name: e.name, value: validateEnvValue(e.name, e.value == null ? '' : e.value) };
  });
  if (new Set(cronEnv.map(e => e.name)).size !== cronEnv.length) {
    fail('Backup contains the same environment assignment twice.');
  }
  return { cron, timers, cronEnv, skipped };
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
      item.description, item.explanation, item.unitBase,
      item.lock ? 'lock overlap' : '', item.notify || item.notifyOnFailure ? 'notify failure' : '',
      item.lastResult && item.lastResult !== 'success' ? 'failed' : '',
      ...(item.environment || []).map(e => `${e.name}=${e.value}`),
    ].filter(Boolean).join(' ').toLowerCase();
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
  EXPORTABLE_ENV_NAMES, NOTIFY_TEMPLATE_UNIT, buildNotifyTemplateUnit,
  validateEnvName, validateEnvValue, serializeEnvAssignment,
  parseEnvAssignmentLine, applyEnvMutation, validateEnvironmentList,
  parseEnvironmentText, parseServiceEnvironment,
  lockSlug, hasShellComment, scanShellCommand, wrapCronCommand, unwrapCronCommand,
  prevCronRun, cronRunsBetween, timerRunsBetween, scheduleIntervalSec,
  parseSystemctlShow, analyzeSchedules,
};
