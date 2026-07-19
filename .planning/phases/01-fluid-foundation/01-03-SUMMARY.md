---
phase: 01-fluid-foundation
plan: 03
subsystem: instrumentation
tags: [webgpu, three.js, tsl, stats-gl, lil-gui, mls-mpm, diagnostics, async-readback]

# Dependency graph
requires:
  - phase: 01-01
    provides: MlsMpmSimulator (5 kernels + GPU init), particle points view, WebGPU-gated shell
  - phase: 01-02
    provides: TimeControl fixed-timestep controller, CFL clamp, lil-gui panel (single GUI owner)
provides:
  - stats-gl HUD (FPS/CPU/GPU/CPT panels) + GPU sim-ms readout via resolveTimestampsAsync(COMPUTE) with honest CPU fallback
  - MlsMpmSimulator.setParticleCount — clamp [8192, 262144], restDensity = 1.5 * (n / 32768), uniform-driven spawn lattice with FIXED spawn volume (oil level invariant)
  - Runtime particle-count slider (step 4096) — the budget-sweep machinery for plan 01-04
  - Velocity-field arrow debug view (32^3 instanced, calcLookAtMatrix TSL basis, mass-gated, toggleable)
  - GPU diagnostics reduction (max|v|, nanCount, comHeight) + throttled non-blocking getArrayBufferAsync readback — "[diag]" stream ~2/s
  - Empirical rest-state noise floor recorded: maxV ~8.5 grid units/s (single-particle outliers; cell-level field ~0)
affects: [01-04, phase-2, phase-3, phase-4]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - Async GPU readback pattern — tiny stats buffer only, throttled (~2/s, 0.45s floor for 120Hz), fire-and-consume without blocking the frame loop
    - Debug views as pure buffer consumers — velocity arrows read the decoded grid buffer, zero readback
    - lil-gui read-only readouts via listen().disable(), mutated by the frame loop

key-files:
  created:
    - src/render/velocityView.ts
  modified:
    - src/sim/mlsMpmSimulator.ts
    - src/ui/panel.ts
    - src/main.ts
    - src/render/particleView.ts

key-decisions:
  - "r185 has no updateDispatchCount(): backend re-derives dispatch size from kernel.count; setting count is sufficient"
  - "Diag stats buffer allocated with 2 elements — r185 isCustomStruct declares 1-element struct buffers as bare (unindexable) WGSL structs"
  - "Rounded-box soft surface moved 1 cell inside the hard position clamp (official example's strict ordering) — fixes corner particles ratcheting to the CFL cap at rest"
  - "updateGrid zeroes cellBufferFloat for empty cells so the velocity view never shows stale phantom arrows (sim itself unaffected)"
  - "Diag sample throttle: >=30 frames AND >=450ms so 120Hz displays still sample ~2/s"

patterns-established:
  - "Async-readback seed: renderer.getArrayBufferAsync on a ~16-byte atomic stats buffer, decoded on the CPU — the only GPU->CPU crossing in the project"
  - "Rest-state noise floor: maxV ~8.5 grid units/s at 32k (recorded for plan 01-04 soak pass/fail criteria)"

requirements-completed: [UI-03, REND-03, SIM-02]

# Metrics
duration: 22min
completed: 2026-07-19
---

# Phase 1 Plan 03: Instrumentation Summary

**stats-gl HUD with GPU compute timing, runtime particle-count slider with the restDensity correction (oil level provably invariant 32k↔131k), toggleable velocity-arrow debug view, and a ~2/s GPU diagnostics readback (maxV/nanCount/comHeight) that exposed and fixed a real corner-pinning bug**

## Performance

- **Duration:** 22 min
- **Started:** 2026-07-19T20:08:34Z
- **Completed:** 2026-07-19T20:30:37Z
- **Tasks:** 3
- **Files modified:** 5

## Accomplishments

- UI-03 complete: stats-gl `{trackGPU, trackCPT}` HUD (FPS/CPU/GPU/CPT panels) plus lil-gui "sim ms" (from `resolveTimestampsAsync(COMPUTE)` → `info.compute.timestamp`, verified live: 1.4ms @32k → 4.7ms @131k) and "particles" readouts; CPU-timing fallback labeled "sim ms (CPU)" when timestamp-query is absent
- SIM-02 machinery: `setParticleCount(n)` with `restDensity = 1.5 * (n / 32768)` and a uniform-driven spawn lattice over a fixed spawn volume — live count sweep 32768 → 131072 → 32768 kept the settled oil surface at the same height (screenshots + comHeight 0.0499 vs 0.0440, sub-cell difference)
- REND-03 complete: 32³ instanced velocity arrows (flow's `calcLookAtMatrix` basis, length ∝ clamp(|v|), points-view color ramp, mass-gated to vanish in empty cells), toggled from the Debug folder; 120fps with the view on
- SIM-03 made objectively measurable: diagReduce kernel (atomicMax |v|, NaN count, fixed-point height sum) + throttled non-blocking `getArrayBufferAsync` of a ~16-byte buffer → `[diag] maxV= nanCount= comHeight=` at ~2.2/s; at rest nanCount 0 and comHeight flat to 4 decimals; reset-slosh spikes maxV to the CFL cap (24) then decays to the ~8.5 noise floor

## Task Commits

Each task was committed atomically:

1. **Task 1: stats-gl HUD + sim-ms + runtime particle count** - `9a7c698` (feat)
2. **Task 2: Velocity-field arrow debug view** - `a4f33ee` (feat)
3. **Task 3: GPU diagnostics reduction + throttled readback** - `8e23675` (feat)

## Files Created/Modified

- `src/render/velocityView.ts` - Instanced grid-node velocity arrows (calcLookAtMatrix, mass-gated, frustumCulled=false, default hidden)
- `src/sim/mlsMpmSimulator.ts` - setParticleCount + restDensity correction, uniform spawn lattice, diag kernels/decode, cellBufferFloat exposure + empty-cell zeroing, corner-pinning fix
- `src/ui/panel.ts` - stats-gl init, particle-count slider, sim-ms/particles readouts, Debug folder (velocity toggle + diag mirrors)
- `src/main.ts` - HUD wiring, count-change handler (sim + view + reset), throttled diag dispatch/readback, UAT probes
- `src/render/particleView.ts` - comment update (instanceCount now synced by main.ts)

## Decisions Made

- **`kernel.count` alone replaces flow's `updateDispatchCount()`**: r185's backend re-derives dispatch size from `count` on the next dispatch and the bounds-check uniform tracks it via `onObjectUpdate` (verified in WebGPUBackend.js) — the plan's instruction was written against flow's older three version
- **Diag throttle is frames AND time gated** (≥30 frames, ≥450ms): the plan's "every ~30 frames ≈ 2/s" assumed 60Hz; the target Mac renders at 120Hz, so a pure frame gate would sample 4/s
- **Rest noise floor recorded, not suppressed**: maxV ≈ 8.5 grid units/s at rest comes from a handful of individual surface particles (velocity-arrow view confirms the cell-averaged field is ~0 everywhere); recorded as the empirical floor for plan 01-04's soak criteria (research Open Question 3)

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Stale grid cells produced phantom velocity arrows**
- **Found during:** Task 2 (velocity view live UAT — arrows persisted everywhere the fluid had ever been, 12s after settling)
- **Issue:** `updateGrid` early-returned on `mass <= 0` without writing `cellBufferFloat`, leaving stale velocity/mass in every cell the fluid ever visited (inherited from the official example, which never reads empty cells)
- **Fix:** empty cells now write `vec4(0)` before returning; sim behavior unchanged (particles never gather from empty cells — their own P2G fills their neighborhoods)
- **Files modified:** src/sim/mlsMpmSimulator.ts
- **Verification:** re-ran UAT — arrows now confined to fluid, shrink on settle, vanish in empty cells
- **Committed in:** `a4f33ee` (Task 2 commit)

**2. [Rule 3 - Blocking] r185 WGSL codegen rejects 1-element struct buffers**
- **Found during:** Task 3 (diagClearKernel failed WGSL compilation: "cannot index type 'StructType0'")
- **Issue:** `WGSLNodeBuilder.isCustomStruct` declares a struct-typed `instancedArray(1, …)` as a bare (unindexable) struct when `array.length <= itemSize`
- **Fix:** allocate the stats buffer with 2 elements (24 bytes); only element 0 is used
- **Files modified:** src/sim/mlsMpmSimulator.ts
- **Verification:** kernels compile, `[diag]` stream live, console clean
- **Committed in:** `8e23675` (Task 3 commit)

**3. [Rule 1 - Bug] Corner-wedged particles ratcheted to the CFL cap at rest**
- **Found during:** Task 3 (first live diag samples: rest maxV pinned at exactly 24.0 = cflFactor/dt)
- **Issue:** the plan-01-01 port placed the rounded-box soft surface exactly on the hard position-clamp planes; in basin corners the rounded surface cuts inside the clamp cube, so wedged particles received a persistent diagonal push they could not respond to, feeding back through P2G/G2P to the CFL ceiling. The official example avoids this by keeping its soft surface strictly inside its hard clamp
- **Fix:** soft rounded-box surface moved 1 cell inside the hard clamp (`innerBox` uses `WALL_CELLS + 1`); all Pitfall-7 invariants (clamp [2,62], BC band, cellIndex−1) untouched
- **Files modified:** src/sim/mlsMpmSimulator.ts
- **Verification:** rest maxV dropped 24.0 (pinned) → ~8.5 stationary noise floor; comHeight spread over 10s fell to 0.0002; slosh maxV now visibly spikes to 24 and decays
- **Committed in:** `8e23675` (Task 3 commit)

---

**Total deviations:** 3 auto-fixed (2 bugs, 1 blocking workaround)
**Impact on plan:** All three were necessary for correctness of the instrumentation and the resting fluid; the corner fix is exactly the class of issue the diagnostics were built to catch. No scope creep.

## Issues Encountered

- The plan specified `updateDispatchCount()` after `kernel.count = n`; that API does not exist in r185 (flow used an older three). Verified in r185 source that setting `count` alone is sufficient — noted under Decisions, not a code deviation.

## Live UAT Evidence (project Verification constraint)

CDP-driven headless Chrome (`--headless=new --enable-unsafe-webgpu --use-angle=metal`, real Metal WebGPU device) driving the actual lil-gui DOM; console clean in every run (only Vite debug lines + the expected `[diag]` stream).

**Task 1:** all four stats-gl panels visible and live (FPS 120, CPU, GPU, CPT 1.47→4.65ms across counts); "sim ms" 1.4–4.7ms tracking count; slider sweep 32768 → 131072 → 32768 via the real DOM input — settled screenshots show identical oil level with visibly different density; restDensity read back as exactly 1.5 / 6.0 / 1.5
**Task 2:** arrows appear only inside fluid, point along the collapse flow (hot/long mid-slosh → short/cool nubs at settle), vanish when toggled off; 120fps with view on at 32768
**Task 3:** `[diag]` lines at 2.2/s over a 10s rest window: nanCount 0 in all 22 samples, comHeight flat to 4 decimals (spread 0.0002), maxV stationary ~7.6–9.1; reset slosh spiked maxV to 24.0 then decayed to 8.76; FPS 120 with readback active (non-blocking)
**Final combined pass (post-fix):** settled comHeight 0.0499 @32k vs 0.0440 @131k (sub-cell — objective oil-level invariance), nanCount 0 at 131k, reset raised maxV 6.67 → 24.0 (sim demonstrably animating)

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Plan 01-04 (budget sweep + soak) has all its machinery: count slider + restDensity correction, CPT/sim-ms readouts, and the objective `[diag]` stream
- Empirical rest noise floor for the soak: maxV ≈ 8.5 grid units/s (single-particle outliers; cell-level field ~0); comHeight flat to 4 decimals at rest; nanCount must stay 0
- Async-readback pattern established for later phases (temperature probes, coupling forces)

## Known Stubs

None. All controls, readouts, and debug views are wired to the live simulation.

## Self-Check: PASSED

- `src/render/velocityView.ts` exists; `src/sim/mlsMpmSimulator.ts`, `src/ui/panel.ts`, `src/main.ts`, `src/render/particleView.ts` modified as specified
- Task commits `9a7c698`, `a4f33ee`, `8e23675` present in git log
- `npx tsc --noEmit && npm run build` exit 0
- must_haves greps: `trackCPT` in panel.ts (1), `calcLookAtMatrix` in velocityView.ts (3), `restDensity` in mlsMpmSimulator.ts (6), `resolveTimestampsAsync|hasFeature` in main.ts/panel.ts, `instanceIndex` in velocityView.ts, `getArrayBufferAsync` in main.ts (1) + mlsMpmSimulator.ts (2)
- Live UAT evidence captured for all three tasks + final combined pass
