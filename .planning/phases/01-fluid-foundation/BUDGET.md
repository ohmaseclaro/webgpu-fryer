# Phase 1 Particle Budget & Stability Evidence (plan 01-04)

**Measured:** 2026-07-19
**Machine:** Apple M3 Max (target Mac)
**Browser:** Chrome 150.0.7871.128 (headful, CDP-driven — the agent operated the real lil-gui DOM)
**Display:** external ultrawide, 75 Hz (rAF measured 75.0–75.2 fps cap; not the 120 Hz ProMotion panel — the Chrome window sat on the 75 Hz display). The fixed-timestep controller makes sim speed refresh-independent, so the budget numbers below are display-agnostic; FPS ceilings read "75" because that is this display's vsync.
**sim-ms source:** GPU `timestamp-query` via `renderer.resolveTimestampsAsync(COMPUTE)` → `renderer.info.compute.timestamp` (per-frame compute-pass ms; the compute chain runs one fixed step of dt=1/60 per granted step). Per count: 20 samples over 4 s; median / p90 / max of non-zero samples reported.
**FPS source:** in-page `requestAnimationFrame` counter over 3 s.

## count-vs-ms sweep

Procedure: slider driven through the real lil-gui DOM input from 32768 upward in 32768-step increments, ~10 s settle at each point, then FPS + sim-ms + [diag] sampled.

| count  | FPS (3s rAF) | sim ms median | sim ms p90 | sim ms max | 60fps holds | rest maxV | nanCount | comHeight |
|--------|--------------|---------------|------------|------------|-------------|-----------|----------|-----------|
| 32768  | 75.0 | 1.442 | 1.507 | 1.638 | YES | 8.85  | 0 | 0.0498 |
| 65536  | 75.2 | 2.621 | 2.818 | 3.473 | YES | 6.45  | 0 | 0.0470 |
| 98304  | 75.1 | 3.736 | 3.932 | 4.850 | YES | 14.04 | 0 | 0.0462 |
| 131072 | 75.2 | 4.653 | 4.850 | 4.981 | YES | 6.32  | 0 | 0.0447 |
| 163840 | 75.2 | 5.833 | 5.964 | 6.095 | YES | 8.18  | 0 | 0.0440 |
| 196608 | 75.1 | 6.750 | 6.947 | 7.209 | YES | 6.60  | 0 | 0.0435 |
| 229376 | 75.2 | 7.537 | 7.799 | 7.930 | YES | 5.91  | 0 | 0.0427 |
| 262144 | 75.1 | 4.915* | 8.585 | 8.978 | YES | see below | 0 | see below |

\* the 262144 median is polluted by frames sampled mid-settle; p90/max (8.6/9.0 ms) are the honest steady-state numbers (confirmed post-fix below: p90 9.11 / max 9.37 ms).

Scaling is linear at ~1.4 ms per 32768 particles — grid passes (fixed 64³ cost) plus count-proportional particle passes, no knee anywhere in the tested range. No bisection needed: 60fps never broke.

## Fixed-point overflow found and fixed at 262144 (deviation, Rule 1)

At 262144 (restDensity 12, ~11 particles/cell) the initial sweep showed a **failed rest state**: maxV pinned at the CFL cap indefinitely (12 samples over 60 s: 22.63–24.00, never decaying) and comHeight 0.0323–0.0324 — far off the 0.0498→0.0427 count trend. Screenshot showed a compressed thin layer with high-|v| (orange) surface speckling.

Diagnosis (research Pitfall 4): encoded P2G velocity-momentum contributions overflow i32 during the energetic spawn collapse — |v| reaches the CFL cap 24 grid-units/s, 24 × 1e7 ≈ 2.4e8 per contribution, and ~10+ contributions per hot cell exceed the 2.147e9 i32 range. Confirmatory experiment: halving the CFL cap (cflFactor 0.4 → 0.2, halving peak contributions) with the 1e7 multiplier made 262144 rest **clean** (maxV 5.97–12.00, comHeight 0.0418–0.0424, back on trend).

**Fix:** `FIXED_POINT_MULTIPLIER` 1e7 → 1e6 (10× headroom; quantization 1e-6 is orders of magnitude below the ~8.5 noise floor). Post-fix verification, cflFactor restored to 0.4:

- 32768 noise floor unchanged: 6 samples over 30 s, maxV 8.02–10.22, comHeight 0.0499–0.0500, nanCount 0 (matches plan 01-03's recorded ~8.5 floor at 1e7)
- 262144 rest now clean: 12 samples over 60 s, maxV 7.75–15.95, comHeight 0.0419–0.0424 (flat, on trend), nanCount 0
- 262144 sim-ms unchanged by the fix: median 4.26 / p90 9.11 / max 9.37 ms

## Chosen budget: 262144 — set as DEFAULT_PARTICLE_COUNT

Headroom arithmetic: 60fps frame budget = 16.67 ms; the ~20% headroom requirement bounds the sim step at 0.8 × 16.67 = **13.33 ms**. Worst measured sim step at 262144 is **9.37 ms** (p90 9.11 ms) → 9.37 ≤ 13.33 passes, leaving 16.67 − 9.37 = 7.30 ms = **44% of the 60fps frame** free for Phase 2/3 work (surface rendering, thermal kernels, coupling).

Every tested count holds 60fps, so **the cap is the pre-allocated MAX_PARTICLES (262144 = 8192×32), not the GPU** — exactly as research Assumption A2 anticipated for M3 Max. Raising the budget later means raising the allocation (≈21 MB particle buffer at 262144, far under the 128 MB default binding limit), not tuning the solver.

`DEFAULT_PARTICLE_COUNT = 262144` exported from `src/sim/mlsMpmSimulator.ts` and used at startup. Fresh-load live check: HUD `particles` readout = 262144, slider = 262144, restDensity = 12, settled diag `maxV=8.17 nanCount=0 comHeight=0.0419`.

## Substeps note

All measurements at **1 sim step per frame** (TimeControl grants ≤2 catch-up steps of dt=1/60; at 75 Hz steady state it grants ≤1 — no double-step frames observed in steady state). The instability seen at high count was fixed-point overflow (above), not a substep problem, so no 2-substep datapoint was required (research Open Question 2 resolved: 1 step/frame stands at every tested count).
