---
phase: 01-fluid-foundation
plan: 01
subsystem: simulation
tags: [webgpu, three.js, tsl, mls-mpm, vite, typescript, compute-shaders]

# Dependency graph
requires: []
provides:
  - Vite+TS scaffold with pinned stack (three@0.185.1, vite@8.1.5, lil-gui, stats-gl)
  - WebGPU detection gate with "requires WebGPU" overlay (SIM-06)
  - MlsMpmSimulator class - 5 TSL compute kernels + deterministic GPU init kernel
  - Particle/cell storage buffers pre-allocated at MAX_PARTICLES=262144
  - Points debug view reading the particle buffer (zero readback), |v| color ramp
  - Fryer basin mesh aligned to sim wall guard band (2/64 and 62/64 planes)
  - Bounded orbit camera (minDistance 1, maxDistance 3, maxPolarAngle 0.4pi, no pan)
affects: [01-02, 01-03, 01-04, phase-2, phase-3, phase-4]

# Tech tracking
tech-stack:
  added: [three@0.185.1, lil-gui@0.21.0, stats-gl@4.2.3, vite@8.1.5, typescript@5.9.3, "@types/three@0.185.1", "@webgpu/types@0.1.71"]
  patterns:
    - TSL compute kernels via Fn().compute(count, [64,1,1]) with instanceIndex guards
    - Fixed-point i32 atomics (FIXED_POINT_MULTIPLIER=1e7) for P2G scatter
    - Buffer-driven rendering (positionNode reads storage buffer, frustumCulled=false)
    - GPU init kernel as deterministic spawn/reset path (no CPU upload)

key-files:
  created:
    - package.json
    - tsconfig.json
    - index.html
    - src/main.ts
    - src/sim/mlsMpmSimulator.ts
    - src/render/particleView.ts
    - src/render/basin.ts
  modified: []

key-decisions:
  - "TypeScript pinned to 5.9.3: TS 7.0.2 native compiler hangs (>6 min, 5 GB RSS) on deep TSL generic chains - fallback pre-authorized by plan/research"
  - "@types/three TSL typing gaps bridged with loose casts at the import boundary only (struct instancedArray, mat3(0), object-form Loop, array().element())"
  - "Wall band set to fluid cells [2,62] (vs official example's [1,62]) so grid BCs, position clamp, rounded-box force, and basin mesh all share the 2/64 and 62/64 planes"
  - "Scaffolded project files directly instead of npm create vite (interactive prompt in non-empty repo); identical artifacts"

patterns-established:
  - "Unit system: official r185 example wholesale - [0,1] positions, gridPos = position*64, dt seconds, velocities in grid units; never mix flow's constants"
  - "Every particle kernel opens with If(instanceIndex >= uint(numParticlesUniform)) Return()"
  - "Kernel changes verified by live UAT: CDP-driven Chrome burst screenshots + console capture"

requirements-completed: [SIM-01, SIM-02, SIM-06, UI-01]

# Metrics
duration: 23min
completed: 2026-07-19
---

# Phase 1 Plan 01: Walking Skeleton Summary

**Live MLS-MPM particle fluid (32,768 particles, 5 TSL compute kernels, fixed-point atomics) sloshing and settling in a WebGPU-gated fryer basin served by Vite**

## Performance

- **Duration:** 23 min
- **Started:** 2026-07-19T19:25:08Z
- **Completed:** 2026-07-19T19:48:24Z
- **Tasks:** 2
- **Files modified:** 9

## Accomplishments

- Full stack proven end-to-end: Vite+TS build -> three/webgpu renderer -> TSL compute writing GPU storage buffers -> buffer-driven Points rendering -> bounded user camera
- Verbatim port of the official r185 `webgpu_compute_particles_fluid` kernel set (clearGrid, p2g1, p2g2, updateGrid, g2p) with flow's runtime-count guard pattern and a deterministic GPU init kernel (the plan-02 reset path)
- Live UAT (CDP-driven Chrome, headless with Metal GPU): burst screenshots ~1s apart show the spawned block collapsing, sloshing, and settling to a calm level pool; top-down view confirms full-floor coverage with zero particles outside the basin; console clean across all runs
- SIM-06 gate proven by overriding `navigator.gpu`: page shows "This simulation requires WebGPU" overlay instead of a blank canvas
- UI-01 proven numerically: polar angle clamps at exactly maxPolarAngle (1.2566 = 0.4pi) under repeated drag, distance clamps at exactly 1.0 / 3.0

## Task Commits

Each task was committed atomically:

1. **Task 1: Scaffold Vite+TS project with WebGPU gate, renderer, basin, bounded orbit camera** - `6762c40` (feat)
2. **Task 2: Port MLS-MPM simulator (5 kernels + GPU init) and points view** - `72f9ce0` (feat)

## Files Created/Modified

- `package.json` / `package-lock.json` - Pinned stack; typescript 5.9.3 (see deviations)
- `tsconfig.json` - strict, bundler resolution, `types: ["@webgpu/types", "vite/client"]`
- `index.html` - overlay styles, data-URI favicon, module entry
- `src/main.ts` - WebGPU gate, renderer init, device-loss skeleton, scene/camera/lights, per-frame kernel chain + render, timestamp draining
- `src/sim/mlsMpmSimulator.ts` - MlsMpmSimulator: buffers (particle struct / atomic cell / decoded vec4), 5 kernels + initKernel, named constants, uniforms for plan-03 GUI
- `src/render/particleView.ts` - Points + PointsNodeMaterial buffer consumer, |v| cool->hot ramp, frustumCulled=false
- `src/render/basin.ts` - Open-top metal tub of BoxGeometry slabs, interior faces on the 2/64 / 62/64 sim planes
- `.gitignore` - node_modules, dist

## Decisions Made

- **TS 5.9.3 over 7.0.2:** TS7's native compiler spun at ~200% CPU / 5.4 GB for >6 minutes on the simulator's chained TSL generics. Research/plan pre-authorized the 5.9.x pin for exactly this case. tsc now completes in ~2.5 s.
- **Wall band [2,62] everywhere:** kept grid BC band, particle clamp, rounded-box force, and basin mesh on the same planes (research Pitfall 7 - never change one independently). Corner radius 3 cells.
- **Loose-cast boundary for TSL typings:** four `as unknown as` aliases (instancedArray, mat3, Loop, array) where @types/three@0.185.1 lags the r185 runtime API used verbatim by the official example. Kernel code itself is unchanged from the reference patterns.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Scaffolded project files directly instead of `npm create vite@latest .`**
- **Found during:** Task 1
- **Issue:** create-vite prompts interactively when the target directory is non-empty (CLAUDE.md, .planning/ exist); non-interactive execution would hang
- **Fix:** Wrote package.json, tsconfig.json, index.html, .gitignore directly with the exact pinned versions the plan specifies
- **Files modified:** package.json, tsconfig.json, index.html, .gitignore
- **Verification:** `npm install` clean, `tsc --noEmit` + `vite build` pass
- **Committed in:** 6762c40 (Task 1 commit)

**2. [Rule 1 - Bug] Drained WebGPU timestamp query pool in the frame loop**
- **Found during:** Task 1 live UAT
- **Issue:** `trackTimestamp: true` without per-frame `resolveTimestampsAsync` fills the query pool -> console warning every frame ("Maximum number of queries exceeded")
- **Fix:** Frame loop resolves COMPUTE and RENDER timestamps when `timestamp-query` is supported (plan 01-03's HUD needs this anyway)
- **Files modified:** src/main.ts
- **Verification:** Re-ran live UAT - zero console warnings
- **Committed in:** 6762c40 / 72f9ce0

**3. [Rule 3 - Blocking, pre-authorized] TypeScript 7.0.2 -> 5.9.3**
- **Found during:** Task 2 (`tsc --noEmit` gate)
- **Issue:** TS 7.0.2 native compiler hangs (>6 min, 5.4 GB RSS, 200% CPU) type-checking the simulator's deep TSL method chains
- **Fix:** Pinned typescript@5.9.3 exactly as the plan's fallback clause prescribes ("pin TS 5.9.x only if tooling breaks, per research")
- **Files modified:** package.json, package-lock.json
- **Verification:** tsc completes in 2.5 s; build passes
- **Committed in:** 72f9ce0 (Task 2 commit)

**4. [Rule 3 - Blocking] Loose-cast aliases for four TSL functions**
- **Found during:** Task 2 (`tsc --noEmit` gate)
- **Issue:** @types/three@0.185.1 rejects runtime-valid r185 TSL forms the official example uses (struct-typed `instancedArray`, `mat3(0)`/`mat3(9 scalars)`, object-form `Loop`, `array().element()`)
- **Fix:** `as unknown as` casts at the import boundary of mlsMpmSimulator.ts only; kernel bodies remain verbatim ports
- **Files modified:** src/sim/mlsMpmSimulator.ts
- **Verification:** tsc exit 0; kernels compile and run correctly in live UAT
- **Committed in:** 72f9ce0 (Task 2 commit)

**5. [Rule 1 - Bug] data-URI favicon to silence 404**
- **Found during:** Task 1 live UAT
- **Issue:** Missing favicon produced a console error, violating the "console has zero errors" criterion
- **Fix:** `<link rel="icon" href="data:,">` in index.html
- **Files modified:** index.html
- **Verification:** Re-ran UAT - console clean
- **Committed in:** 6762c40 (Task 1 commit)

---

**Total deviations:** 5 auto-fixed (3 blocking, 2 bugs)
**Impact on plan:** All fixes necessary for the plan's own gates (non-interactive execution, tsc passing, clean console). No scope creep; kernel port remains verbatim.

## Live UAT Evidence (project Verification constraint)

Performed via CDP-driven Chrome (`--headless=new --enable-unsafe-webgpu --use-angle=metal`), real WebGPU/Metal device:

- **Animation:** 9 screenshots (8 at ~1s intervals + settled at ~30s) show distinct fluid states - initial mounded block, collapse with hot (fast) particles, sloshing, then a calm mostly-blue (slow) level pool
- **Containment:** top-down screenshot after settling shows the pool filling the full basin interior with zero particles outside walls or leaked through corners
- **Camera bounds (UI-01):** numeric probe - polar clamps at 1.2566370614359172 (= maxPolarAngle) under repeated upward drags; distance clamps at 1 and 3 exactly; underside never visible in the clamped screenshot
- **SIM-06:** with `navigator.gpu` overridden to undefined, body text reads "This simulation requires WebGPU / Your browser does not support WebGPU yet"; no renderer constructed
- **Console:** zero errors and zero WebGPU validation warnings across all runs (only Vite HMR debug lines)

## Issues Encountered

- TS 7.0.2 compiler hang (resolved - see deviation 3). Note for later phases: keep typescript at 5.9.x until TS7 handles deep TSL generic chains.

## Known Stubs

None blocking the plan goal. Intentional plan-scoped handoffs (not stubs): per-frame `sim.step(renderer, 1/60)` carries a `// replaced by timeControl in plan 01-02` marker; particle count is fixed at 32,768 until plan 01-03's runtime slider.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Walking Skeleton proven: plan 01-02 (fixed-timestep controller, time controls, CFL clamp, diagnostics) builds directly on `MlsMpmSimulator.step()` and `initKernel` (reset)
- Uniforms for stiffness/restDensity/viscosity/dt already exist for plan 01-03's GUI
- Buffers pre-allocated at MAX_PARTICLES=262144 for plan 01-03's runtime count slider (needs flow's restDensity-proportional correction when count changes)
- 60fps particle budget measurement is plan 01-04 scope (stats-gl installed but not yet wired)

## Self-Check: PASSED

All key files exist on disk; task commits 6762c40 and 72f9ce0 present in git log; final tsc --noEmit exit 0; live UAT evidence captured (burst + top-down + no-GPU overlay + camera bounds).
