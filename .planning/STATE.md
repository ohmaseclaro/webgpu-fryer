---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: milestone_complete
stopped_at: Milestone complete (Phase 4 was final phase)
last_updated: 2026-07-20T16:37:14.210Z
last_activity: 2026-07-20
progress:
  total_phases: 4
  completed_phases: 4
  total_plans: 18
  completed_plans: 18
  percent: 100
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-07-19)

**Core value:** The oil's behavior emerges naturally from real physical simulation — heating, convection, bubbling, splashing, buoyancy, and wave propagation are all simulated, never canned.
**Current focus:** Milestone complete

## Current Position

Phase: 4
Plan: Not started
Status: Milestone complete
Last activity: 2026-07-20

Progress: [██████████] 100% — v1.0 milestone complete (4/4 phases, 18/18 plans)

## Performance Metrics

**Velocity:**

- Total plans completed: 18
- Average duration: -
- Total execution time: 0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| 1 | 4 | - | - |
| 2 | 4 | - | - |
| 3 | 5 | - | - |
| 4 | 5 | - | - |

**Recent Trend:**

- Last 5 plans: -
- Trend: -

*Updated after each plan completion*
| Phase 01 P01 | 23 min | 2 tasks | 9 files |
| Phase 01-fluid-foundation P02 | 13 min | 2 tasks | 5 files |
| Phase 01 P03 | 22 min | 3 tasks | 5 files |
| Phase 01 P04 | 42 min | 3 tasks | 3 files |
| Phase 02 P01 | 16 min | 2 tasks | 4 files |
| Phase 02 P02 | 45 min | 2 tasks | 4 files |
| Phase 02 P03 | 23 min | 2 tasks | 3 files |
| Phase 02 P04 | 53 min | 3 tasks | 3 files |
| Phase 03 P01 | 16 min | 3 tasks | 5 files |
| Phase 03 P02 | 150 min | 3 tasks | 3 files |

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- Roadmap: MLS-MPM (not SPH/PBF/FLIP) as default transfer scheme — final confirmation in Phase 1 solver spike
- Roadmap: GPU-resident 6-DOF integrator as default coupling path; Rapier only if Phase 3 trigger fires (see research/SUMMARY.md Reconciled Tensions)
- Roadmap: bubbles are secondary particles, never a second fluid phase (locked)
- Roadmap: Phase 1's measured particle budget on the target Mac gates all later phase scopes
- [Phase 01-01]: TypeScript pinned 5.9.3 — TS 7.0.2 native compiler hangs (>6 min, 5 GB RSS) on deep TSL generic chains; fallback pre-authorized by research
- [Phase 01-01]: Wall band unified on fluid cells [2,62] — Grid BCs, particle clamp, rounded-box force, and basin mesh must share the 2/64 and 62/64 planes (research Pitfall 7)
- [Phase 01-02]: CFL clamp at end of g2p in grid units (bound = cflFactor/dt); single-step runs at DT exactly; TimeControl grants steps, main.ts stays sole compute caller — Research Pattern 3/Pitfall 4; SIM-05; responsibility map
- [Phase 01-03]: r185 kernel.count alone re-derives dispatch size; flow's updateDispatchCount() no longer exists — Verified in WebGPUBackend.js; bounds-check uniform tracks count via onObjectUpdate
- [Phase 01-03]: Rounded-box soft surface sits 1 cell inside the hard position clamp — Both at the same planes wedged corner particles into a CFL-cap velocity ratchet at rest (found via diag readback; matches official example's strict ordering)
- [Phase 01-03]: Rest-state noise floor recorded: maxV ~8.5 grid units/s, comHeight flat to 4 decimals, nanCount 0 — Empirical floor for plan 01-04 soak pass/fail (research Open Question 3); cell-level velocity field ~0, outliers are single particles
- [Phase 01-04]: Budget = 262144 = MAX_PARTICLES: every tested count holds 60fps (worst sim step 9.37ms vs 13.33ms 20%-headroom bound); cap is the pre-allocated buffer, not the GPU — 8-point sweep on the target M3 Max, research A2 confirmed
- [Phase 01-04]: FIXED_POINT_MULTIPLIER 1e7 -> 1e6: i32 overflow at 262144 left rest state CFL-pinned; 1e6 gives 10x headroom with noise floor unchanged — cflFactor-halving experiment isolated contribution magnitude as the cause (research Pitfall 4)
- [Phase 01-04]: Soak noise floor at the budget: maxV in [7.27, 12.94] grid-units/s at 262144; soak pass bound is 2x floor; Safari 26.5 has timestamp-query and matches Chrome comHeight exactly — Recorded in BUDGET.md for later phases' regression checks
- [Phase 02-01]: Thermal starting constants all live GUI knobs: kHeat 3, kCool 2, alpha 2, buoyancy 30, tempPicBlend 0.05, muHot 0.05, viscosityColdRatio 20, muMax 1.0 — Chosen within plan-prescribed ranges; 02-02 tunes for sustained convection cells. Hot sim-ms max 12.32ms vs 13.33ms bound — no budget action.
- [Phase 02-02]: Tuned thermal defaults: buoyancy 40, kHeat 6, kCool 6, alpha 1 — sustained Rayleigh-Benard cells 6.5 min at fixed dial, meanT plateau 0.87, plumes cruise 6.4-11.0 vs CFL cap 24 — Strong symmetric BCs + low alpha preserve boundary layers; buoyancy 60 with weak BCs over-mixes (it2 washout); cold soak clean at final set
- [Phase 02-03]: SSF wall z-order via depth-only basin occluder (renderOrder -1, colorWrite off) — sharing a DepthTexture across two render targets breaks r185's WebGPU backend on resize (destroyed-texture submits) — Same z-order result with zero backend fragility; found via live-UAT resize test
- [Phase 02-03]: Narrow-range filter constants are radius-relative: depthThreshold 10xR, mu 3xR, blurFilterSize 12 — Splash's own ratios reproduced its tuning in the [0,1] world with no retune; TSL Loop handled the mutable-threshold filter, wgslFn fallback unused — Splash's 6.0/1.8 literals are 10x/3x of its 0.6 particle radius — the rescale is structural (uniform x uniform), not a magic number
- [Phase 02-04]: Perf gates on multi-pass frames use rAF frame-delta ground truth — renderer.info render pass-sum timestamps overlap on Apple TBDR and overcount multi-pass frames 3-4x (particle single-pass reads honest baseline)
- [Phase 02-04]: Additive accumulation into r-only float targets requires CustomBlending One/One — THREE.AdditiveBlending SrcAlpha factor is invalid without an alpha channel in the fragment output (Dawn)
- [Phase 02-04]: Golden look = Beer-Lambert sigmaGold(0.12,0.55,1.6) x density 1 PLUS a golden in-scatter term; refractionStrength 0.05 = Splash's 3 world-rescaled (/64); pmremTexture needs explicit level(0) outside lighting contexts
- [Phase 03-01]: Body struct field named alive, not active — active is a WGSL reserved keyword and fails CreateShaderModule (tsc/build stay green; only the live browser surfaces it) — Found live in 03-01 UAT; applies to every future TSL struct field
- [Phase 03-02]: Fluid recalibrated (Option A, coordinator-approved): REST_DENSITY 12 -> 3.0 at 262144 (= spawn-lattice density) — settled pool 2.5 -> ~11 cells; depths >= 14 cells unstable at the fixed budget. Old Phase-1 comHeight/noise baselines superseded; re-baseline in 03-03.
- [Phase 03-02]: couplingDensityFloor 2.0: light bodies exchange at max(relDensity, floor)*restDensity (true mass keeps gravity/inertia) — the research's hard-BC stiffening fallback in continuous momentum-conserving form; float/sink/bob emerge with zero explicit forces.
- [Phase 03-02]: Exchange velocities CFL-clamped in the shared solidSample() emitter (overflow guard + grid-representable consistency); pushStiffness 40 — 20 plateaus at ~235 interior particles.

### Pending Todos

None yet.

### Blockers/Concerns

- Phase 1: measured 60fps particle budget is the load-bearing number — later phases re-budget if it moves
- Phase 2 (thermal) and Phase 3 (coupling) are research-flagged: use `/gsd-plan-phase --research-phase` for both
- Safari/Metal smoke test belongs in every phase's definition of done (develop in Chrome, verify Safari)

## Deferred Items

Items acknowledged and carried forward from previous milestone close:

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| *(none)* | | | |

## Session Continuity

Last session: 2026-07-20T11:43:23.240Z
Stopped at: Completed 03-01-PLAN.md
Resume file: None
