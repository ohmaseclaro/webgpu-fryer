---
phase: 01-fluid-foundation
plan: 04
subsystem: performance
tags: [webgpu, mls-mpm, particle-budget, soak-test, safari, fixed-point, timestamp-query]

# Dependency graph
requires:
  - phase: 01-03
    provides: runtime particle-count slider + restDensity correction, GPU sim-ms readout, [diag] diagnostics stream (maxV/nanCount/comHeight)
provides:
  - "Measured 60fps particle budget: 262144 (= MAX_PARTICLES; cap is the allocation, not the GPU — worst sim step 9.37ms vs the 13.33ms 20%-headroom bound)"
  - "DEFAULT_PARTICLE_COUNT = 262144 exported from mlsMpmSimulator.ts, used at startup"
  - "SIM-03 objective evidence: 10-min soak at 262144 (1557 timestamped diag samples, nanCount 0, comHeight flat 0.0420->0.0419, maxV <= 14.79 vs 12.94 floor), hitch battery, determinism check — all in BUDGET.md"
  - "Fixed-point overflow fix: FIXED_POINT_MULTIPLIER 1e7 -> 1e6 (10x i32 headroom; rest state at max count was CFL-pinned before)"
  - "Safari 26.5 smoke PASS: renders, animates, has timestamp-query, comHeight matches Chrome exactly"
affects: [phase-2, phase-3, phase-4]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Budget sweeps and soaks driven through the real lil-gui DOM via CDP (headful Chrome) with in-page rAF FPS counters and timestamp-query sampling"
    - "Safari verification via safaridriver WebDriver sessions (in-page screenshots + script eval)"

key-files:
  created:
    - .planning/phases/01-fluid-foundation/BUDGET.md
  modified:
    - src/sim/mlsMpmSimulator.ts
    - src/render/particleView.ts

key-decisions:
  - "Budget = 262144 = MAX_PARTICLES: every tested count holds 60fps; the cap is the pre-allocated buffer, not the GPU (research A2 confirmed on M3 Max)"
  - "FIXED_POINT_MULTIPLIER lowered 1e7 -> 1e6 after proving i32 overflow at 262144 (CFL-pinned rest state; cflFactor-halving experiment confirmed the mechanism)"
  - "DEFAULT_PARTICLE_COUNT lives in mlsMpmSimulator.ts (not main.ts): the simulator constructor is the single place the startup count is applied"
  - "Safari smoke via safaridriver instead of open -a Safari + desktop screenshot: Screen Recording permission unavailable; WebDriver evidence is stronger anyway"

patterns-established:
  - "Noise floor at the budget count: maxV in [7.27, 12.94] grid-units/s at 262144 (single-particle outliers; ~8.5-10.2 at 32768) — soak pass bound is 2x floor"
  - "Cross-browser determinism check: settled comHeight identical (0.0419) in Chrome 150 and Safari 26.5"

requirements-completed: [SIM-01, SIM-02, SIM-03]

# Metrics
duration: 42min
completed: 2026-07-19
---

# Phase 1 Plan 04: Particle Budget & Stability Evidence Summary

**Measured 60fps budget = 262144 particles (the full pre-allocated buffer — GPU has 44% frame headroom left), proven by an 8-point count-vs-ms sweep, a real 10-minute rest soak with 1557 timestamped diag samples (zero NaN, flat CoM), a 3-part hitch battery, a determinism check, and a Safari 26.5 smoke pass — plus a fixed-point i32 overflow found and fixed at max count along the way.**

## Performance

- **Duration:** 42 min
- **Started:** 2026-07-19T20:33:23Z
- **Completed:** 2026-07-19T21:15:41Z
- **Tasks:** 3
- **Files modified:** 3

## Accomplishments

- **The load-bearing number exists:** count-vs-sim-ms curve recorded from 32768 to 262144 (linear, ~1.4 ms per 32k; worst step 9.37 ms vs the 13.33 ms 20%-headroom bound); every tested count holds 60fps, so the budget is capped by the MAX_PARTICLES allocation, not the GPU. `DEFAULT_PARTICLE_COUNT = 262144` set and live-verified on fresh load.
- **SIM-03 proven objectively at the budget:** genuine 10-minute hands-off soak (20:58–21:10 UTC) captured 1557 ISO-timestamped `[diag]` lines — nanCount 0 in every one, comHeight 0.0420 → 0.0419 (range spread 0.0003 ≈ diag precision), maxV never above 14.79 vs the recorded 12.94 noise floor (bound 25.9). Screenshots 6 min apart are visually identical.
- **Hitch resilience:** 30 s real tab backgrounding (document.hidden confirmed), 5 live window move/resizes mid-slosh, and an 800 ms main-thread stall mid-slosh — all returned to the noise floor with nanCount 0.
- **Determinism:** two reset+15 s samples: comHeight 0.0419 vs 0.0420 (delta = diag precision), maxV delta 0.107.
- **Safari 26.5 DoD item:** renders, animates (2 s screenshot pair differs, byte-verified), uses GPU timestamp-query (no CPU fallback label), settled comHeight matches Chrome exactly, no errors.

## Task Commits

1. **Task 1: Particle budget sweep + default** - `b22adfc` (feat)
2. **Task 2: 10-min soak + hitch battery + determinism** - `17c9e7b` (docs)
3. **Task 3: Safari smoke test** - `3e7a0ff` (docs)

## Files Created/Modified

- `.planning/phases/01-fluid-foundation/BUDGET.md` - Count-vs-ms curve, chosen budget + headroom arithmetic, overflow fix evidence, noise floor, soak samples, hitch battery, determinism, Safari section (110 lines)
- `src/sim/mlsMpmSimulator.ts` - `DEFAULT_PARTICLE_COUNT = 262144` export used at startup; `FIXED_POINT_MULTIPLIER` 1e7 → 1e6 with the measured rationale in a comment
- `src/render/particleView.ts` - initial `instanceCount` now reads `sim.numParticles` instead of the old 32768 constant (fresh load renders all default particles)

## Decisions Made

- **Budget = 262144 (= MAX_PARTICLES):** headroom arithmetic 0.8 × 16.67 ms = 13.33 ms bound vs 9.37 ms worst measured step → 44% of the 60fps frame remains for Phase 2/3. Raising the budget later means raising the allocation (~21 MB at 262144), not tuning the solver.
- **DEFAULT_PARTICLE_COUNT placed in `mlsMpmSimulator.ts`** rather than the plan's suggested main.ts/panel: the simulator constructor is where the startup count is applied; main.ts and the panel read `sim.numParticles`, so the constant has one owner. (Plan's `files_modified` listed main.ts/panel.ts; neither needed changes.)
- **1 step/frame confirmed** (research Open Question 2): the high-count instability was overflow, not a substep problem — no 2-substep datapoint needed.
- **Safari method:** safaridriver WebDriver session instead of `open -a Safari` + desktop screenshot (Screen Recording permission not granted to the shell; WebDriver gives in-page screenshots + script eval — stronger evidence, documented in BUDGET.md).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Fixed-point i32 overflow at 262144 left the rest state CFL-pinned**
- **Found during:** Task 1 (sweep: 262144 rest maxV pinned 22.6–24.0 over 60 s, comHeight 0.0324 vs the 0.0498→0.0427 count trend, orange high-|v| surface speckling)
- **Issue:** encoded P2G velocity-momentum contributions overflow i32 during the spawn collapse at ~11 particles/cell (|v| → CFL cap 24; 24 × 1e7 × 10+ contributions > 2.147e9) — research Pitfall 4 exactly
- **Fix:** `FIXED_POINT_MULTIPLIER` 1e7 → 1e6 (10× headroom) after a confirmatory experiment (halving cflFactor at 1e7 made 262144 rest clean, isolating contribution magnitude as the cause)
- **Files modified:** src/sim/mlsMpmSimulator.ts
- **Verification:** 32768 noise floor unchanged (maxV 8.0–10.2, comHeight 0.0499–0.0500); 262144 rest clean (maxV 7.8–16.0, comHeight 0.0419–0.0424 flat, on trend); sim-ms unchanged; full evidence trail in BUDGET.md
- **Committed in:** `b22adfc` (Task 1 commit)

**2. [Rule 1 - Bug] Fresh load rendered only 32768 of the default particles**
- **Found during:** Task 1 (setting the default to 262144)
- **Issue:** `particleView` hard-coded initial `instanceCount = NUM_PARTICLES` (32768); main.ts only syncs it on slider changes, so a fresh load at the new 262144 default would draw 1/8 of the fluid
- **Fix:** initial `instanceCount = sim.numParticles`
- **Files modified:** src/render/particleView.ts
- **Verification:** fresh-load screenshot shows the full dense fluid; HUD particles = 262144
- **Committed in:** `b22adfc` (Task 1 commit)

---

**Total deviations:** 2 auto-fixed (both Rule 1 bugs)
**Impact on plan:** The overflow fix is exactly the class of issue the budget sweep exists to catch — without it the "budget" would have been a count whose rest state was silently corrupt. No scope creep.

## Issues Encountered

- **Chrome window occlusion stalled rAF:** first sweep attempt hung because the headful Chrome window was occluded (macOS occlusion detection suspends rAF). Relaunched with `--disable-backgrounding-occluded-windows --disable-background-timer-throttling` (window-level only — tab-level visibility stayed real for the backgrounding hitch test, confirmed by `document.hidden=true` during test (a)).
- **No Screen Recording / accessibility permissions:** `screencapture` and `osascript` keystrokes are denied for this shell → Safari evidence via safaridriver (better), devtools-open hitch via the documented 800 ms stall + resize proxies.
- **Display context:** the Chrome window sat on a 75 Hz external ultrawide (not the 120 Hz ProMotion panel 01-03's headless runs saw). FPS ceilings read 75; the fixed-timestep controller makes the sim speed refresh-independent, and sim-ms (the budget-driving number) is display-agnostic. Recorded in BUDGET.md.

## Live UAT Evidence (project Verification constraint)

All measurements taken by the agent operating real browsers (headful Chrome 150 via CDP driving the actual lil-gui DOM; real Safari 26.5 via safaridriver). Screenshot bursts prove animation (Chrome slosh sequence during sweep; Safari 2 s collapse pair, byte-differ verified); console captured throughout — only the expected `[diag]` stream, zero errors across a ~40-minute session including the full 10-minute soak.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Phase 1 is complete: all 4 plans executed; SIM-01/02/03 evidence recorded in BUDGET.md; Safari DoD item passed.
- Phase 2 (thermal) inherits: 262144-particle budget with 44% frame headroom, the `[diag]` readback pattern, the per-particle viscosity hook (`dynamicViscosityUniform` line in p2g2), and 10× fixed-point headroom for hotter velocity fields.
- Phase 2 planning is research-flagged: use `/gsd-plan-phase --research-phase 2` (STATE.md blocker note).

## Known Stubs

None. The default count, budget documentation, and all recorded evidence reflect the live simulation.

## Self-Check: PASSED

- `.planning/phases/01-fluid-foundation/BUDGET.md` exists (110 lines, all required sections: count-vs-ms, noise floor, soak, hitch, determinism, Safari)
- Commits `b22adfc`, `17c9e7b`, `3e7a0ff` present in git log
- `npx tsc --noEmit` exit 0; `npm run build` exit 0
- must_haves greps: `count-vs-ms` in BUDGET.md (1), `DEFAULT_PARTICLE` in src/sim/mlsMpmSimulator.ts (4)
- Fresh-load live check: HUD particles readout = 262144 = recorded budget

---
*Phase: 01-fluid-foundation*
*Completed: 2026-07-19*
