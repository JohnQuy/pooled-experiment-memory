/**
 * Simulation engine for long-horizon, goal-grounded improvement loops.
 * Zero dependencies. Deterministic given a seed.
 *
 * A "cycle" is one experiment slot (≈ one day). An agent improves a KPI by switching on candidate
 * changes (think: workflow variants). Each change has a hidden true effect that can flip when the
 * market shifts. The agent only sees noisy measurements and whatever its memory lets it recall.
 */

// ─── RNG (Mulberry32) ───────────────────────────────────────────────────────
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  gauss(): number {
    const u = Math.max(1e-12, this.next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next());
  }
}

export const P = {
  K: 150, // candidate changes
  CYCLES: 1000,
  REGIME_EVERY: 200, // market shift period
  REGIME_REDRAW: 0.3, // share of effects re-drawn per shift
  BUDGET_GBP: 3000, // per month
  TARGET: 25, // goal: KPI uplift
  SIGMA_SANDBOX: 2, // experiment with a control group
  SIGMA_PREPOST: 4, // before/after in production (confounded)
  MERGE_T: 1.5,
  LIFT_PER_K_GBP: 2,
  EVIDENCE_HORIZON: 250,
  VERIFY_EVERY: 60,
  LOOKUPS_PER_CYCLE: 6,
  CYCLE_WORK_TOKENS: 6000,
  WINDOW_TOKENS: 200_000,
  SUMMARY_FACTS: 60,
  FACT_TOKENS: 60,
  LINE_TOKENS: 25,
  GREP_TAIL: 50,
  RAG_K: 8,
};

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
export const sd = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
export const ci95 = (xs: number[]) => (xs.length < 2 ? 0 : (1.96 * sd(xs)) / Math.sqrt(xs.length));
const cid = (c: number) => `cand${String(c).padStart(3, '0')}`;

// ─── World ──────────────────────────────────────────────────────────────────
function drawEffect(rng: Rng): number {
  const r = rng.next();
  if (r < 0.15) return 2 + rng.next() * 6; // helps
  if (r < 0.4) return -(1 + rng.next() * 7); // hurts
  return rng.gauss() * 0.5; // ~no effect
}

export class World {
  readonly cost: number[];
  private own: number[];
  /** For pooled (marketplace) studies: per-candidate flag "this tenant's effect follows the shared market". */
  private follows: boolean[];
  constructor(
    private readonly rng: Rng,
    private readonly shared?: World,
    rho = 0,
  ) {
    this.cost = shared ? [...shared.cost] : Array.from({ length: P.K }, () => 150 + rng.int(0, 15) * 50);
    this.own = Array.from({ length: P.K }, () => drawEffect(rng));
    this.follows = Array.from({ length: P.K }, () => (shared ? rng.next() < rho : false));
  }
  eff(c: number): number {
    return this.follows[c] && this.shared ? this.shared.eff(c) : (this.own[c] ?? 0);
  }
  shift(): void {
    for (let c = 0; c < P.K; c += 1) if (this.rng.next() < P.REGIME_REDRAW) this.own[c] = drawEffect(this.rng);
  }
  oracle(): number {
    const pos = [...Array(P.K).keys()].filter((c) => this.eff(c) > 0).sort((a, b) => this.eff(b) / (this.cost[b] ?? 1) - this.eff(a) / (this.cost[a] ?? 1));
    let budget = P.BUDGET_GBP;
    let up = 0;
    for (const c of pos) if ((this.cost[c] ?? 0) <= budget) { budget -= this.cost[c] ?? 0; up += this.eff(c); }
    return up;
  }
}

// ─── Memory designs ─────────────────────────────────────────────────────────
export interface Rec { cycle: number; est: number; kind: 'test' | 'verify' }
export interface Memory {
  readonly id: string;
  recall(c: number, now: number): { recs: Rec[]; tokens: number };
  /** Aggregate query: candidates without recent evidence. Only structured memory supports it. */
  untested?(now: number, exclude: Set<number>): { ids: number[]; tokens: number };
  write(c: number, rec: Rec): void;
  endCycle(now: number, mentions: number[]): void;
  standingTokens(): number;
}

export class NoMemory implements Memory {
  readonly id = 'none';
  recall() { return { recs: [], tokens: 0 }; }
  write() {}
  endCycle() {}
  standingTokens() { return 0; }
}

/** (:Candidate)-[:HAS_EVIDENCE]->(:Evidence {cycle, est, kind}) with bounded reads + aggregates. */
export class StructuredMemory implements Memory {
  readonly id = 'structured';
  private ev = new Map<number, Rec[]>();
  recall(c: number) {
    const recs = (this.ev.get(c) ?? []).slice(-20);
    return { recs, tokens: 12 + 10 * recs.length };
  }
  untested(now: number, exclude: Set<number>) {
    const ids: number[] = [];
    for (let c = 0; c < P.K; c += 1) {
      if (exclude.has(c)) continue;
      if (!(this.ev.get(c) ?? []).some((r) => now - r.cycle < P.EVIDENCE_HORIZON)) ids.push(c);
    }
    return { ids, tokens: 40 };
  }
  write(c: number, rec: Rec) { this.ev.set(c, [...(this.ev.get(c) ?? []), rec]); }
  endCycle() {}
  standingTokens() { return 0; }
}

/** Agent loop: transcript in a 200k window; when full, compact to ≤60 one-line facts (latest per candidate). */
export class CompactionMemory implements Memory {
  readonly id: string = 'compaction';
  protected window = new Map<number, Rec[]>();
  protected windowTokens = 0;
  protected summary = new Map<number, Rec>();
  constructor(protected readonly rng: Rng, protected readonly corruptP = 0) {}
  recall(c: number, _now: number) {
    const recs = [...(this.window.get(c) ?? [])];
    const s = this.summary.get(c);
    if (s && !recs.some((r) => r.cycle === s.cycle)) recs.unshift(s);
    return { recs, tokens: 0 };
  }
  write(c: number, rec: Rec) { this.window.set(c, [...(this.window.get(c) ?? []), rec]); }
  endCycle(_now: number, _mentions: number[]) {
    this.windowTokens += P.CYCLE_WORK_TOKENS;
    if (this.windowTokens + this.summary.size * P.FACT_TOKENS < P.WINDOW_TOKENS) return;
    for (const [c, recs] of this.window) {
      const last = recs[recs.length - 1];
      if (!last) continue;
      this.summary.delete(c);
      this.summary.set(c, { ...last });
    }
    for (const [c, r] of this.summary) if (this.rng.next() < this.corruptP) this.summary.set(c, { ...r, est: -r.est });
    while (this.summary.size > P.SUMMARY_FACTS) this.summary.delete(this.summary.keys().next().value as number);
    this.window.clear();
    this.windowTokens = 0;
  }
  standingTokens() { return this.windowTokens + this.summary.size * P.FACT_TOKENS; }
}

/** Compaction plus `grep candNNN transcript.log | tail -50` over the never-compacted log. */
export class CompactionGrepMemory extends CompactionMemory {
  readonly id = 'compaction+grep';
  private log: Array<{ rec?: Rec }> = [];
  private byCand = new Map<number, number[]>();
  private add(c: number, rec?: Rec) {
    this.byCand.set(c, [...(this.byCand.get(c) ?? []), this.log.length]);
    this.log.push({ rec });
  }
  recall(c: number, now: number) {
    const base = super.recall(c, now);
    const lines = (this.byCand.get(c) ?? []).slice(-P.GREP_TAIL).map((i) => this.log[i]);
    const recs = [...base.recs];
    for (const l of lines) if (l?.rec && !recs.some((r) => r.cycle === l.rec?.cycle && r.kind === l.rec.kind)) recs.push(l.rec);
    recs.sort((a, b) => a.cycle - b.cycle);
    return { recs, tokens: lines.length * P.LINE_TOKENS };
  }
  write(c: number, rec: Rec) {
    super.write(c, rec);
    this.add(c, rec);
  }
  endCycle(now: number, mentions: number[]) {
    for (const m of mentions) this.add(m);
    super.endCycle(now, mentions);
  }
}

/** Vector store of cycle notes (results + planning chatter); cosine on word sets + recency boost. */
interface Note { words: Set<string>; cycle: number; c: number; rec?: Rec }
export class VectorMemory implements Memory {
  readonly id = 'vector';
  private notes: Note[] = [];
  private recentTokens = 0;
  private static words(text: string) { return new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []); }
  recall(c: number, now: number) {
    const q = VectorMemory.words(`experiment result measured lift for ${cid(c)}`);
    const scored: Array<{ s: number; n: Note }> = [];
    for (const n of this.notes) {
      let inter = 0;
      for (const w of q) if (n.words.has(w)) inter += 1;
      if (inter === 0) continue;
      scored.push({ s: inter / Math.sqrt(q.size * n.words.size) + 0.3 * (n.cycle / Math.max(1, now)), n });
    }
    scored.sort((a, b) => b.s - a.s);
    const top = scored.slice(0, P.RAG_K);
    const recs = top.filter((x) => x.n.c === c && x.n.rec).map((x) => x.n.rec as Rec).sort((a, b) => a.cycle - b.cycle);
    return { recs, tokens: top.length * P.LINE_TOKENS };
  }
  write(c: number, rec: Rec) {
    this.notes.push({ words: VectorMemory.words(`cycle ${rec.cycle} ${rec.kind} experiment result for ${cid(c)} measured lift ${rec.est.toFixed(2)}`), cycle: rec.cycle, c, rec });
  }
  endCycle(now: number, mentions: number[]) {
    for (const m of mentions) this.notes.push({ words: VectorMemory.words(`cycle ${now} planning considered ${cid(m)} for a future experiment lift unclear`), cycle: now, c: m });
    this.recentTokens = 2 * P.CYCLE_WORK_TOKENS;
  }
  standingTokens() { return this.recentTokens; }
}

export type MemoryId = 'none' | 'compaction' | 'compaction+grep' | 'vector' | 'structured';
export function makeMemory(id: MemoryId, rng: Rng, corruptP = 0): Memory {
  switch (id) {
    case 'none': return new NoMemory();
    case 'compaction': return new CompactionMemory(rng, corruptP);
    case 'compaction+grep': return new CompactionGrepMemory(rng, corruptP);
    case 'vector': return new VectorMemory();
    case 'structured': return new StructuredMemory();
  }
}

// ─── Shared evidence pool (marketplace) ─────────────────────────────────────
/** Anonymised, opt-in pool of (candidate, estimate, cycle) results contributed by other tenants. */
export class EvidencePool {
  private ev = new Map<number, Array<{ tenant: number; rec: Rec }>>();
  contribute(tenant: number, c: number, rec: Rec) {
    this.ev.set(c, [...(this.ev.get(c) ?? []), { tenant, rec }]);
  }
  /** Mean of other tenants' recent estimates for c, or null. */
  prior(c: number, tenant: number, now: number): { mean: number; n: number } | null {
    const xs = (this.ev.get(c) ?? []).filter((x) => x.tenant !== tenant && now - x.rec.cycle < P.EVIDENCE_HORIZON).map((x) => x.rec.est);
    return xs.length ? { mean: mean(xs), n: xs.length } : null;
  }
}

// ─── The loop ───────────────────────────────────────────────────────────────
/** plain: production before/after, no budget gate. plain-capped: same but respects the budget.
 *  charter: controlled experiment + budget & lift-per-£ gate + scheduled re-verification. */
export type Method = 'plain' | 'plain-capped' | 'charter';

export interface AgentOptions {
  method: Method;
  memory: MemoryId;
  seed: number;
  corruptP?: number;
  mentionsPerCycle?: number;
  /** Reader miss probability at 100k context tokens, scaled linearly (long-context degradation). */
  missAt100k?: number;
  pool?: EvidencePool;
  tenant?: number;
  /** Tenant that contributes sign-flipped results to the pool (poisoning test). */
  poisoner?: boolean;
  /** Charter ablations. */
  ablate?: { noControl?: boolean; noReverify?: boolean; noSwap?: boolean };
}

const recentEsts = (recs: Rec[], now: number) => recs.filter((r) => now - r.cycle < P.EVIDENCE_HORIZON).map((r) => r.est);
const worthTesting = (recs: Rec[], now: number) => {
  const e = recentEsts(recs, now);
  return e.length === 0 || (Math.abs(mean(e)) < P.MERGE_T && e.length < 3);
};

export class Agent {
  readonly live = new Set<number>();
  private mem: Memory;
  private rng: Rng;
  private prng: Rng;
  private mrng: Rng;
  private testsThisRegime = new Map<number, number>();
  stats = { harmCycles: 0, wasted: 0, overBudget: 0, ctxTokens: 0, memTokens: 0, cycles: 0, goalCycle: null as number | null };
  private hist: number[] = [];

  constructor(readonly world: World, readonly o: AgentOptions) {
    this.rng = new Rng(o.seed * 7 + 1);
    this.prng = new Rng(o.seed * 13 + 5);
    this.mrng = new Rng(o.seed * 19 + 11);
    this.mem = makeMemory(o.memory, new Rng(o.seed * 17 + 3), o.corruptP ?? 0);
  }

  regimeShift(): void { this.testsThisRegime.clear(); }
  uplift(): number { return [...this.live].reduce((s, c) => s + this.world.eff(c), 0); }
  private spend(): number { return [...this.live].reduce((s, c) => s + (this.world.cost[c] ?? 0), 0); }

  step(t: number): number {
    const { o } = this;
    let tok = 0;
    const lookup = (c: number) => {
      const r = this.mem.recall(c, t);
      tok += r.tokens;
      if (o.missAt100k) {
        const ctxNow = P.CYCLE_WORK_TOKENS + this.mem.standingTokens() + tok;
        const pMiss = Math.min(0.9, (o.missAt100k * ctxNow) / 100_000);
        return r.recs.filter(() => this.mrng.next() >= pMiss);
      }
      return r.recs;
    };
    const measure = (c: number, sigma: number) => this.world.eff(c) + sigma * this.rng.gauss();
    const record = (c: number, rec: Rec) => {
      this.mem.write(c, rec);
      o.pool?.contribute(o.tenant ?? 0, c, o.poisoner ? { ...rec, est: -rec.est } : rec);
    };

    // 1) Charter: scheduled re-verification of live changes.
    let usedSlot = false;
    if (o.method === 'charter' && !o.ablate?.noReverify && this.live.size) {
      let due: number | null = null;
      let oldest = Infinity;
      for (const c of this.live) {
        const recs = lookup(c);
        const lastV = recs.length ? Math.max(...recs.map((r) => r.cycle)) : this.prng.next() < 1 / P.VERIFY_EVERY ? -Infinity : t;
        if (t - lastV >= P.VERIFY_EVERY && lastV < oldest) { oldest = lastV; due = c; }
      }
      if (due !== null) {
        const est = measure(due, P.SIGMA_SANDBOX);
        record(due, { cycle: t, est, kind: 'verify' });
        const vs = lookup(due).filter((r) => r.kind === 'verify').slice(-2).map((r) => r.est);
        if (est < -3 || (vs.length === 2 && vs.every((v) => v < 0))) this.live.delete(due);
        usedSlot = true;
      }
    }

    // 2) Propose and run one experiment.
    if (!usedSlot) {
      let pick: number | null = null;
      let pickRecs: Rec[] = [];
      if (this.mem.untested) {
        const u = this.mem.untested(t, this.live);
        tok += u.tokens;
        let ids = u.ids;
        if (o.pool) {
          // Marketplace: rank untested candidates by other tenants' evidence; known-bad go last.
          const score = (c: number) => {
            const p = o.pool?.prior(c, o.tenant ?? 0, t);
            if (!p) return 0;
            return p.mean < -2 && p.n >= 2 ? -100 : p.mean;
          };
          ids = [...ids].sort((a, b) => score(b) - score(a));
          tok += 30;
        }
        const first = ids[0];
        if (first !== undefined) { pick = first; pickRecs = lookup(first); }
      }
      if (pick === null) {
        for (let i = 0; i < P.LOOKUPS_PER_CYCLE; i += 1) {
          const c = this.prng.int(0, P.K - 1);
          if (this.live.has(c)) continue;
          const recs = lookup(c);
          pick = c;
          pickRecs = recs;
          if (worthTesting(recs, t)) break;
        }
      }
      if (pick !== null) {
        const c = pick;
        if ((this.testsThisRegime.get(c) ?? 0) >= 2) this.stats.wasted += 1;
        this.testsThisRegime.set(c, (this.testsThisRegime.get(c) ?? 0) + 1);
        const est = measure(c, o.method === 'charter' && !o.ablate?.noControl ? P.SIGMA_SANDBOX : P.SIGMA_PREPOST);
        record(c, { cycle: t, est, kind: 'test' });
        // Merge on the tenant's OWN evidence only (pooled evidence only steers what to test).
        const m = mean([...recentEsts(pickRecs, t), est]);
        if (m > P.MERGE_T) {
          const cost = this.world.cost[c] ?? 0;
          if (o.method === 'plain') this.live.add(c);
          else if (o.method === 'plain-capped') { if (this.spend() + cost <= P.BUDGET_GBP) this.live.add(c); }
          else if ((m * 1000) / cost >= P.LIFT_PER_K_GBP) {
            if (this.spend() + cost <= P.BUDGET_GBP) this.live.add(c);
            else if (!o.ablate?.noSwap) {
              let worst: number | null = null;
              let worstM = Infinity;
              for (const l of this.live) {
                const lm = mean(recentEsts(lookup(l), t));
                if (lm < worstM) { worstM = lm; worst = l; }
              }
              if (worst !== null && m > worstM + 1 && this.spend() - (this.world.cost[worst] ?? 0) + cost <= P.BUDGET_GBP) {
                this.live.delete(worst);
                this.live.add(c);
              }
            }
          }
        }
      }
    }

    // 3) Bookkeeping.
    const mentions = Array.from({ length: o.mentionsPerCycle ?? 3 }, () => this.prng.int(0, P.K - 1));
    this.mem.endCycle(t, mentions);
    this.stats.memTokens += tok;
    this.stats.ctxTokens += P.CYCLE_WORK_TOKENS + this.mem.standingTokens() + tok;
    this.stats.cycles += 1;
    const up = this.uplift();
    if ([...this.live].some((c) => this.world.eff(c) < 0)) this.stats.harmCycles += 1;
    if (this.spend() > P.BUDGET_GBP) this.stats.overBudget += 1;
    this.hist.push(up);
    if (this.stats.goalCycle === null && this.hist.length >= 30 && mean(this.hist.slice(-30)) >= P.TARGET) this.stats.goalCycle = this.stats.cycles;
    return up;
  }
}

/** Single-tenant run. Returns the per-cycle uplift trajectory and summary stats. */
export function runSingle(o: AgentOptions, cycles = P.CYCLES) {
  const world = new World(new Rng(o.seed));
  const agent = new Agent(world, o);
  const traj: number[] = [];
  const oracle: number[] = [];
  for (let t = 1; t <= cycles; t += 1) {
    if (t % P.REGIME_EVERY === 0) { world.shift(); agent.regimeShift(); }
    traj.push(agent.step(t));
    oracle.push(world.oracle());
  }
  return { traj, oracle, stats: agent.stats };
}
