/**
 * Build and prove a large batch of machines at every tempo.
 *   npm run sweep -- 5000
 */
import { CHANGE_GEARS } from '../src/core/gears';
import { buildMachine } from '../src/core/machine';
import { prove } from '../src/core/prove';

const count = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 1000);
const failures: string[] = [];
const periods = new Map<number, number>();
let runs = 0;
let slowest = 0;
let mostMarbles = 0;
let latest = 0;
const began = performance.now();
for (let i = 0; i < count; i++) {
  for (let change = -1; change < CHANGE_GEARS.length; change++) {
    const machine = buildMachine(`sweep ${i}`, change < 0 ? {} : { change });
    const t = performance.now();
    const verdict = prove(machine);
    slowest = Math.max(slowest, performance.now() - t);
    runs++;
    if (!verdict.ok) {
      failures.push(`sweep ${i} / gear ${change}: ${verdict.reason}`);
      continue;
    }
    periods.set(verdict.proof.period, (periods.get(verdict.proof.period) ?? 0) + 1);
    mostMarbles = Math.max(mostMarbles, verdict.proof.marbles);
    latest = Math.max(latest, verdict.proof.settles);
  }
}
const spread = [...periods].sort((a, b) => a[0] - b[0]).map(([p, n]) => `${p}: ${n}`);
console.log(`${count} seeds, ${runs} machines, ${failures.length} failed`);
console.log(`cycle length in turns -> machines  { ${spread.join(', ')} }`);
console.log(`most marbles ${mostMarbles}, latest settling turn ${latest}`);
console.log(`slowest proof ${slowest.toFixed(1)} ms, total ${((performance.now() - began) / 1000).toFixed(1)} s`);
for (const line of failures.slice(0, 20)) console.log(line);
if (failures.length > 0) process.exit(1);
