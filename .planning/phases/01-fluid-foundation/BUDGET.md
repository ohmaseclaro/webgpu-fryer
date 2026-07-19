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

## 10-minute rest soak at the budget (SIM-03 evidence)

Run 2026-07-19 20:58–21:10 UTC at 262144 (the chosen budget), hands-off, headful Chrome, display kept awake via `caffeinate -d`. The full `[diag]` console stream (~2.2 samples/s, **1557 ISO-timestamped lines**) was captured via CDP; no other console output of any kind appeared in the entire window (zero warnings/errors/exceptions).

**Noise floor at the budget** (recorded first, 15 samples over 30 s on the settled fluid): maxV range **[7.27, 12.94]** grid-units/s → recorded floor **12.94**; comHeight [0.0419, 0.0424]; nanCount 0. (The 32768 floor is ~8.5–10.2 — more particles at 262144 means more single-particle surface outliers; the cell-averaged field remains ~0, per plan 01-03's velocity-view check.)

**Soak pass threshold:** nanCount 0 everywhere; comHeight flat; maxV never > 2× floor (2 × 12.94 = 25.9; note the CFL cap itself is 24).

Timestamped `[diag]` samples spanning the window (verbatim from the captured log):

```
2026-07-19T21:00:10.164Z [diag] maxV=9.5777  nanCount=0 comHeight=0.0422   (start)
2026-07-19T21:02:10.313Z [diag] maxV=7.7707  nanCount=0 comHeight=0.0420   (~2 min)
2026-07-19T21:05:10.308Z [diag] maxV=9.4016  nanCount=0 comHeight=0.0419   (~5 min)
2026-07-19T21:08:10.309Z [diag] maxV=12.7240 nanCount=0 comHeight=0.0419   (~8 min)
2026-07-19T21:10:10.453Z [diag] maxV=12.0212 nanCount=0 comHeight=0.0419   (~10 min)
```

30-second summary samples (20 over exactly 10.00 min): maxV min 7.67 / max **14.79**; nanCount **0 in all 20**; comHeight **first 0.0420, last 0.0419**, full range **[0.0418, 0.0421]** (spread 0.0003 ≈ diag precision of 1/4096 ≈ 0.00024 — no monotonic drift).

**Verdicts (all quoted numbers above):**
- NaN: PASS — nanCount 0 in every one of the 1557 stream lines and all 20 summary samples.
- CoM drift: PASS — first 0.0420 vs last 0.0419; range spread 0.0003 with no monotonic trend.
- Jitter: PASS — soak max maxV 14.79 ≤ 25.9 (2× recorded floor); mostly within the [7.3, 12.9] floor band.
- Visual: PASS — screenshots `soak-t2min.png` vs `soak-t8min.png` (6 min apart) are visually identical: same oil surface height against the basin wall, uniform cool-blue (low |v|) coloring, no wall-creep, no particles outside/below the basin, both at 75 FPS.

## Hitch battery (all at 262144, each followed by a diag check)

| Hitch | During | After | Verdict |
|-------|--------|-------|---------|
| (a) Tab backgrounded 30 s (real second tab activated; `document.hidden=true` confirmed in-app) | rAF suspended | t+1 s: maxV=11.93 nan=0 com=0.0419; t+10 s: maxV=12.38 nan=0 com=0.0418 | PASS — return to floor, no post-resume delta spike (Timer.connect visibility handling works) |
| (b) Window moved/resized 5× during a reset slosh (`Browser.setWindowBounds`: 1280×900→1100×700→1400×950→900×600→1280×900) | maxV=12.04 nan=0 com=0.0430 | t+20 s: maxV=7.13 nan=0 com=0.0421 | PASS — slosh decayed to floor through live resizes |
| (c) Devtools-open proxy: 800 ms synthetic main-thread stall mid-slosh | t+1 s: maxV=16.84 nan=0 com=0.0442 (still sloshing) | t+20 s: maxV=8.26 nan=0 com=0.0418 | PASS — a >full-frame stall produced no explosion; accumulator clamp dropped the backlog |

Note on (c): programmatically opening real devtools is not possible on this machine (no CDP method; `osascript` keystrokes denied by macOS accessibility permissions). The devtools-open hitch is a main-thread stall plus a viewport resize — the resize is covered by (b) and the stall by (c)'s 800 ms busy-loop (≈60 dropped frames, worse than a typical devtools open).

## Determinism spot-check (deterministic GPU init + integer atomics)

Two Reset presses, each followed by a fixed 15 s wait, then a diag sample:

| Run | maxV | nanCount | comHeight |
|-----|------|----------|-----------|
| 1 | 7.6446 | 0 | 0.0419 |
| 2 | 7.5380 | 0 | 0.0420 |

Delta: comHeight 0.0001 (= diag fixed-point precision floor), maxV 0.107 (~1.4% — the diag sampler is not frame-locked to the reset, so the two samples land on different sim steps). PASS — no run-to-run divergence (PITFALLS #3: wild divergence would signal atomics races / fixed-point overflow; after the 1e6 multiplier fix there is none).

## Safari smoke test (phase DoD item)

**Method:** real Safari **26.5** driven via `safaridriver` (WebDriver session — chosen over the plan's `open -a Safari` + desktop screenshot because macOS Screen Recording permission is not granted to this shell; WebDriver gives in-page screenshots and script evaluation, strictly stronger evidence). Same dev server, default count 262144.

- **Rendered:** YES — canvas present (800×546), basin + fluid visible, no black canvas, no error overlay (`.overlay` absent from DOM).
- **Animated:** YES — screenshot pair 2 s apart during the spawn collapse (`safari-anim-a.png` / `safari-anim-b.png`, byte-differ confirmed by `cmp`): frame A shows the mid-collapse splash crater with |v|-colored speckling, frame B a visibly flatter, differently-waved surface. HUD live in both (75 FPS, CPT 3.5–5.7 ms).
- **sim-ms source:** GPU **timestamp-query** — lil-gui label reads `sim ms` (not the `sim ms (CPU)` fallback), `__uatHud().hasTimestampQuery === true`, values 3.35–5.02 ms (research A1 resolved: Safari 26.5 exposes timestamp-query; no silent 0).
- **Sim health in Safari:** settled diag `maxV=7.8879 nanCount=0 comHeight=0.0419` — comHeight matches Chrome's settled 0.0419 exactly (cross-browser determinism of the integer-atomics pipeline).
- **Console errors:** none observed — the app booted through its full WebGPU init path (a WGSL/uniformity failure would surface as the error overlay or a dead HUD; both live), and the failure overlay never appeared. (safaridriver exposes no console-log API; boot success + live diag stream is the available evidence.)

**Verdict: PASS** — no Safari-specific issues to record; nothing blocks Chrome or the phase.

## Substeps note

All measurements at **1 sim step per frame** (TimeControl grants ≤2 catch-up steps of dt=1/60; at 75 Hz steady state it grants ≤1 — no double-step frames observed in steady state). The instability seen at high count was fixed-point overflow (above), not a substep problem, so no 2-substep datapoint was required (research Open Question 2 resolved: 1 step/frame stands at every tested count).
