---
phase: 03-objects-two-way-coupling
plan: 01
subsystem: simulation
tags: [rigid-body, sdf, quaternion, tsl, webgpu, instanced-rendering, mls-mpm]

# Dependency graph
requires:
  - phase: 02-oil-surface-thermal
    provides: "SSF pipeline with sceneRT (color + DepthTexture) refraction/occlusion; zero-body sim-ms baseline (cold settled median ~6.5ms); panel/knob discipline"
  - phase: 01-fluid-foundation
    provides: "MLS-MPM chain, struct instancedArray + atomics patterns, clampToRoundedBox wall geometry, TimeControl granted steps, diag readback, CDP live-UAT method"
provides:
  - "src/sim/sdf.ts: sphere+box local-frame SDFs and gradients (Quilez) + rotateByQuat/quatConjugate/qMul in plain TSL (no wgslFn)"
  - "Body struct buffer (MAX_BODIES=8, 11 fields, unit-convention block) + 8-channel atomic bins buffer, ready for 03-02 scatter/gather"
  - "GPU-resident spawn discipline: 1-thread spawnKernel from uniforms, clearBodiesKernel composed into both reset call sites, CPU spawn helper with analytic mass/inertia + slot recycling"
  - "Ballistic rigidIntegrate: shared gravity, throwSpeedClamp 90 (geometry-derived), single GRID_SIZE division, per-step quaternion normalize, basin contact (reflect restitution 0.15 + recovery spring)"
  - "Zero-cost idle path: activeBodyCount===0 CPU-skips the rigid dispatch entirely; idle sim-ms == Phase 2 baseline"
  - "bodyView instanced mesh reading the body buffer via positionNode (zero readback), in the MAIN scene so sceneRT refracts/occludes it; GUI Drop floater/sinker buttons"
  - "Dev probes __uatSpawnBody / __uatBodyState (body-buffer readback, dev-only)"
affects: [03-02 coupling, 03-03 settle diagnostics, 03-05 aim-and-throw, phase-4 shapes]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "WGSL reserves `active` as a keyword — struct fields named `active` fail CreateShaderModule; use `alive`"
    - "Body kernels follow the particle unit convention verbatim: positions [0,1], velocities grid-units/s, one GRID_SIZE division at advection"
    - "Reset composition: extra dispatches wrap TimeControl.reset in main.ts (signature untouched), applied at every reset call site"

key-files:
  created:
    - src/sim/sdf.ts
    - src/render/bodyView.ts
  modified:
    - src/sim/mlsMpmSimulator.ts
    - src/main.ts
    - src/ui/panel.ts

key-decisions:
  - "Body struct field renamed active→alive: `active` is a WGSL reserved keyword and fails shader-module creation (found live in UAT, not by tsc/build)"
  - "Basin contact evaluated at current position (not a lookahead) so the body path has exactly one GRID_SIZE division; reflection + ~1s recovery spring rests the body within 0.03 cells of the exact floor-plane contact"
  - "Sphere normals left unrotated in bodyView — rotation-invariant for a uniform sphere; revisit with Phase 4 boxes"

patterns-established:
  - "Zero-cost idle: rigid/coupling dispatches are CPU-branch-skipped at activeBodyCount===0, never early-returned in-kernel"
  - "Spawn is GPU-resident: uniforms → 1-thread kernel → one slot; CPU keeps only an occupancy mirror + ring counter"

requirements-completed: [OBJ-05, OBJ-06]

# Metrics
duration: 16min
completed: 2026-07-20
---

# Phase 3 Plan 01: Rigid-Body Foundation Summary

**Ballistic rigid-body vertical slice: GUI-dropped spheres fall through the (uncoupled) oil, contact the basin floor via rounded-box reflection, and render through the SSF pipeline with correct refraction — with body state, spawn/reset discipline, and a verified zero-cost idle path for 03-02 coupling to build on.**

## Performance

- **Duration:** 16 min
- **Started:** 2026-07-20T01:06:04Z
- **Completed:** 2026-07-20T01:22:03Z
- **Tasks:** 3
- **Files modified:** 5

## Accomplishments

- **SDF + quaternion module** (`src/sim/sdf.ts`): Quilez sphere/box SDFs + gradients in the body local frame, capsule/cylinder documented for Phase 4; rotateByQuat/quatConjugate/qMul in plain TSL — no wgslFn needed (research A7 confirmed on Dawn).
- **Body infrastructure in the simulator**: MAX_BODIES=8 struct buffer (11 fields per research Pattern 2, unit-convention comment block verbatim), separate 8-channel atomic i32 bins buffer, 1-thread spawnKernel (uniforms in, exactly one slot written + its bins zeroed), clearBodiesKernel, CPU spawn helper (mass = relDensity·restDensity·V in cells, sphere ⅖mr² / box per-axis inertia, first-free-else-recycle-oldest slot policy, activeBodyCount high-water mark + uniform).
- **Ballistic rigidIntegrate**: gravity via the SAME uniform particles use; throwSpeedClamp 90 gu/s with the 1.5-cells/substep derivation comment; exactly one GRID_SIZE division (position advection); q = normalize(q + 0.5·dt·qMul((ω,0),q)) NaN guard; basin contact = rounded-box geometry at the bounding sphere with velocity reflection (restitution 0.15) + gentle recovery spring — never position teleports. A clearly marked 03-02 slot reserves where the bins decode lands.
- **Zero-cost idle path verified live**: `activeBodyCount === 0` CPU-skips the dispatch; zero-body sim-ms median 6.16–6.36 ms across two idle windows vs Phase 2 cold-settled baseline 6.55 ms median (5.96–9.31 range) — no regression.
- **Rendering + GUI**: instanced sphere mesh reading the body buffer at instanceIndex (particleView zero-readback pattern + quaternion rotation), inactive slots scaled to 0, in the MAIN scene → sceneRT includes bodies, so refraction/occlusion work with zero SSF changes; Objects folder Drop floater (ρ 0.5)/Drop sinker (ρ 3.0) buttons + throwSpeedClamp/restitution Debug knobs.

## Live UAT Evidence (CDP, real GUI events, console captured end-to-end)

- **Ballistic fall (probe)**: spawn at y=0.75, v=0 → y/vy track 0.75/−1.6 → 0.654/−33.6 → 0.457/−59.2 → 0.154/−84.8 (vy = −96·t exactly — parabolic), rest at y=0.0780 vs expected 0.0781 (floor plane + radius), micro-jitter ±0.01 cells; quaternion stays unit [0,0,0,1]; nanCount 0 throughout.
- **GUI drop burst** (`fall-0..5.png`, `rest.png`): real "Drop sinker" button click; screenshots show the orange sphere mid-air (y=0.615), at the surface (y≈0.19), and resting, with matching readback y logged per shot.
- **Paused half-submerged refraction** (`half-sub-angle-0/1.png`, 2 angles): emerged cap sharp with specular highlight; submerged portion visibly diffused/tinted orange through the golden oil — no "pasted on top" look (Pitfall 7 pass). Third grazing angle inconclusive (cap below wave crests), first two decisive.
- **Both render modes** (`midair-particles.png`): paused mid-air sphere clearly visible in particle mode above the blue particle fluid; all surface-mode shots cover the other mode.
- **Pause/step semantics**: paused mid-air body y bit-identical 1 s apart; single GUI Step advances dy observed −1.042e-2 == expected −1.042e-2 (one dt exactly).
- **Reset discipline**: panel Reset zeroes activeBodyCount and alive flags (both bodies removed with the fluid reset); spawn after reset reuses slot 0.
- **Console**: only `[diag]` + vite lines across every session after the fix — zero warnings/errors.

## Task Commits

1. **Task 1: SDF module, body/bins buffers, spawn+clear kernels** - `9b6cf83` (feat)
2. **Task 2: Ballistic rigidIntegrate + zero-cost idle wiring** - `26f87f2` (feat)
3. **Task 3: Instanced body rendering + GUI drop buttons** - `5091e58` (feat)

## Files Created/Modified

- `src/sim/sdf.ts` - Local-frame SDFs (sphere/box) + gradients + quaternion TSL helpers
- `src/sim/mlsMpmSimulator.ts` - Body/bins buffers, spawn/clear/rigidIntegrate kernels, spawn helper, clearBodies
- `src/render/bodyView.ts` - Instanced body mesh, positionNode from the GPU buffer, main-scene placement
- `src/main.ts` - Composed reset (both call sites), granted-step rigid dispatch with idle skip, drop helper, dev probes
- `src/ui/panel.ts` - Objects folder drop buttons, rigid Debug knobs

## Decisions Made

- `active` → `alive` struct field rename (WGSL reserved keyword — see deviations).
- Contact check at current position keeps the body path at exactly one GRID_SIZE division; reflection-before-advection makes the rest state hover at the exact contact plane (±0.01 cells).
- Sphere normals unrotated in bodyView (rotation-invariant for spheres; Phase 4 revisits with boxes).

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Body struct field `active` is a WGSL reserved keyword**
- **Found during:** Task 2 (live UAT — spawnKernel and rigidIntegrateKernel pipelines failed CreateShaderModule; tsc/build were green, only the browser surfaced it)
- **Issue:** `'active' is a reserved keyword` at struct declaration and every member access; all body kernels invalid, spawn wrote nothing
- **Fix:** renamed the field to `alive` (struct + all kernel accesses), comment documents the reservation
- **Files modified:** src/sim/mlsMpmSimulator.ts (bodyView reads `alive` from creation)
- **Verification:** full UAT re-run: spawn/fall/rest/pause/step/reset all pass, console clean
- **Committed in:** `26f87f2` (Task 2 commit)

---

**Total deviations:** 1 auto-fixed (1 Rule 1 bug)
**Impact on plan:** Name-only change; buffer layout and plan semantics untouched. No scope creep.

## Issues Encountered

- WebGPU shader-module errors are invisible to `tsc`/`vite build` — the reserved-keyword failure only surfaced in the live CDP session (re-confirming the 02-04 lesson: keep Runtime.enable attached across reload and treat the browser as the real verifier).

## Known Stubs

Intentional forward structure for 03-02 (plan-documented, not gaps):
- `binsBuffer` is allocated/zeroed but not yet read — solidGather writes and rigidIntegrate decodes it in 03-02 (marked slot comment in the kernel).
- `activeBodyCountUniform` mirrors the CPU count but no kernel consumes it yet (bounds the g2p pushout loop in 03-02).
- Bodies fall through the oil unimpeded — coupling is deliberately absent this plan (risk-ordering per research critical finding 4).

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- 03-02 (coupling) has everything it needs: bins channels, spawn/reset discipline, the rigidIntegrate decode slot, SDF helpers for sample rejection and pushout, and a verified zero-cost idle baseline to regression-check against.
- Bodies already render correctly through sceneRT — coupling work will be judged on physics, not plumbing.

## Self-Check: PASSED

- `src/sim/sdf.ts` exists (77 lines ≥ 40), exports sdfLocal/sdfGradLocal/rotateByQuat/quatConjugate/qMul ✓
- `src/render/bodyView.ts` exists (56 lines ≥ 40), reads body buffer at instanceIndex ✓
- `MAX_BODIES` in mlsMpmSimulator.ts ✓; `activeBodyCount` guard + `clearBodies` composition in main.ts ✓
- Commits `9b6cf83`, `26f87f2`, `5091e58` in git log ✓
- `npx tsc --noEmit && npm run build` exit 0 ✓
- must_haves: drop→fall→rest via GUI ✓; half-submerged refraction at 2 angles ✓; zero-body idle == baseline (6.16–6.36 vs 6.55 median) ✓; pause freezes mid-air body, Reset removes bodies ✓

---
*Phase: 03-objects-two-way-coupling*
*Completed: 2026-07-20*
