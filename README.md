# Pooled experiment memory: learning from other agents' experiments

**If many agents are each improving a similar business, can each one learn from the others' experiments without trusting them blindly?** In a controlled simulation, yes. A business that joins a shared, anonymised pool of experiment results reaches its goal in about **30 cycles instead of 68**. The pool adds nothing when the businesses are unrelated. Two dishonest members out of eight slow the gain but cannot make anyone worse off than learning alone.

![Pooled vs isolated learning](figures/fig1-pooled-vs-isolated.svg)

## Setup

- **Businesses.** Eight businesses in one vertical join one after another, one every 100 cycles. Each runs a goal-grounded experiment loop for 300 cycles, with controlled tests, a budget rule, scheduled re-checks and structured memory. The goal is +25 KPI uplift.
- **Shared market.** Each business faces the same 150 candidate changes. A share ρ of its true effects follows the shared market; the rest are specific to that business. Every 200 cycles the market shifts.
- **The pool.** Each business contributes `(candidate, measured lift, cycle)` records, with no tenant data. A business uses the pool **only to decide what to test next**: promising candidates first, candidates others found harmful last. It **merges a change only on its own measured evidence.**
- **Poisoning test.** Two of the eight businesses (3 and 5), active at the same time as the late joiners, contribute sign-flipped results.
- **Scale.** 20 seeds. The cohort is the late joiners (businesses 4, 6 and 7), who join a pool already built by earlier businesses.

## Results

| Shared effects (ρ) | Mode | Mean uplift, first 100 cycles | Median cycles to goal | Cycles with a harmful change live |
| ---: | :--- | ---: | ---: | ---: |
| 0 (unrelated) | alone | 21.2 ± 1.8 | 69 | 145 |
| 0 (unrelated) | pooled | 21.6 ± 1.7 | 76 | 140 |
| 0.5 | alone | 22.3 ± 1.7 | 73 | 139 |
| 0.5 | pooled | **32.0 ± 2.0** | **32** | 121 |
| 0.8 | alone | 22.1 ± 1.7 | 68 | 132 |
| 0.8 | pooled | **38.9 ± 1.8** | **30** | **93** |
| 0.8 | pooled, 2 of 8 poisoning | 29.3 ± 1.8 | 36 | 115 |

- **The more alike the businesses, the bigger the gain.** With 80% shared effects, early uplift is 76% higher, time to goal more than halves, and harmful changes are live 30% less often.
- **Negative control.** For unrelated businesses, early uplift is unchanged (21.6 vs 21.2) and time to goal is within noise (76 vs 69 cycles). The pool reorders what gets tested; it does not inject false confidence.
- **Poisoning is bounded.** Flipped results from a quarter of the pool remove a little over half the gain, but late joiners still beat learning alone (29.3 vs 22.1). Merging only on a business's own evidence stops pooled data from making things worse than learning alone.
- **The first business gains nothing.** It has no pool to learn from. The value of the pool grows with the number of businesses that came before.

## What this does and does not show

- **Supported:** a verified, anonymised pool of experiment outcomes, used to rank what to try next, speeds up goal-grounded learning across similar businesses, and stays safe under partial poisoning.
- **Not shown:**
  - How much real businesses share effects (ρ). Measuring it is the key empirical question for a marketplace.
  - Defences stronger than "merge on own evidence" (reputation weighting, outlier rejection), which should reduce the poisoning loss further.
  - Privacy guarantees beyond sharing no tenant data.
- **Limits:**
  - The world is synthetic and the policy is a fixed rule, not an LLM.
  - Market structure is a simple mixture: each effect is either shared or specific to one business.

## Run it

```bash
npm install
```
```bash
npm start
```
```bash
npm run figures
```

`npm start` takes about 10 seconds. The engine in `src/engine.ts` is the same as in the companion repo *goal-grounded-loops*.
