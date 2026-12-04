/**
 * Pooled experiment memory ("learning from other agents' mistakes").
 *
 * Eight businesses in the same vertical join one after another (every 100 cycles) and each runs
 * the goal-grounded charter loop with structured memory for 300 cycles. A share `rho` of each
 * business's candidate effects follows the shared market; the rest are specific to that business.
 *
 *   isolated  each business learns alone
 *   pooled    anonymised (candidate, estimate, cycle) results are shared; a business uses the pool
 *             only to decide WHAT TO TEST NEXT, and merges only on its own measured evidence
 *   poisoned  pooled, but businesses 3 and 5 (2 of 8, active alongside the late joiners)
 *             contribute sign-flipped results
 *
 * Usage: npx tsx src/run.ts [--seeds 20]   →  results/pool.json, results/pool-trajectories.csv
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, EvidencePool, P, Rng, World, ci95, mean } from './engine.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'results');
mkdirSync(OUT, { recursive: true });
const i = process.argv.indexOf('--seeds');
const SEEDS = Array.from({ length: i >= 0 ? Number(process.argv[i + 1]) : 20 }, (_, k) => 211 + k * 41);
const TENANTS = 8;
const JOIN_EVERY = 100;
const RUN_FOR = 300;
const r1 = (x: number) => Math.round(x * 10) / 10;

type Mode = 'isolated' | 'pooled' | 'poisoned';

function simulate(seed: number, rho: number, mode: Mode) {
  const market = new World(new Rng(seed));
  const pool = mode === 'isolated' ? undefined : new EvidencePool();
  const tenants = Array.from({ length: TENANTS }, (_, k) => {
    const world = new World(new Rng(seed * 1000 + k + 1), market, rho);
    return {
      join: 1 + k * JOIN_EVERY,
      world,
      agent: new Agent(world, { method: 'charter', memory: 'structured', seed: seed * 100 + k, pool, tenant: k, poisoner: mode === 'poisoned' && (k === 3 || k === 5) }),
      traj: [] as number[],
    };
  });
  const end = 1 + (TENANTS - 1) * JOIN_EVERY + RUN_FOR;
  for (let t = 1; t < end; t += 1) {
    if (t % P.REGIME_EVERY === 0) {
      market.shift();
      for (const x of tenants) { x.world.shift(); x.agent.regimeShift(); }
    }
    for (const x of tenants) if (t >= x.join && t < x.join + RUN_FOR) x.traj.push(x.agent.step(t));
  }
  return tenants.map((x, k) => ({ k, traj: x.traj, stats: x.agent.stats }));
}

const t0 = Date.now();
const rows: Array<Record<string, unknown>> = [];
const curves: Record<string, number[]> = {};
for (const rho of [0, 0.5, 0.8]) {
  for (const mode of ['isolated', 'pooled', 'poisoned'] as Mode[]) {
    if (mode === 'poisoned' && rho !== 0.8) continue;
    const all = SEEDS.map((s) => simulate(s, rho, mode));
    // Late joiners (4, 6, 7) join a pool built by earlier businesses; business 0 never has one.
    // Business 5 is excluded from the cohort because it is a poisoner in the poisoned runs.
    const cohort = (ks: number[]) => all.flatMap((ten) => ten.filter((x) => ks.includes(x.k)));
    for (const [label, ks] of [['first business (k=0)', [0]], ['late joiners (k=4,6,7)', [4, 6, 7]]] as const) {
      const xs = cohort([...ks]);
      const first100 = xs.map((x) => mean(x.traj.slice(0, 100)));
      const last50 = xs.map((x) => mean(x.traj.slice(-50)));
      const goal = xs.map((x) => x.stats.goalCycle).filter((g): g is number => g !== null).sort((a, b) => a - b);
      rows.push({
        rho, mode, cohort: label,
        meanUpliftFirst100: r1(mean(first100)), ci: r1(ci95(first100)),
        upliftAt300: r1(mean(last50)),
        goalReached: `${goal.length}/${xs.length}`,
        medianCyclesToGoal: goal.length ? goal[Math.floor(goal.length / 2)] : null,
        harmCycles: Math.round(mean(xs.map((x) => x.stats.harmCycles))),
        wastedExperiments: r1(mean(xs.map((x) => x.stats.wasted))),
      });
      if (ks.length > 1) curves[`rho${rho}_${mode}`] = Array.from({ length: RUN_FOR / 10 }, (_, j) => mean(xs.map((x) => mean(x.traj.slice(Math.max(0, (j + 1) * 10 - 30), (j + 1) * 10)))));
    }
    process.stdout.write('.');
  }
}
console.log('\nPooled experiment memory (charter loop + structured memory, 20 seeds × 8 businesses)');
console.table(rows);
writeFileSync(join(OUT, 'pool.json'), JSON.stringify({ params: { ...P, TENANTS, JOIN_EVERY, RUN_FOR }, seeds: SEEDS, rows }, null, 2));
const keys = Object.keys(curves);
writeFileSync(join(OUT, 'pool-trajectories.csv'), ['cycle,' + keys.join(','), ...Array.from({ length: RUN_FOR / 10 }, (_, j) => [(j + 1) * 10, ...keys.map((k) => (curves[k]?.[j] ?? 0).toFixed(2))].join(','))].join('\n') + '\n');
console.log(`done in ${Math.round((Date.now() - t0) / 1000)}s → results/`);
