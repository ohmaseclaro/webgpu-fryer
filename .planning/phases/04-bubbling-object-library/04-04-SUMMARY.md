# Plan 04-04 Summary — Perf gate, exit UAT, parameter manifest

**Status:** Complete — CDP-driven live measurement + orchestrator spot-check
**Commit:** `a1ab616`
**Requirements closed:** BUBL-01, BUBL-02, BUBL-03, OBJ-03, OBJ-04, UI-02 (all 6)
**Durable record:** `04-PERF.md`

## Perf gates — BOTH PASS

Measured on headful Chrome 150 over CDP (anti-throttle flags, natural rAF, fps from rAF frame deltas, 75 Hz display → 13.33 ms budget). Machine load 5.5–14; bracketed idle controls all held 75.0 fps so the run was accepted.

| Gate | Threshold | Measured | Verdict |
|---|---|---|---|
| Idle cold median | ~6.45 ms (Phase 3 exit) | **5.38 ms** | PASS (at/below baseline) |
| Idle hot median | ~6.00 ms | **5.61 ms** | PASS |
| Idle bubbleCount (microRate 0) | 0 | **0** every sample | PASS — zero-cost seeder skip proven |
| Loaded worst sim step (8 erupting bodies, drop-storm, microRate 0.3) | ≤ 13.33 ms | **9.31 ms** (4.02 ms spare) | PASS |
| Loaded fps | display cadence | **75.0** | PASS |
| Loaded nanCount | 0 | 0 (bubbleCount peaked 475) | PASS |

The post-hitch 2-step-sum exclusion was **not** load-bearing this time (no loaded reading followed a >30 ms stall), so the loaded verdict has no judgement caveat.

## Exit UAT — all six requirements on live evidence

| Req | Result |
|---|---|
| BUBL-01 | PASS (after the microRate fix below) — clean hot oil shows faint micro-bubbles + convection shimmer, structural cap holds ≤256 |
| BUBL-02 | PASS — moist object in hot oil erupts (0→50); cold oil stays at 0 |
| BUBL-03 | PASS — moisture depletes monotonically (0.826→0.205), bubbling fades in step (43→0) |
| OBJ-03 | PASS — floater bobs (0.28–0.41), sinker rests at floor (0.078), eruptor erupts |
| OBJ-04 | PASS — custom builder: dense sphere sinks, light one floats |
| UI-02 | PASS — top level fryer-only, solver internals in collapsed Debug (screenshot-confirmed) |

## The correctness fix — microRate default 0.02 → 0.1

A clean-oil micro-rate sweep found a **steady-state cliff**: at `microRate` 0.02 (old default) and 0.05, clean 200 °C oil settles to `bubbleCount` **0** — the shipped default produced **zero** clean-oil micro-bubbles, failing BUBL-01. (The orchestrator's earlier "~110 at 0.02" reading was a *transient* count during active heating, not steady state — corrected here.) 0.1 is the lowest rate above the cliff, giving a stable ~185–220 clean-oil micro-bubbles, all under the 256 structural cap.

Changed `microBubbleRateUniform` 0.02 → 0.1 in `src/sim/mlsMpmSimulator.ts` (one-line default + comment; no kernel/physics change). Re-verified by the orchestrator on a fresh reload: steady-state count holds at ~185–221 (not collapsing to 0), still visibly a shimmer and not a boil. **User confirmed keeping 0.1** (superseding the earlier ~110 preference, which was based on the transient reading).

## Safari 26.5 smoke — PASS (compile/smoke)

Boots clean, no error overlay, all Phase 4 WGSL kernels compile in WebKit (micro-seed + advect run, `bubbleCount` 182; nucleation branch compiles with a coupled body), nanCount 0. Full visual eruption not captured under Safari's background-rAF throttle (the pump warms oil too slowly) — documented harness limit; eruption is Chrome-verified.

## Console — clean in both browsers.

## Parameter manifest (all confirmed against source)

| Constant | Value |
|---|---|
| emissionRate | 0.5 |
| tBoil | 0.444 (= 100 °C) |
| bubbleRadius | 0.5 / 64 |
| bubbleLife | 2.0 s |
| riseSpeed | 16 gu/s (GUI max 24) |
| moisturePerBubble | 0.001 |
| **microBubbleRate** | **0.1** (was 0.02 — fixed this plan) |
| microTempThreshold | 0.444 |
| MAX_BUBBLES | 4096 |
| MICRO_POOL | 256 |

## Process note

The measuring agent initially whole-file-overwrote `mlsMpmSimulator.ts` with the Write tool, caught it via tsc immediately, restored from git, and reapplied the change as a verified one-line replacement. Final diff is comment + value only; no kernel or physics touched. Gate re-confirmed green by the orchestrator post-commit.
