'use strict';
/* Bounded child-process runner. Owner: A.R.J.
   Lesson (GameBoostForge audit, 2026-12-17): settling only on 'close'
   hangs forever when a grandchild inherits the stdout/stderr pipes and
   outlives its parent, and killing only the direct child orphans that
   grandchild. So: spawn in its own process group (detached), kill the
   whole group on timeout, settle on 'exit' after a short pipe-drain
   grace even if 'close' never fires, and always settle in bounded time.
   Self-hunt 2026-12-25 additions: output is decoded with a StringDecoder
   (per-chunk Buffer coercion corrupted multi-byte characters split at a
   pipe boundary), truncation past the cap is reported instead of silent
   (a truncated crontab must never be treated as the whole crontab), and
   a grandchild that closed the pipes but kept running is still killed
   with its group on settle — unless the caller explicitly runs a user
   cron command, whose background processes cron itself would leave. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');

/* Signal the child's whole process group; fall back to the direct child
   when the group is already gone (or was never created). */
function killTree(child, signal = 'SIGTERM') {
  if (!child) return;
  if (child.pid != null) {
    try { process.kill(-child.pid, signal); return; } catch { /* group gone */ }
  }
  try { child.kill(signal); } catch { /* already gone */ }
}

function runProcess(cmd, args, {
  timeoutMs = 20000, cap = 2_000_000, errCap = 200_000,
  env = process.env, children = null, graceMs = 400,
  killGroupOnSettle = true, cwd = undefined,
} = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false, child = null;
    let timer = null, graceTimer = null, killTimer = null, timedOut = false;
    let outTruncated = false, errTruncated = false;
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');
    const finish = (code, e, missing) => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(graceTimer); clearTimeout(killTimer);
      if (children && child) children.delete(child);
      if (child) {
        // No orphaned grandchildren: a helper that backgrounded a process
        // and closed the pipes must not leave it running past settle.
        if (killGroupOnSettle) killTree(child, 'SIGKILL');
        try { child.stdout && child.stdout.destroy(); } catch {}
        try { child.stderr && child.stderr.destroy(); } catch {}
      }
      out += outDecoder.end();
      err += errDecoder.end();
      resolve({ code, out: out.slice(0, cap), err: e || err.slice(0, errCap),
        missing: Boolean(missing), timedOut,
        truncated: outTruncated || out.length > cap,
        errTruncated: errTruncated || err.length > errCap });
    };
    try {
      child = spawn(cmd, args, {
        shell: false, stdio: ['ignore', 'pipe', 'pipe'], env, detached: true, cwd,
      });
    } catch (e) { return finish(-1, String(e), e && e.code === 'ENOENT'); }
    if (children) children.add(child);
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(child, 'SIGTERM');
        killTimer = setTimeout(() => {
          killTree(child, 'SIGKILL');
          // Settle even if a pipe-holding grandchild keeps 'close' away.
          graceTimer = setTimeout(() => finish(-1, err || 'Command timed out.'), graceMs);
        }, 800);
      }, timeoutMs);
    }
    child.stdout.on('data', d => {
      const text = outDecoder.write(d);
      if (out.length < cap) out += text;
      else if (text) outTruncated = true;
    });
    child.stderr.on('data', d => {
      const text = errDecoder.write(d);
      if (err.length < errCap) err += text;
      else if (text) errTruncated = true;
    });
    child.on('error', e => finish(-1, `${(e && e.code) || ''} ${(e && e.message) || e}`.trim(),
      e && e.code === 'ENOENT'));
    /* 'exit' means the direct child is gone; 'close' also waits for the
       pipes, which a surviving grandchild can hold open forever. Give the
       pipes a short drain grace, then kill any remaining group members
       (no orphans) and settle with the real exit code. */
    child.on('exit', code => {
      graceTimer = setTimeout(() => {
        if (killGroupOnSettle) killTree(child, 'SIGKILL');
        finish(code == null ? -1 : code);
      }, graceMs);
    });
    child.on('close', code => finish(code == null ? -1 : code));
  });
}

/* Trusted helper resolution: crontab/systemctl/journalctl must never
   be picked up from a user-writable PATH entry (a planted "crontab"
   earlier in PATH would receive the whole new crontab and run with
   the user's rights). A helper is trusted only in a root-owned,
   non-group/world-writable directory, as a root-owned executable
   that group/world cannot write. Fixed system folders are tried
   first, then absolute PATH entries passing the same checks (which
   covers e.g. NixOS system profiles). Returns null when no trusted
   helper exists, so the caller can fail closed with an honest
   "not found" instead of running an untrusted binary. */
const TRUSTED_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
function isTrustedStat(st, { directory = false } = {}) {
  if (!st || st.uid !== 0) return false;
  if (st.mode & 0o022) return false; // group/world writable
  return directory ? st.isDirectory()
    : st.isFile() && Boolean(st.mode & 0o111);
}
function resolveHelperCommand(cmd, { env = process.env, statSync = fs.statSync } = {}) {
  if (typeof cmd !== 'string' || !cmd) return null;
  const trustedFile = file => {
    try {
      return isTrustedStat(statSync(path.dirname(file)), { directory: true }) &&
        isTrustedStat(statSync(file));
    } catch { return false; }
  };
  if (cmd.includes('/')) return trustedFile(cmd) ? cmd : null;
  const pathDirs = String(env.PATH || '').split(':')
    .filter(d => d.startsWith('/'));
  for (const dir of [...TRUSTED_DIRS, ...pathDirs]) {
    const candidate = path.join(dir, cmd);
    if (trustedFile(candidate)) return candidate;
  }
  return null;
}
/* Environment for helper commands: a fixed system PATH (never the
   inherited one) and no loader-injection variables, while keeping
   the session variables systemctl --user needs to reach the user
   manager (XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, HOME...). */
function safeHelperEnv(env = process.env) {
  const out = { ...env };
  for (const key of Object.keys(out)) {
    if (/^(LD_|DYLD_)/.test(key)) delete out[key];
  }
  out.PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
  return out;
}
/* Environment cron itself gives a job: minimal, with /usr/bin:/bin.
   Run-now uses this so a command that only works thanks to the
   desktop session's PATH does not falsely look healthy. */
function cronRunEnv(home, env = process.env) {
  const out = { HOME: home, PATH: '/usr/bin:/bin', SHELL: '/bin/sh' };
  for (const key of ['USER', 'LOGNAME', 'LANG', 'LC_ALL']) {
    if (env[key]) out[key] = env[key];
  }
  return out;
}

module.exports = { runProcess, killTree, resolveHelperCommand,
  safeHelperEnv, cronRunEnv };
