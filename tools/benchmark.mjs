import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');

function bench(label, iterations, fn) {
  fn(); // warm up
  const times = [];
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) fn();
    times.push(performance.now() - start);
  }
  console.log(`${label}: ${iterations} iterations, runs = ${times.map(t => t.toFixed(1) + ' ms').join(', ')}`);
  return times;
}

const exprs = ['30 2 * * *', '*/7 9-17 * * 1-5', '0 0 29 2 *', '15 3 1,15 * *', '0 0 * * 0', '0 0 30 2 *'];
const from = new Date(2026, 11, 16, 10, 0, 0);
bench('nextCronRun (6 expressions incl. Feb 29 and impossible Feb 30)', 10000,
  () => { for (const e of exprs) core.nextCronRun(e, from); });
bench('explainCron (6 expressions)', 10000,
  () => { for (const e of exprs) core.explainCron(e); });

const lines = [];
for (let i = 0; i < 2000; i++) lines.push(`${i % 60} ${i % 24} * * * /bin/true # job ${i}`);
const bigCrontab = lines.join('\n') + '\n';
bench('parseCrontab (2000 entries, with explanations and next runs)', 20,
  () => core.parseCrontab(bigCrontab));
const parsedEntries = core.parseCrontab(bigCrontab).entries;
bench('filterSchedules (2000 entries)', 1000,
  () => core.filterSchedules(parsedEntries, { query: 'true' }));
