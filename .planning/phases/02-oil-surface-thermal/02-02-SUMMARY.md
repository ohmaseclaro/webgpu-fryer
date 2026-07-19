---
phase: 02-oil-surface-thermal
plan: 02
subsystem: simulation
tags: [heatmap, convection, rayleigh-benard, tuning, tsl, webgpu]

# Dependency graph
requires:
  - phase: 02-oil-surface-thermal
    provides: "02-01 thermal field through the 5-kernel chain, gridTempNew buffer, thermal GUI knobs, diag meanT"
  - phase: 01-fluid-foundation
    provides: "262144 budget (13.33 ms bound), noise floor 12.94 / soak bound 25.9, CFL cap 24, CDP live-UAT method"
provides:
  - "tempSliceView.ts: grid-temperature center-slice heatmap reading gridTempNew (HEAT-05 closer), Debug toggle"
  - "Tuned thermal defaults producing sustained emergent Rayleigh-Benard convection cells: buoyancy 40, kHeat 6, kCool 6, alpha 1"
  - "HEAT-02 exit-gate evidence: cells visible after 6.5 min at fixed dial, plumes cruise 6.4-11.0 << CFL cap 24"
  - "HEAT-03 behavioral evidence: hot surface 4.6x (raw) / 9.0x (coherent) livelier than cold in 1-s burst pairs"
  - "dev-only __uatCameraSet(px,py,pz,tx,ty,tz) camera pin for deterministic UAT screenshots"
affects: [02-03 surface rendering, 02-04 phase close, phase-3 coupling, phase-4 bubbles]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Debug overlay views: depthTest-off + transparent + renderOrder 10 so the particle cloud cannot occlude a field heatmap"
    - "Convection tuning grammar: strong symmetric BCs (kHeat = kCool) + low alpha preserve the boundary layers cells feed on; buoyancy tunes vigor against the maxV<=12 clamp guard"
    - "UAT anti-throttling: Chrome must be launched with --disable-backgrounding-occluded-windows (JS visibility spoof does NOT stop rAF throttling)"

key-files:
  created:
    - src/render/tempSliceView.ts
  modified:
    - src/ui/panel.ts
    - src/main.ts
    - src/sim/mlsMpmSimulator.ts

key-decisions:
  - "Tuned thermal defaults: buoyancy 40, kHeat 6, kCool 6, alpha 1 (tempPicBlend 0.05, muHot 0.05, viscosityColdRatio 20, muMax 1.0 unchanged) — sustained cells with meanT plateau ~0.87 and unclamped plumes"
  - "Slice renders as depthTest-off transparent overlay (renderOrder 10) — a debug heatmap must not be occluded by the particle cloud it explains"
  - "tempPicBlend stays 0.05: the 0.1 A/B showed no visible speckle improvement; surface mottling is coherent cooled-skin material, not FLIP noise"
  - "HEAT-03 contrast evidenced primarily in temperature-color pairs: velocity-color pixel diffs are dominated by the Phase 1 per-particle rest jitter floor in BOTH states"

patterns-established:
  - "Field-vs-view separation: the slice view invents no masking — empty-cell darkness comes from thermalKernel's 0-write (Pitfall 8b hygiene lives in the kernel, once)"

requirements-completed: [HEAT-02, HEAT-03, HEAT-05]

# Metrics
duration: 45min
completed: 2026-07-19
---

# Phase 2 Plan 02: Temperature Slice Heatmap + Convection Tuning Summary

**Grid-temperature slice heatmap (HEAT-05 closer) plus an empirical convection-tuning pass landing buoyancy 40 / kHeat 6 / kCool 6 / alpha 1 as code defaults — genuinely observed 6.5 minutes of sustained, unclamped Rayleigh-Bénard cells at a fixed 200 °C dial.**

## Performance

- **Duration:** 45 min
- **Started:** 2026-07-19T22:10:56Z
- **Completed:** 2026-07-19T22:56:19Z
- **Tasks:** 2
- **Files modified:** 4

## Accomplishments

- **HEAT-05 complete:** `tempSliceView.ts` — a z-normal center-slice plane whose fragments map world position → cell index → `gridTempNew` (velocityView's index arithmetic, decimation-free), same deep-blue→gold→red-orange ramp as the particle heatmap, toggled live from the Debug folder. Rendered as a depthTest-off transparent overlay so the particle cloud can't occlude the cell structure the view exists to show. Empty cells render dark purely because thermalKernel writes 0 there — the view adds no masking of its own.
- **HEAT-02 exit-gate evidence (the phase's make-or-break):** with the tuned constants, a fresh cold reset heated to a fixed 200 °C dial held **6.5 real minutes**: slice screenshots at t=30 s/2:00/3:30/**5:00**/**6:30** all show distinct rising plume columns alternating with pale cooled troughs — layout different in every frame (live dynamics, not a frozen pattern). meanT plateaued at 0.865–0.887 the whole run (the surface-cooling term holds the driving gradient — the basin never goes uniform-hot).
- **Unclamped physics:** across the entire 6.5-min run maxV cruised **6.4–11.0 grid-units/s (max 11.03)** — under half the CFL cap 24; no clamp-artifact convection (Pitfall 4 check).
- **Cold stability at full speed:** timeScale 1 verified, 2-min rest soak at dial 20: **maxV max 10.19 ≤ 25.9 bound** (inside the Phase 1 noise-floor band [7.27, 12.94]), nanCount 0 in all 13 samples, comHeight flat [0.0419, 0.0422].
- **HEAT-03 behavioral contrast:** 1-s temperature-color burst pairs — hot pair mean|pixel diff| 9.02 vs cold 1.97 (**4.58x raw**, **8.96x** after blur-4 which suppresses per-particle flicker); visually: hot = mottled orange surface with a migrating plume mound, cold = uniform static deep blue.
- **Budget intact:** hot sim-ms readout ranged ~9.7–11.3 ms through the session (≤ 13.33 ms bound); no budget action needed.

## Final Parameter Manifest (code defaults, fresh load reproduces)

| Constant | 02-01 start | **02-02 final** | Rationale |
|---|---|---|---|
| buoyancy | 30 | **40** | Vigor up while plumes cruise ≤ 11 (guard ≤ ~12); 60 with weak BCs over-mixed the bulk isothermal |
| kHeat | 3 | **6** | Stronger floor boundary layer feeds the plumes |
| kCool | 2 | **6** | Stronger skin cooling; with kHeat 6 holds meanT plateau at 0.87, not 1.0 |
| alpha | 2 | **1** | Diffusion smears the thermal boundary layers the cells feed on |
| tempPicBlend | 0.05 | 0.05 | 0.1 A/B showed no speckle improvement; less PIC = sharper gradients |
| muHot | 0.05 | 0.05 | unchanged |
| viscosityColdRatio | 20 | 20 | unchanged |
| muMax | 1.0 | 1.0 | unchanged (cold soak re-verified at final set) |

Fresh-load check after committing defaults: GUI reads 40/6/6/1/0.05/0.05/20/1, dial 200 with zero knob-touching reproduces the cells (meanT 0.874 plateau, maxV 5.8–10.2, `freshload-slice.png`), console clean.

## Six Criteria — Evidence

- **(a) CELLS, NOT UNIFORM — PASS.** Slice screenshots (`plume-seq-*.png`, `sus-t300.png`, `sus-t390.png`, `freshload-slice.png`): distinct warm rising plume columns with bulging tops, alternating with pale cooled troughs where skin material descends — cell structure, not a flat gradient or uniform gold.
- **(b) UNCLAMPED PHYSICS — PASS.** Quoted diag over the 6.5-min run: maxV samples 6.37–11.03 (26 samples every 15 s), never pinned, well under half the CFL cap 24; plume speeds visibly varied (no identical-speed clamp signature).
- **(c) SUSTAINED — PASS (real 6.5-minute observation).** Dial fixed at 200 °C from t=0 (cold reset) to t=390 s; cells still visible in the t=300 s and t=390 s slices with layouts different from t=120 s (alive, not frozen); meanT flat at 0.865–0.887 (gradient maintained by kCool — the Pitfall 5 failure mode does not occur).
- **(d) COLD STABILITY — PASS.** timeScale 1 confirmed via `__uatTime()` before the soak; 2-min soak diag: maxV 8.11–10.19 (bound 25.9), nanCount 0 × 13, comHeight [0.0419, 0.0422] flat, meanT 0.0000.
- **(e) HOT/COLD CONTRAST — PASS.** Temperature-color 1-s pairs (`c3-hot-T-*.png` vs `c3-cold-T-*.png`): 4.58x raw / 8.96x blurred pixel-motion ratio; hot pair shows the plume mound and gold patch layout visibly shifting in 1 s, cold pair is uniform blue and near-identical. Supporting: velocity-color pairs after a deep cold settle give 1.45x at the coherent (blur-4) scale — raw point-sprite diffs are jitter-floor-dominated in both states (documented below).
- **(f) NOISE CHECK — PASS (observation note).** No salt-and-pepper particle-T speckle: surface mottling is spatially coherent cooled-skin material being entrained by the churn (pale patches move as connected regions); an A/B raising tempPicBlend to 0.1 produced no visible smoothing, so 0.05 stands; no buoyancy jitter at rest (cold soak clean, meanT 0).

## Task Commits

1. **Task 1: Temperature slice heatmap view** - `63cc477` (feat)
2. **Task 2: Convection tuning pass; lock defaults** - `635af9b` (feat)

## Files Created/Modified

- `src/render/tempSliceView.ts` - z-normal grid-temperature slice plane, gridTempNew consumer, depthTest-off overlay
- `src/ui/panel.ts` - "Temperature slice" toggle in the Debug folder
- `src/main.ts` - slice view wiring; dev-only `__uatCameraSet` camera pin
- `src/sim/mlsMpmSimulator.ts` - tuned thermal uniform defaults (buoyancy 40, kHeat 6, kCool 6, alpha 1) + tuning rationale comment

## Decisions Made

- **Tuning grammar discovered empirically:** visible sustained cells need strong *symmetric* BCs (kHeat 6 / kCool 6) + low diffusion (alpha 1); the baseline (3/2/2) sustained motion but mixed near-uniform gold, and buoyancy 60 with weak BCs over-mixed (iteration log: baseline → it1 kCool 6/alpha 1 first structure → it2 buoyancy 60 washout → it3b kHeat 6 + buoyancy 40 distinct cells → it4 buoyancy 50 no better → locked it3b).
- **Surprising intermediate finding:** raising kCool alone barely lowers the plateau — surface loss is *transport-limited*; the skin is already pinned cold, so the plateau responds to alpha (diffusive transport) and convective overturn, not kCool magnitude.
- Slice overlay (depthTest off, transparent, renderOrder 10) over strict in-scene depth: legibility of the debug field beats physical occlusion for this view.
- tempPicBlend 0.05 retained after the prescribed 0.1 A/B (Pitfall 9 remedy order followed; no improvement observed).

## Deviations from Plan

**1. [Minor - scope note] Task 1 also touched main.ts for UAT camera machinery**
- **Found during:** Task 1 live verification
- **Issue:** stray real-mouse orbits on the headful Chrome window contaminated CDP screenshots (camera drifted top-down mid-run)
- **Fix:** dev-only `__uatCameraSet` helper (same family as the existing `__uatDiag`/`__uatHud` dev block) pins the camera before every screenshot
- **Files modified:** src/main.ts (already in the plan's files_modified)
- **Verification:** all subsequent screenshot sets framed identically
- **Committed in:** `63cc477`

---

**Total deviations:** 1 (scope note only — no Rule 1–4 deviations)
**Impact on plan:** None. All prescribed patterns and remedy orders followed.

## Issues Encountered

- **rAF occlusion throttling froze the sim mid-iteration:** the `document.visibilityState` spoof from the plan instructions makes the *report* read "visible" but does not stop Chrome throttling rAF for an occluded window (it3 diag returned identical values for 60 s). Resolved by relaunching Chrome with `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` — after which the 6.5-min unattended run sampled cleanly.
- **First cold contrast pair was slosh-contaminated:** the cooldown contraction (comHeight 0.045→0.042) excites a slow standing slosh; a pair taken minutes later still showed MORE coherent frame-to-frame change than the hot pair (blur-4 ratio 0.57x). Retaken after a fresh reset + 90 s settle: velocity-mode coherent ratio 1.45x hot-favored.
- **Velocity-color pixel diffs cannot evidence (e) alone:** the Phase 1 per-particle rest jitter floor (maxV ~9–10 outliers) produces 1-s point-sprite diffs of the same raw magnitude as hot convection churn (0.93–1.11x). The temperature-color pairs isolate the *transported field* and give the unambiguous 4.58x/8.96x contrast; documented so 02-03's SSF surface (a smooth reconstructed surface, no sprite flicker) can revisit surface-geometry motion contrast.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- HEAT-02/03/05 all have exit-gate evidence; thermal side of Phase 2 is done. 02-03 (SSF surface rendering) can proceed against a sim whose hot/cold behavior is locked and reproducible from code defaults.
- Note for 02-03: the smooth SSF surface should make hot-vs-cold *geometry* motion contrast far more legible than the point-sprite view (no per-particle flicker); consider re-shooting the HEAT-03 pairs on the surface renderer for the phase close.
- Safari smoke test (phase DoD) still pending — belongs in the phase's closing plan (02-04).

## Known Stubs

None. The slice view, tuned defaults, and all evidence paths are wired to the live simulation.

## Self-Check: PASSED

- `src/render/tempSliceView.ts` exists (65 lines, 3 `gridTempNew` references)
- Commits `63cc477`, `635af9b` in git log
- `npx tsc --noEmit && npm run build` exit 0 (TypeScript 5.9.3)
- Fresh-load defaults verified in-browser: buoyancy 40, kHeat 6, kCool 6, alpha 1
- Live diag at close: maxV 8.86, nanCount 0, meanT 0.874 at dial 200 (sustained convection active)
- Console: zero errors/warnings/exceptions across every UAT session in this plan

---
*Phase: 02-oil-surface-thermal*
*Completed: 2026-07-19*
