---
phase: 03-objects-two-way-coupling
plan: 02
subsystem: simulation
tags: [mls-mpm, two-way-coupling, cpic, buoyancy, fixed-point-atomics, sdf, rest-density, tsl]

# Dependency graph
requires:
  - phase: 03-objects-two-way-coupling
    provides: "03-01 body/bins buffers, spawn/clear kernels, ballistic rigidIntegrate, bodyView, drop buttons, sdf.ts helpers"
  - phase: 02-oil-surface-thermal
    provides: "thermal chain (gridTempNew), SSF surface, perf baselines, CDP live-UAT method"
  - phase: 01-fluid-foundation
    provides: "MLS-MPM chain, bsplineWeights/encodeFixedPoint/cellPtrOf, CFL clamp, diag readback"
provides:
  - "solidScatter: body mass/momentum/temperature → shared grid atomics (32k threads, SDF-culled 16³ lattice, CFL-clamped exchange velocity), dispatched between p2g1 and p2g2"
  - "solidGather: mixed grid state → per-body fixed-point bins (impulse/angImp/heat/submergedMass at 1e3/1e2/1e3/1e3 scales, documented headroom), after thermalKernel before g2p"
  - "rigidIntegrate bin decode: impulse·invMass, ω += R·diag(invI)·Rᵀ·angImp (gyroscopic dropped), T_body relaxation, bins zeroed per substep"
  - "g2p particle-vs-body pushout: uniform-bounded loop, bounding-sphere early-out, predictive SDF velocity correction (pushStiffness 40)"
  - "RECALIBRATED FLUID: REST_DENSITY 3.0@262144 (≈ spawn-lattice density) → ~11-cell pool (surface ≈ y13), replaces the 2.5-cell compressed puddle"
  - "couplingDensityFloor 2.0: light bodies exchange at floored density (continuous hard-BC stiffening fallback) — floats emerge without any explicit force"
  - "maxBodyV diag channel + __uatStep/__uatSim determinism probes"
affects: [03-03 settle diagnostics, 03-04, 03-05 aim-and-throw, phase-4 shapes/bubbles]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Shared solidSample() emitter for scatter AND gather — the exchange references one CFL-clamped v_s, equal-opposite by construction"
    - "Exchange velocities live in grid-representable (CFL-bounded) velocity space — also the i32 overflow guard on shared cell atomics"
    - "Coupling knobs are exchange-side only: couplingDensityFloor/pushStiffness never touch gravity or true inertia"
    - "restDensity ≈ spawn-lattice density: the deterministic spawn state IS the rest state (no collapse artifact)"

key-files:
  created: []
  modified:
    - src/sim/mlsMpmSimulator.ts
    - src/main.ts
    - src/ui/panel.ts

key-decisions:
  - "Fluid recalibrated (coordinator-approved Option A): REST_DENSITY reference 1.5@32768 → 3.0@262144 (= spawn density); pool 2.5 → 11 cells; 15-19-cell depths measured unstable at the fixed particle budget"
  - "couplingDensityFloor 2.0 added: pure mass-share mixing delivers only ~25% of Archimedes to a ρ0.5 body (grounded at every depth); the floor is the research's hard-BC stiffening fallback in continuous, momentum-conserving form — NOT an explicit buoyancy force"
  - "pushStiffness 40 (not 20): pushout acts via next-substep scattered momentum, diluted by body node mass — 20 plateaus at ~235 interior particles, 40 holds deep interior at zero"
  - "Thermal constants UNCHANGED at the new depth: convection re-verified live (meanT plateau 0.87 = Phase 2's value; slice view shows hot floor + stratified structure)"

patterns-established:
  - "Blocked-mechanism debugging: read grid/bins/particle buffers directly via __uatSim + getArrayBufferAsync instead of inferring from visuals"
  - "Chrome session-restore refires GUI input onChange (temp dial → heater=1, count slider → restDensity overwrite): UAT scripts must use fresh tabs or force uniforms explicitly"

requirements-completed: [OBJ-05, OBJ-06, HEAT-04]

# Metrics
duration: ~2h30m active (10h 12m wall incl. checkpoint wait)
completed: 2026-07-20
---

# Phase 3 Plan 02: Two-Way Fluid–Rigid Coupling Summary

**Sampled-solid mass-weighted exchange through the MPM grid: splash, waves, drag, emergent buoyancy (floater floats and bobs at the surface, sinker rests on the floor), cool-halo heat exchange, and a penetration guard — plus a coordinator-approved fluid recalibration (restDensity 12→3 at 262k) that turned the settled oil from a 2.5-cell compressed puddle into an 11-cell pool.**

## Performance

- **Duration:** ~2h 30m active (started 2026-07-20T01:29:02Z, completed 2026-07-20T11:41Z; includes an overnight Rule-4 checkpoint wait)
- **Tasks:** 3/3 (+1 coordinator-directed recalibration)
- **Files modified:** 3

## Accomplishments

- **Task 1 — solidScatter** (`c7582e4`): 8 bodies × 16³ lattice = 32k threads; SDF-culled samples scatter mass + momentum + temperature into the existing cellBuffer atomics with p2g1's exact stencil, between p2g1 and p2g2 (EOS sees body mass → displacement pressure). updateGrid provably untouched (git diff). Splash crater + ejecta crown + spreading waves verified frame-by-frame on a sinker drop with ZERO explicit splash code.
- **Task 2 — solidGather + impulse application** (`288bc10`): same thread mapping gathers the mixed post-BC velocity and post-thermal temperature, accumulates impulse/angular-impulse/heat/submergedMass into fixed-point bins (overflow arithmetic documented at the constants); rigidIntegrate decodes before gravity, applies ω via R·diag(invI)·Rᵀ (gyroscopic term deliberately dropped), relaxes T_body at kBodyHeatRate, zeroes bins per substep. No explicit buoyancy or drag force exists anywhere (code-review invariant held; kBodyDrag reserve knob defaults 0).
- **Task 3 — g2p pushout** (`a4aae51`, `9375c41`): uniform-bounded body loop (zero bodies = zero iterations), bounding-sphere early-out, predictive SDF test, velocity-only correction before the CFL clamp. Quantitative particle-buffer readback: deep interior of a resting ρ3 sinker holds ZERO particles at pushStiffness 40 (~30 residents confined to the outer 1-cell B-spline blur skin, steady over 32 s).
- **Recalibration** (`a4aae51`): REST_DENSITY reference → 3.0 at 262144 (≈ spawn-lattice density 2.89). Settled pool: ~11 cells (surface ≈ y13, comHeight 0.098 stable) vs the old 2.5-cell puddle at 2.6× compression. Spawn-collapse artifact eliminated (spawn sits a hair below rest density).

## Live UAT Evidence (CDP, real GUI events, screenshots in session scratchpad `shots-0302/`)

- **Splash (OBJ-05, one-way half):** deterministic paused-step burst through sinker entry (`t1c-entry-*.png`) — ejecta crown at impact, displacement dimple, surface disturbance spreading across the pool; ballistic track exact (entry −88 gu/s, floor bounce ×0.15, rest y=0.0780).
- **Float/sink (OBJ-06):** GUI "Drop floater (ρ 0.5)" → entry overshoot to 8.0 cells, buoyant rise 9.1→11.2→12.6, then **floats at 12.5 ± 0.2 cells (surface ~13, partially submerged) with decaying bob**, sustained 16+ s (`ev-float-bob-*.png` shows the submerged half refracted through the golden oil with a wake ring). GUI "Drop sinker (ρ 3.0)" → 15.3 → 4.98 (floor+radius), stays. Floater survives the sinker's splash and keeps floating (12.8 vs 5.0 final).
- **Determinism spot-check (bin-overflow tripwire):** two pause+reset+spawn+150-exact-step runs — body position/velocity floats AND diag ints (incl. maxBodyV) **bit-identical**. No fixed-point divergence.
- **Penetration guard:** counts above; paused close-ups captured; interior particles are additionally invisible behind the opaque body mesh (the quantitative count is the honest gate).
- **Cold soak (4 min, recalibrated fluid):** nanCount 0 throughout; comHeight flat (0.0961–0.0983, jitter 0.15 cells, no trend); meanT 0; console clean end-to-end. maxV rides the CFL cap intermittently (see Known Issues).
- **Convection re-verify (HEAT-04 substrate):** dial 200 via real GUI input → meanT plateau **0.87** (= Phase 2's tuned value) with existing constants unchanged; temp slice view shows hot floor band + stratified cooler top at the new depth; hot surface visibly active. Body temp channel + heat bin in place for 03-03's cold-ingot verification.
- **Zero-body idle:** sim-ms median 6.82 (16 samples) vs Phase 2 baseline 6.55 median / 03-01's 6.16–6.36 — within session noise; coupling dispatches are CPU-skipped and the pushout loop iterates zero times. 75 fps HUD held in every screenshot.

## Task Commits

1. **Task 1: solidScatter** - `c7582e4` (feat)
2. **Task 2: solidGather + rigidIntegrate impulse application** - `288bc10` (feat)
3. **Task 3 + recalibration + coupling floor** - `a4aae51` (feat)
4. **pushStiffness 20→40 (measured)** - `9375c41` (fix)

## Decisions Made

- restDensity = spawn-lattice density (3.0 at 262k): the only calibration where the deterministic spawn state is the rest state; depth 11 cells chosen over 14–15 (rd ≤ 2.4) because deeper pools measured unstable (rest maxV pinned at the CFL cap with persistent sloshing) — a sunken r=3 sphere still sits 5 cells under oil at depth 11, so "sunk" reads clearly.
- couplingDensityFloor (default 2.0, knob 0–4 where 0 = pure mass-weighted): light bodies exchange at `max(relDensity, floor)·restDensity`; gravity/inertia keep true mass. Mixing conserves momentum for ANY exchange mass; the floor is isotropic and direction-agnostic — buoyancy still arises solely from the fluid's pressure field reading the scattered mass. This is the research's documented hard-BC "stiffening fallback" in continuous form.
- maxBodyV reduced in diagReduce (snapshot at sample time, consistent with fluid maxV semantics) instead of an accumulating atomicMax in rigidIntegrate, which the diag clear/readback ordering would have wiped.

## Deviations from Plan

### Coordinator-approved (Rule 4, explicit decision)

**1. [Rule 4 — approved Option A] Fluid rest-density recalibration (Phase 1/2 invariant reopened)**
- **Found during:** Task 2 acceptance (floater rested at floor, identical to sinker)
- **Issue:** the settled oil was a ~2.5-cell puddle at 2.6× compression (measured via grid mass-column readback) — the plan/research assumed a ~19-cell pool (surface 0.30). restDensity 12@262k never matched any physical state: the spawn lattice is 2.9/cell → zero EOS pressure → free-fall collapse. No r=3-cell body can submerge in 2.5 cells of oil.
- **Fix:** REST_DENSITY reference 1.5@32768 → 3.0@262144 (`restDensity = 3.0·count/262144`, ∝-count invariant preserved). Pool: ~11 cells. Empirical grid search first (rd ∈ {2.4, 2.886, 3.5, 4, 5} × stiffness × muMax × cfl): depths ≥ 14 cells (rd ≤ 2.4) ride the CFL cap persistently — per-particle EOS impulse scales as column-weight/ρ at the fixed budget; 11 cells is the deepest calm point. Coordinator's 15–19 target traded against stability per the "don't compromise either" instruction; behavior verified at 11.
- **Re-verified:** 4-min cold soak (nanCount 0, comH flat), convection at dial 200 (constants unchanged, meanT plateau 0.87 = Phase 2), zero-body idle unchanged, full float/sink acceptance at r=3 bodies.
- **Committed in:** `a4aae51`

### Auto-fixed Issues

**2. [Rule 2 - Overflow guard] CFL clamp on the exchange sample velocity**
- **Found during:** Task 1 (pre-implementation arithmetic)
- **Issue:** interior body cells carry mass ≈ relDensity·restDensity; momentum at raw drop-entry speed encoded ×1e6 exceeds i32 (sign-flip kick — the plan-01-04 bug, body edition)
- **Fix:** v_s clamped to the CFL bound in the shared solidSample() emitter (scatter AND gather reference the same clamped v_s → exchange stays equal-opposite; grid velocities above the cap can't survive g2p anyway — research Pitfall 4)
- **Committed in:** `c7582e4`

**3. [Rule 1 - Broken-as-written formula] Submerged-sample test**
- **Found during:** Task 2
- **Issue:** plan's `gathered mass > 1.5·m_s` is trivially true — ~19 samples share each cell, so the body's own contribution alone is ~19× m_s
- **Fix:** threshold against the body's own local density (`submergedThreshold·coupledDensity·restDensity`, knob default 1.2)
- **Committed in:** `288bc10`

**4. [Rule 2 - Missing critical, research-sanctioned] couplingDensityFloor**
- **Found during:** Task 2 floater acceptance after recalibration
- **Issue:** pure mass-share mixing delivers only the body's node-mass share (~25% for ρ0.5) of the fluid's pressure momentum — measured: floater grounded/churning at EVERY pool depth (2.5, 8, 11, 14 cells), while pool-scale probes proved the mechanism differentiates density
- **Fix:** light bodies exchange at `max(relDensity, 2.0)·restDensity` (see Decisions; NOT an explicit force; sinkers ≥ floor untouched). Result: floater floats + bobs at the surface, emergently.
- **Committed in:** `a4aae51`

**5. [Rule 1 - Measured default] pushStiffness 20 → 40**
- **Found during:** Task 3 quantitative interior check
- **Issue:** at 20 the interior count plateaus at ~235 (correction acts via next-substep scattered momentum, diluted by body node mass)
- **Fix:** 40 holds deep interior at zero (~30 residents in the outer blur skin, steady)
- **Committed in:** `9375c41`

**6. [Minor] maxBodyV placement + dev probes**
- maxBodyV snapshot in diagReduce (not rigidIntegrate — see Decisions); `__uatStep`/`__uatSim` dev probes added to main.ts for paused exact-step determinism checks (main.ts not in Task 2's file list; probe-only).

---

**Total deviations:** 1 coordinator-approved Rule 4, 4 auto-fixed (2 Rule 1, 2 Rule 2), 1 minor.
**Impact on plan:** The Rule-4 recalibration reopened a Phase-1 invariant deliberately (authorized); the coupling floor is the research's own documented fallback direction, made continuous and conservative. All plan invariants held: no explicit buoyancy/drag force anywhere, no position teleports, updateGrid untouched.

## Issues Encountered

- **Chrome session-restore contaminated two UAT runs**: restored tabs re-fire GUI input onChange on reload (temp dial → heater=1; particle-count slider → restDensity overwritten + respawn). Diagnosed via `heaterTempUniform=1` at boot; scripts now use fresh tabs and force uniforms.
- **Phantom "buoyancy failure" initially looked like a formulation bug** — root-caused with direct buffer readbacks to two compounding causes (shallow pool + mass-share dilution), each fixed separately.

## Known Issues (tracked for 03-03)

- **Cold rest noise at the new calibration:** maxV intermittently rides the CFL cap (outlier surface particles at ~4.6/cell sparseness; old floor was 8–13 at 12–31/cell). comHeight flat, nanCount 0, no divergence over 4 min — bounded noise, not instability. 03-03's settle gates must record a NEW body-speed noise floor against this fluid (maxBodyV channel is in place; floater bob noise ≈ ±0.2 cells).
- **Cold oil relaxes heaps slowly** (honey-viscous at mu=muMax): the fresh-spawn mound takes minutes to flatten cold; hot oil flattens fast. Cosmetic.
- **No body-body contact yet** (research assigns it to rigidIntegrate; not in this plan's scope): bodies dropped at the same spot interpenetrate — transiently raises the interior-particle count near overlapped bodies.
- **BUDGET.md / Phase-1 baselines reference the old calibration** (comHeight 0.042 trend, noise floors): superseded numbers; re-baseline alongside 03-03's settle work.

## Known Stubs

- `submergedMass` bin is accumulated but unread (03-03 settle evidence; threshold knob needs tuning against the new fluid).
- `kBodyDrag` knob defaults 0 by design (PITFALLS #8 stability reserve, untouched — mixing alone settled the floater).

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- 03-03 (settle diagnostics/tuning) has: maxBodyV diag channel, submergedMass bin, determinism probes, all coupling knobs live (kBodyDrag 0, kBodyHeatRate 0.5, couplingDensityFloor 2.0, pushStiffness 40, submergedThreshold 1.2), and a recalibrated fluid whose new noise floor needs recording.
- HEAT-04 mechanism complete (body temp in the temp channel + heat bin + cool-halo scatter); 03-03 verifies the cold-ingot behavior visually.

## Self-Check: PASSED

- SUMMARY on disk ✓; commits `c7582e4`, `288bc10`, `a4aae51`, `9375c41` in git log ✓
- solidScatter / solidGather / BODY_IMPULSE_SCALE / pushStiffness present in `src/sim/mlsMpmSimulator.ts` ✓; zero explicit buoyancy terms ✓
- `npx tsc --noEmit` + `vite build` exit 0 ✓
- must_haves: splash+waves with no explicit splash code ✓ (t1c burst); floater floats/bobs at 12.5, sinker at 5.0 ✓ (finalb + evidence runs); deep-interior particle count 0 at rest ✓ (quantitative readback); determinism bit-identical ✓; zero-body idle 6.82 ms vs 6.55 baseline ✓
