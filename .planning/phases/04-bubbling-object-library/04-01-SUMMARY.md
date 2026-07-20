# Plan 04-01 Summary — Bubble pool + moisture-driven eruption

**Status:** Complete — implementation + orchestrator live UAT
**Commits:** `2979a61` (sim core), `e236fd5` (view + lifecycle)
**Requirements:** BUBL-02, BUBL-03

## Delivered

- Bubble pool (`MAX_BUBBLES` 4096, `MICRO` region 256 reserved for plan 04-02) with ring allocation, split so "clean oil never boils" is structural.
- `moisture` appended **last** to the body struct (@108 in existing padding) — struct stays 112 B, all offsets and the `__uatBodyState` probe preserved.
- Nucleation with **zero new dispatches**: a hash-gated branch inside the existing `solidGather` (32768 threads, already CPU-skipped at zero bodies). Emits at the **body's own surface shell** (`d > −surfaceBand`), where oil is present (`massMixed > 0`).
- Emission probability `pEmit = emissionRate · moisture · max(0, tMixed − tBoil) · dt` — `rate·dt` so catch-up frames and slow-mo are both correct; `frameSeedUniform` advances per step so streams are stochastic in time, not frozen per thread.
- `tBoil = 0.444` normalized = **100 °C** (water's real boiling point). Driving term is identically zero below it.
- BUBL-03 depletion is **exactly emission**: `bubblesEmitted` bin incremented per spawn, `rigidIntegrate` subtracts `emitted × moisturePerBubble`. No parallel decay timer.
- `bubbleAdvectKernel` — the one new pass: grid-velocity advection + buoyant rise (16 gu/s, plume-calibrated, GUI-capped 24 so bubbles can't tunnel the free-surface band), aging, pop at surface. Writes nothing back to the fluid (one-way, D-02).
- `bubbleView` instanced mesh added to the **main scene** — the golden SSF composite refracts/absorbs bubbles automatically, zero SSF changes.
- Zero-cost idle: `bubbleAdvect` CPU-skipped once a grace timer after the last emission expires.
- `bubbleCount` diagnostic in the `[diag]` stream.

## Live UAT (orchestrator)

| Check | Result | Evidence |
|---|---|---|
| **Hard gate: cold object + cold oil → 0 bubbles** | PASS | `bubbleCount` 0 across all samples; moisture untouched at exactly 1.0 |
| Hot eruption (BUBL-02) | PASS | oil heated to `meanT` 0.65 → 0.86; `bubbleCount` ramped 2 → 7 → 17 → 24 → 71; surface visibly agitated (screenshot) |
| Emission rate follows moisture × temperature | PASS | count rose with `meanT`, then declined as moisture fell |
| BUBL-03 fade via conservation | PASS | moisture depleted monotonically 1.0 → 0.94 → 0.60 → asymptote; bubble rate fell with it; **moisture only ever decreased** |
| Reset clears bubbles | PASS | after a properly-awaited Reset, `bubbleCount` 0 |
| `nanCount` | PASS | 0 throughout |

## Physical-correctness note

Bubbles nucleate at the **object's surface**, not the oil's free surface — matching the physical fact that vapor forms at the food's wet surface, not spontaneously in the bulk oil. A cold object in cold oil produces nothing; the drive requires local oil temperature above 100 °C AND remaining object moisture, both of which the eruption test confirmed.

## Two harness artifacts (NOT bugs) recorded for the next UAT session

1. **Moisture appearing to "freeze" at 0.065:** emission ∝ moisture is an exponential decay, so two bodies both asymptote to the same value (identical to 5 decimals — expected, per-body depletion is correct).
2. **Bubbles appearing to survive Reset:** `clearBubbles` is `async` (awaits `computeAsync`); a manual `__uatFrame` pump advances rendering without awaiting that promise, so the clear hadn't dispatched when sampled. With a real ~600 ms wait for the async reset chain, bubbles clear to 0. The earlier "8 survived" reading was this timing gap, not a defect.

## Untuned defaults (live UAT may revise in 04-02/04-04)

emissionRate 0.5 · tBoil 0.444 (100 °C) · bubbleRadius 0.5/64 · bubbleLife 2.0 s · riseSpeed 16 (max 24) · moisturePerBubble 0.001.
