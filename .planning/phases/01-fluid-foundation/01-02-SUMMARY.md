---
phase: 01-fluid-foundation
plan: 02
subsystem: simulation
tags: [webgpu, three.js, tsl, mls-mpm, lil-gui, fixed-timestep, cfl]

# Dependency graph
requires:
  - phase: 01-01
    provides: MlsMpmSimulator (5 kernels + deterministic GPU initKernel), particle view, WebGPU-gated app shell
provides:
  - TimeControl fixed-timestep controller (THREE.Timer + connect(document), DT=1/60, accumulator, max 2 steps/frame, backlog dropped)
  - CFL velocity clamp in g2p (cflFactorUniform, default 0.4) — hitch/fixed-point-overflow insurance
  - lil-gui panel (single GUI owner): Pause, Time scale 0.05-1, Step, Reset, Debug folder (cflFactor)
  - Reset path: TimeControl.reset awaits renderer.computeAsync(initKernel) — deterministic clean-oil restore, zero CPU upload
  - Dev-only __uatTime probe (paused/timeScale state) for live UAT
affects: [01-03, 01-04, phase-2, phase-3, phase-4]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - Fixed-timestep accumulator loop — controller grants steps, main.ts stays sole renderer.compute caller
    - GUI controls mutate controller state read each frame (no direct sim calls from GUI)
    - GPU init kernel doubles as Reset (no CPU upload, deterministic)

key-files:
  created:
    - src/controls/timeControl.ts
    - src/ui/panel.ts
  modified:
    - src/main.ts
    - src/sim/mlsMpmSimulator.ts

key-decisions:
  - "CFL clamp applied at end of g2p in grid units: cellSize * GRID_SIZE = 1, so bound is cflFactor / dt — one uniform, no unit conversion"
  - "Single-step runs at DT exactly (not DT * timeScale) per SIM-05 / research Pattern 3"
  - "TimeControl.update(stepFn) callback API: controller decides step count, main.ts owns kernel dispatch"

patterns-established:
  - "Time control: pause gates the accumulator; slow-mo scales the dt uniform (never >1); reset re-runs initKernel"
  - "Live UAT drives the real lil-gui DOM (.lil-controller / .lil-name) over CDP — controls exercised as a user would"

requirements-completed: [SIM-03, SIM-04, SIM-05]

# Metrics
duration: 13min
completed: 2026-07-19
---

# Phase 1 Plan 02: Time Control Summary

**Hitch-proof fixed-timestep loop (DT=1/60 accumulator, max 2 steps/frame, Timer.connect visibility reset) + CFL velocity clamp, with pause/resume/reset/slow-mo/single-step via lil-gui — all proven by live CDP-driven UAT**

## Performance

- **Duration:** 13 min
- **Started:** 2026-07-19T19:50:52Z
- **Completed:** 2026-07-19T20:03:45Z
- **Tasks:** 2
- **Files modified:** 5

## Accomplishments

- Sim speed is now display/hitch independent: `TimeControl` owns a THREE.Timer with `connect(document)` (Page Visibility API), clamps frame delta to 0.1s, grants at most 2 fixed DT steps per frame, and drops any backlog — a hitch becomes brief slow-motion, never an explosion (research Pattern 3, fixes Anti-Pattern 1 inherited from both references)
- CFL clamp in g2p bounds particle speed to `cflFactor * cellSize / dt` (uniform, default 0.4, debug-tunable) — the fixed-point-overflow insurance neither reference has (research Pitfall 4)
- Full run-control shell without reload: Pause (exact freeze — zero compute dispatches, render/orbit still live), Time scale 0.05–1.0 (dt scaling, strictly stability-safe), Step (one DT step per click, paused only), Reset (GPU initKernel re-run via `computeAsync`, deterministic, works paused or running)
- lil-gui panel established as the phase's single GUI owner; cflFactor lives in a collapsed Debug folder ready for plan 01-03's additional knobs

## Task Commits

Each task was committed atomically:

1. **Task 1: Fixed-timestep controller + CFL clamp** - `26e19ac` (feat)
2. **Task 2: Pause / resume / reset / slow-mo / single-step + lil-gui panel** - `449b02b` (feat)

## Files Created/Modified

- `src/controls/timeControl.ts` - TimeControl: Timer + accumulator, paused/timeScale state, requestStep (DT, paused-only), reset (computeAsync(initKernel))
- `src/ui/panel.ts` - lil-gui panel: Pause, Time scale, Step, Reset, Debug/cflFactor
- `src/main.ts` - animation loop delegates stepping to TimeControl; panel wiring; __uatTime dev probe
- `src/sim/mlsMpmSimulator.ts` - cflFactorUniform + CFL magnitude clamp at end of g2p

## Decisions Made

- **CFL clamp in grid units at end of g2p:** velocities are stored in grid units and `cellSize * GRID_SIZE = 1`, so the bound reduces to `cflFactor / dt` — applied after all velocity contributions (gather, gravity, wall spring), directly bounding what P2G scatters next step
- **Single-step at DT exactly** (not `DT * timeScale`) per SIM-05 and research Pattern 3
- **`update(stepFn)` callback API:** the controller decides how many steps run; main.ts remains the sole `renderer.compute` caller per the research responsibility map

## Deviations from Plan

None - plan executed exactly as written. (The dev-only `__uatTime` state probe in main.ts is UAT tooling in the same pattern as plan 01-01's `__uatCamera`, required by the project's live-verification constraint.)

## Issues Encountered

- First single-step UAT attempt showed no pixel change: 3 steps of DT at a near-settled state move particles sub-pixel. Re-ran the check paused mid-collapse (high velocities) — each click then produces a clearly visible increment. Physics correct; test timing was at fault.
- An aggressive orbit drag in the first UAT run pushed the camera to maxPolarAngle where the near wall occludes the settled pool, making reset/time-scale screenshots look empty. Re-ran the full battery in one session with a small drag — all criteria passed. Not a code issue.

## Live UAT Evidence (project Verification constraint)

Performed via CDP-driven Chrome (`--headless=new --enable-unsafe-webgpu --use-angle=metal`, real Metal WebGPU device), driving the actual lil-gui DOM controls; console clean (only Vite HMR debug lines) across all runs.

**Task 1 — hitch battery (sim sloshing throughout):**
- Tab background ~10s: real `visibilitychange` events fired (`hidden` → `visible`, captured in-page); fluid resumed smoothly
- Main-thread stall 1.5s (window-drag-class hitch): busy-wait blocked rAF; fluid continued smoothly after
- Sustained slow frames (devtools-class hitch): 8x CPU throttle for 5s; fluid smooth during and after
- In all cases: no explosion, zero particles ejected (screenshots before/after each hitch + settled shot), post-hitch frame pairs 1s apart all differ (animation alive)

**Task 2 — five controls, one session, no reload:**
- Pause: two screenshots 2s apart pixel-identical (md5 equal); orbit drag while paused moved the camera (polar 1.0933 → 1.0052) and changed the frame while the fluid stayed frozen
- Step: paused mid-collapse, 3 clicks → 4 pairwise-distinct screenshots, one visible increment per click (plus a 30-click cumulative check)
- Resume: fluid flowing again 1s after unpausing
- Time scale: at 0.1 the respawned cloud is barely lower across 2s of screenshots; at 1.0 it collapses from airborne to a floor pool within 1s — much smaller motion deltas at 0.1
- Reset: mid-slosh reset instantly restores the initial spawn/collapse sequence; two independent resets both re-settle to the same level pool (deterministic GPU init)

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- SIM-04 and SIM-05 fully demonstrable live; SIM-03's mechanisms (fixed dt, accumulator clamp, Timer.connect, CFL clamp) all in place — objective 10-min soak measurement is plan 01-04 scope as planned
- Panel is ready to absorb plan 01-03's runtime particle-count slider and sim knobs (uniforms already exist on the simulator)
- TimeControl.reset is the recovery path plan 01-04's diagnostics can invoke after NaN detection

## Known Stubs

None. All controls are fully wired to the live simulation.

## Self-Check: PASSED

- `src/controls/timeControl.ts`, `src/ui/panel.ts` exist on disk; `src/main.ts`, `src/sim/mlsMpmSimulator.ts` modified as specified
- Task commits `26e19ac` and `449b02b` present in git log
- `npx tsc --noEmit && npm run build` exit 0; must_haves greps pass (connect=2, cfl=10, GUI=4, computeAsync in timeControl.ts, timeControl in main.ts)
- Live UAT evidence captured for both tasks (hitch battery + all five controls)
