import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createService } = require('../service.js');
test('permanent audit: concurrent executes - second refused busy, token not consumed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cronforge-home-'));
  let cronText = '0 2 * * * /bin/true\n';
  const run = async (cmd, args) => {
    if (cmd === 'crontab' && args[0] === '-l') return { code: 0, out: cronText, err: '' };
    if (cmd === 'crontab') { // install: slow, so the race window is real
      await new Promise(r => setTimeout(r, 120));
      cronText = fs.readFileSync(args[0], 'utf8');
      return { code: 0, out: '', err: '' };
    }
    return { code: 0, out: 'running\n', err: '' };
  };
  const service = createService({ home, dataDir: path.join(home, 'data'), run });
  const p1 = await service.plan({ kind: 'cron-create',
    entry: { name: 'First job', schedule: '0 1 * * *', command: '/bin/true' } });
  const p2 = await service.plan({ kind: 'cron-create',
    entry: { name: 'Second job', schedule: '0 3 * * *', command: '/bin/true' } });
  const first = service.execute(p1.token);
  await assert.rejects(() => service.execute(p2.token), /already being written/);
  const r1 = await first;
  assert.equal(r1.ok, true);
  assert.ok(cronText.includes('First job'));
  assert.ok(!cronText.includes('Second job'), 'refused plan must not overwrite the first');
  // Token was preserved by the busy refusal: retry now fails on the
  // fingerprint (crontab changed), not on "already used".
  await assert.rejects(() => service.execute(p2.token), /changed after the preview/);
});
