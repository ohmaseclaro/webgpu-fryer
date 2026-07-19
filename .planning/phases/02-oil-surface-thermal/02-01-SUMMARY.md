---
phase: 02-oil-surface-thermal
plan: 01
subsystem: simulation
tags: [thermal-mpm, boussinesq, viscosity, tsl, webgpu, lil-gui]

# Dependency graph
requires:
  - phase: 01-fluid-foundation
    provides: verified 5-kernel MLS-MPM chain, 262144 budget (13.33 ms bound), [diag] readback pattern, p2g2 viscosity hook, 10x fixed-point headroom
provides:
  - "Particle-carried normalized temperature T in [0,1] ≡ 20–200 °C through the full P2G/G2P chain (5th atomic cell channel)"
  - "thermalKernel between updateGrid and g2p: 6-neighbor diffusion + heater-floor BC + free-surface cooling BC (both — Rayleigh–Bénard gradient maintained)"
  - "Boussinesq buoyancy on grid vy (buoyancyUniform, default 30 grid-units/s²)"
  - "mu(T) = min(muHot·ratio^(1−T), muMax) live in p2g2 (defaults 0.05 / 20 / 1.0)"
  - "Oil temperature (°C) dial 20–200 at panel top level; 8 thermal tunables + particle color mode in Debug folder"
  - "Particle temperature heatmap (uniform-driven select, deep blue → gold → red-orange), diag meanT channel"
  - "sim.gridTempNew exposed for the plan 02-02+ temperature slice view"
affects: [02-02 thermal tuning, 02-03 surface rendering, phase-3 coupling, phase-4 bubbles]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Thermal is not a module: extra fields on existing buffers, extra terms in existing kernels, one new grid pass"
    - "Normalized-units rule: no Celsius-scale value ever crosses into a kernel; °C mapping lives only at the GUI boundary"
    - "Uniform-driven view toggles (color-mode select) — no material rebuild"

key-files:
  created: []
  modified:
    - src/sim/mlsMpmSimulator.ts
    - src/render/particleView.ts
    - src/ui/panel.ts
    - src/main.ts

key-decisions:
  - "Thermal starting constants: kHeat 3 /s, kCool 2 /s, alpha 2, buoyancy 30, tempPicBlend 0.05, muHot 0.05, viscosityColdRatio 20, muMax 1.0 — all live GUI knobs, tuned in 02-02"
  - "DYNAMIC_VISCOSITY constant + dynamicViscosityUniform removed — fully replaced by the mu(T) triple (muHot/ratio/muMax)"
  - "createParticleView returns { points, colorModeUniform } so the toggle is a uniform write (no material rebuild)"

patterns-established:
  - "Hot-state sim-ms measured quietly (no CDP screenshots) — catch-up 2-step frames otherwise pollute the max"

requirements-completed: [HEAT-01, HEAT-02, HEAT-03, HEAT-05]

# Metrics
duration: 16min
completed: 2026-07-19
---

# Phase 2 Plan 01: Thermal Field Through the MLS-MPM Chain Summary

**Normalized temperature field threaded through the verified 5-kernel chain (scatter → diffuse + heater/cooling BCs → FLIP gather), Boussinesq buoyancy, mu(T) in p2g2, a live 20–200 °C dial and a particle heatmap — live-UAT'd both directions with meanT tracking the dial and hot sim-ms max 12.32 ms vs the 13.33 ms bound.**

## Performance

- **Duration:** 16 min
- **Started:** 2026-07-19T21:51:36Z
- **Completed:** 2026-07-19T22:07:44Z
- **Tasks:** 2
- **Files modified:** 4

## Accomplishments

- **Full thermal transport machinery (HEAT-02 core):** particle-carried T (normalized [0,1] ≡ 20–200 °C — Celsius never enters a kernel), mass-weighted T scatter as a 5th atomic cell channel in p2g1, grid decode + Boussinesq buoyancy in updateGrid, a new `thermalKernel` (6-neighbor explicit diffusion, heater-floor BC at y == WALL_CELLS, free-surface cooling where the +y neighbor is empty — BOTH BCs, the Rayleigh–Bénard make-or-break), and a FLIP temperature gather with 5% PIC blend in g2p, clamped [0, 1.05] at both write points.
- **HEAT-01 proven live:** dial 20 → 200 °C: diag meanT 0 → 0.6915 within ~24 s, no reload/restart; dial back to 20 °C: meanT 0.70 → 0.0000 within ~35 s — the decay proves the surface-cooling term actively removes heat (not just heater-off).
- **HEAT-03 machinery live:** p2g2's constant viscosity replaced by per-particle `mu = min(muHot·ratio^(1−T), muMax)`; cold end (mu capped at 1.0, 10× Phase 1's 0.1) passes a 2-minute rest soak at the Phase 1 noise floor — the research Pitfall 3 stability check.
- **HEAT-05 partial:** particle temperature color mode (deep blue → gold → red-orange), uniform-driven select — burst screenshots show gold plume speckle erupting through blue ambient surface, then uniform gold (grid slice view is a later plan).
- **Budget holds:** hot steady-state sim-ms at 262144 (quiet sampling, GPU timestamp-query): p50 11.01 / p90 11.80 / **max 12.32 ms ≤ 13.33 ms bound** (research estimate was 10.9–11.9). Cold: p50 10.81 / max 11.86 ms. No particle-count reduction needed.

## Task Commits

1. **Task 1: Temperature field through the 5-kernel chain + thermal kernel + mu(T)** - `8ead304` (feat)
2. **Task 2: Temperature dial, thermal tunables, particle heatmap color mode — live UAT** - `9018560` (feat)

## Files Created/Modified

- `src/sim/mlsMpmSimulator.ts` - temperature on the particle struct, temp atomic channel, gridTempP2G/gridTempNew float buffers, thermalKernel, buoyancy, mu(T), 9 thermal uniforms, diag meanT
- `src/render/particleView.ts` - color-mode switch (|v| ramp vs temperature ramp) via uniform-driven select; returns { points, colorModeUniform }
- `src/ui/panel.ts` - top-level "Oil temperature (°C)" dial (writes (v−20)/180), Debug knobs for all 8 thermal tunables, particle-colors dropdown, meanT readout
- `src/main.ts` - wiring for thermal uniforms/color mode, meanT in the [diag] line and diagnostics mirror

## Decisions Made

- Starting constants (all GUI-tunable, 02-02 tunes them): kHeat 3 /s, kCool 2 /s (plan prescribed order 1–5 /s), alpha 2 (bound ≤ 10), buoyancy 30 (research range 10–50), tempPicBlend 0.05, muHot 0.05, viscosityColdRatio 20, muMax 1.0.
- Removed `DYNAMIC_VISCOSITY`/`dynamicViscosityUniform` entirely rather than keeping a dead uniform — mu(T) is the only viscosity path now.
- `gridTempNew` exposed as a readonly simulator field for the upcoming slice view (research Pattern 5).

## Deviations from Plan

**1. [Minor - scope note] Task 1 also modified src/main.ts**
- **Found during:** Task 1 (diag)
- **Issue:** Task 1's acceptance criterion "Diag line includes meanT" requires the `[diag]` console.log line, which lives in main.ts, while the task's files list named only mlsMpmSimulator.ts
- **Fix:** grew the log line in main.ts within Task 1's commit (main.ts is in the plan's files_modified overall)
- **Files modified:** src/main.ts
- **Verification:** live [diag] stream shows `meanT=` in every sample
- **Committed in:** `8ead304`

---

**Total deviations:** 1 (scope note only — no Rule 1–4 deviations)
**Impact on plan:** None. Plan executed as written; all prescribed constants and patterns used verbatim.

## Issues Encountered

- **Catch-up frames pollute naive sim-ms sampling:** frames where TimeControl grants 2 fixed steps (hitches caused by CDP screenshot/eval traffic) read ~16.6 ms on the compute timestamp. Resolved by measuring sim-ms in a quiet window (no screenshots): hot max 12.32 ms is the honest steady-state number, consistent with cold max 11.86 + thermal deltas.
- **lil-gui 0.21 DOM classes:** controllers use `lil-controller`/`lil-name` (not Phase-1-era `.controller`/`.name`); the UAT driver was updated to match before driving the real DOM.

## Live UAT Evidence (project Verification constraint)

All checks performed by the agent driving headful Chrome via CDP against the real lil-gui DOM (Phase 1 method), at 262144 particles, GPU timestamp-query timings:

- **(a) Cold rest, 120 s, dial 20 °C:** 334 settled [diag] samples — maxV in [5.15, 17.2] (bound 2× floor = 25.9), nanCount 0 in all, comHeight 0.0417–0.0424 (Phase 1: ~0.0419), meanT 0.0000 throughout. Thermal additions inject no energy at rest.
- **(b) Hot, dial → 200 °C, temperature colors:** 12 burst screenshots ~1 s apart — hot-00 shows gold plume speckle erupting through the blue ambient surface (floor-up arrival), hot-01/02 show the speckle pattern shifting frame-to-frame (motion), hot-03+ near-uniform gold; meanT 0 → 0.6915 in ~24 s, plateau ~0.694–0.71; maxV at plateau 6.9–9.5 (far below the CFL cap 24 — no clamp-artifact convection, Pitfall 4 check).
- **(c) Cool-down, dial → 20 °C:** meanT 0.70 → 0.0000 within ~35 s; rest state returns to the floor (maxV 8.2–8.9, comHeight 0.0419–0.0420); cooled screenshot uniform deep blue at 76 FPS.
- **(d) Console:** only the [diag] stream + vite connect debug lines across the whole session — zero errors, warnings, exceptions.
- **(e) Hot sim-ms at 262144 (quiet, 60 samples/30 s):** p50 11.010 / p90 11.796 / max 12.321 ms ≤ 13.33 ms bound. PASS — no budget action needed.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Ready for 02-02 (thermal tuning: convection cells in the slice view, buoyancy/kHeat/kCool/mu-curve pass criteria) — every constant is a live knob and `gridTempNew` is exposed for the slice view.
- Note for 02-02: with the starting constants the basin heats to meanT ~0.69 plateau in ~25 s and cools in ~35 s; heat transport floor→surface is fast at this shallow oil depth. Steady-state gradient (and hence sustained cells) needs the tuning pass.
- Safari smoke test (phase DoD) not yet run this phase — belongs in the phase's closing plan.

## Known Stubs

None. The dial, tunables, heatmap, and diag meanT are all wired to the live simulation.

## Self-Check: PASSED

- `.planning/phases/02-oil-surface-thermal/02-01-SUMMARY.md` exists
- Commits `8ead304`, `9018560` present in git log
- `npx tsc --noEmit` exit 0 (TypeScript 5.9.3); `npm run build` exit 0
- must_haves greps: `thermalKernel` in mlsMpmSimulator.ts (6), `gridTempNew` (6), `viscosityColdRatio` (2), `temperature` in panel.ts (5), `select` in particleView.ts (3)
- Live UAT re-verified at close: diag `maxV=11.19 nanCount=0 comHeight=0.0422 meanT=0` at 20 °C after the full hot/cool cycle

---
*Phase: 02-oil-surface-thermal*
*Completed: 2026-07-19*
