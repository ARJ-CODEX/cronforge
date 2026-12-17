'use strict';
/* Bounded child-process runner by A.R.J.
   Lesson (GameBoostForge audit, 2026-12-17): settling only on 'close'
   hangs forever when a grandchild inherits the stdout/stderr pipes and
   outlives its parent, and killing only the direct child orphans that
   grandchild. So: spawn in its own process group (detached), kill the
   whole group on timeout, settle on 'exit' after a short pipe-drain
   grace even if 'close' never fires, and always settle in bounded time. */
const { spawn } = require('child_process');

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
} = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false, child = null;
    let timer = null, graceTimer = null, killTimer = null, timedOut = false;
    const finish = (code, e, missing) => {
      if (done) return; done = true;
      clearTimeout(timer); clearTimeout(graceTimer); clearTimeout(killTimer);
      if (children && child) children.delete(child);
      if (child) {
        try { child.stdout && child.stdout.destroy(); } catch {}
        try { child.stderr && child.stderr.destroy(); } catch {}
      }
      resolve({ code, out: out.slice(0, cap), err: e || err.slice(0, errCap),
        missing: Boolean(missing), timedOut });
    };
    try {
      child = spawn(cmd, args, {
        shell: false, stdio: ['ignore', 'pipe', 'pipe'], env, detached: true,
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
    child.stdout.on('data', d => { if (out.length < cap) out += d; });
    child.stderr.on('data', d => { if (err.length < errCap) err += d; });
    child.on('error', e => finish(-1, `${(e && e.code) || ''} ${(e && e.message) || e}`.trim(),
      e && e.code === 'ENOENT'));
    /* 'exit' means the direct child is gone; 'close' also waits for the
       pipes, which a surviving grandchild can hold open forever. Give the
       pipes a short drain grace, then kill any remaining group members
       (no orphans) and settle with the real exit code. */
    child.on('exit', code => {
      graceTimer = setTimeout(() => {
        killTree(child, 'SIGKILL');
        finish(code == null ? -1 : code);
      }, graceMs);
    });
    child.on('close', code => finish(code == null ? -1 : code));
  });
}

module.exports = { runProcess, killTree };
