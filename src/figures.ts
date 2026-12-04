/** Renders figures/*.svg from results/. Run after src/run.ts. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { C, lineChart } from './svgchart.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'figures'), { recursive: true });
const [head, ...lines] = readFileSync(join(ROOT, 'results/pool-trajectories.csv'), 'utf8').trim().split('\n');
const cols = (head ?? '').split(',');
const rows = lines.map((l) => l.split(',').map(Number));
const s = (col: string) => {
  const i = cols.indexOf(col);
  if (i < 0) throw new Error(`missing column ${col}`);
  return rows.map((r) => [r[0] ?? 0, r[i] ?? 0] as [number, number]);
};
writeFileSync(join(ROOT, 'figures/fig1-pooled-vs-isolated.svg'), lineChart({
  title: 'Businesses that join a shared experiment pool reach the goal about twice as fast',
  subtitle: 'Late-joining businesses, same vertical (80% of effects shared), 20 seeds. Each merges only on its own evidence.',
  xLabel: 'Cycles since the business joined', yLabel: 'KPI uplift (30-cycle mean)',
  xMin: 0, xMax: 300, yMin: 0, yMax: 45, xTicks: [0, 50, 100, 150, 200, 250, 300], yTicks: [0, 10, 20, 30, 40],
  hlines: [{ y: 25, label: 'goal (+25)' }],
  series: [
    { name: 'Shared pool|goal in ~30 cycles', color: C.s1, points: s('rho0.8_pooled') },
    { name: 'Shared pool, 2 of 8 poisoning it|goal in ~36 cycles', color: C.s2, points: s('rho0.8_poisoned') },
    { name: 'Learning alone|goal in ~68 cycles', color: C.s3, points: s('rho0.8_isolated') },
  ],
}));
console.log('wrote figures/fig1-pooled-vs-isolated.svg');
