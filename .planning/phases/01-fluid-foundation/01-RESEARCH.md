# Phase 1: Fluid Foundation - Research

**Researched:** 2026-07-19
**Domain:** MLS-MPM GPU particle fluid in Three.js r185 TSL compute (WebGPU), app shell, instrumentation
**Confidence:** HIGH — the entire fluid core was verified line-by-line against the official three.js r185 example and holtsetio/flow source code, both fetched this session

## User Constraints (from PROJECT.md / STATE.md — no CONTEXT.md exists)

### Locked Decisions
- **MLS-MPM** (not SPH/PBF/FLIP) as the transfer scheme — final confirmation is this phase's solver spike (STATE.md)
- **WebGPU compute required**; no WebGL2 fallback — detection message only (PROJECT.md)
- **Three.js `three/webgpu` + TSL** stack per CLAUDE.md pinned versions (three 0.185.1, Vite 8.1.5, TS 7.0.2, lil-gui 0.21.0, stats-gl 4.2.3)
- **This phase's measured particle budget gates all later phase scopes** (STATE.md) — record the count-vs-ms curve, not just one number
- **Verification = live UAT**: burst screenshots ~1s apart proving animation, controls exercised, console clean (PROJECT.md Constraints)
- **Safari smoke test in every phase's definition of done** (STATE.md); develop in Chrome
- **Do NOT install Rapier in this phase** — coupling decision deferred to Phase 3 trigger (STATE.md)

### Claude's Discretion
- Grid dimensions (cubic 64³ default vs. rectangular), basin visual design, exact GUI layout, init particle arrangement

### Deferred (OUT OF SCOPE for Phase 1)
- Surface rendering (Phase 2), temperature (Phase 2), rigid bodies/throwing (Phase 3), bubbles (Phase 4)

## Summary

Phase 1 is a copy-adapt job, not research-grade work. The official three.js r185 example `webgpu_compute_particles_fluid` (fetched and read in full this session) is a complete MLS-MPM fluid in pure TSL — five compute kernels, fixed-point i32 atomics on a struct grid buffer, runtime-adjustable particle count, instanced particle rendering, OrbitControls, and WebGPU detection — guaranteed compatible with the pinned three@0.185.1 since it ships inside that release. holtsetio/flow (also read in full) is the same simulator productionized: runtime uniforms for stiffness/viscosity/speed, a pause flag, a dt-scaling slow-motion knob, a debug point renderer, a velocity-oriented instanced renderer, and the critical `restDensity ∝ particleCount` correction the official example lacks. Between the two, every kernel, buffer layout, and control pattern this phase needs exists in verified, working source. **No raw WGSL / `wgslFn` is needed for Phase 1** — TSL's `struct(...{atomic: true})`, `atomicAdd`, `atomicLoad`, `atomicStore`, `Loop`, and `If/Return` cover the entire pipeline.

What the references do NOT provide — and where this phase's real engineering lives — is exactly the requirements SIM-03/04/05 add on top: both references tie sim dt to frame delta (clamped), have no CFL velocity clamp, no reset, no single-step, and no objective stability diagnostics. The plan must add: a fixed-timestep controller (fixed dt = 1/60, accumulator clamped to ≤2 steps/frame, `THREE.Timer.connect(document)` for tab-visibility resets), a CFL clamp in g2p (~3 lines), a GPU-side deterministic init kernel (doubles as reset), slow-mo by scaling dt down (flow's `speed` knob proves this stable), and a tiny diagnostics reduction + `renderer.getArrayBufferAsync` readback (max|v|, NaN count, center-of-mass height) to make the 10-minute soak test objective instead of eyeball-only.

Instrumentation is fully solved off-the-shelf: stats-gl 4.2.3 with `{trackGPU: true, trackCPT: true}` gives FPS, GPU render ms, and a dedicated compute-pass (CPT) panel; three r185's `WebGPURenderer({trackTimestamp: true})` + `renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE)` + `renderer.info.compute.timestamp` gives the sim-step ms number for the HUD. The WebGPU backend auto-requests every adapter-supported feature (verified in r185 WebGPUBackend.js source), so `timestamp-query` needs only a presence check, not negotiation.

**Primary recommendation:** Scaffold Vite 8 vanilla-ts, port the official r185 example's five kernels nearly verbatim (keeping its normalized-[0,1] unit system and constants: stiffness 50, restDensity 1.5, viscosity 0.1, fixedPoint 1e7, workgroup 64, grid 64³), then layer flow's control patterns (runtime count via `kernel.count + updateDispatchCount()`, `restDensity ∝ count`, pause/speed) and the new fixed-timestep + reset + diagnostics work on top.

## Architectural Responsibility Map

All tiers are client-side (static page, no backend):

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| MLS-MPM sim (5 kernels) | GPU compute (TSL) | — | 32k–260k particles; only viable on GPU |
| Particle/velocity debug rendering | GPU render (TSL nodes) | — | Reads sim storage buffers directly, zero readback |
| Frame loop, fixed timestep, pass ordering | CPU (TS main loop) | — | Sole `renderer.compute`/`render` caller |
| Time controls (pause/reset/slow-mo/step) | CPU (TS state) | GPU (init kernel for reset) | Flags + dt scaling on CPU; reset re-runs GPU init kernel |
| Camera orbit/zoom with bounds | CPU (OrbitControls) | — | Stock addon, constraint properties |
| HUD (fps, count, sim ms) | CPU (stats-gl + lil-gui DOM) | GPU (timestamp queries) | stats-gl reads renderer.info timestamps |
| Soak diagnostics (max|v|, NaN, drift) | GPU compute (reduction) | CPU (async readback, throttled) | Few-hundred-byte readback every ~30 frames |
| WebGPU detection gate | CPU (DOM overlay) | — | `WebGPU.isAvailable()` before any renderer work |

## Standard Stack

### Core (Phase 1 installs — subset of project stack; NO Rapier this phase)

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `three` (`three/webgpu`, `three/tsl`, `three/addons`) | 0.185.1 | Renderer, TSL compute host, OrbitControls, WebGPU detection | Ships the working MLS-MPM example this phase ports; published 2026-07-01 [VERIFIED: npm registry] |
| `vite` | 8.1.5 | Dev server/build | Reference projects all use Vite; zero config for this stack [VERIFIED: npm registry] |
| `typescript` | 7.0.2 | Language | Per stack research; pin 5.9.x only if tooling chokes [VERIFIED: npm registry] |
| `lil-gui` | 0.21.0 | Parameter panel (time controls, sim knobs, debug toggles) | three-ecosystem standard [VERIFIED: npm registry] |
| `stats-gl` | 4.2.3 | FPS/GPU/CPT HUD | `trackCPT` = compute-pass panel, WebGPURenderer support via `stats.init(renderer)` [CITED: github.com/RenaudRohlinger/stats-gl README] |

### Supporting (dev deps)

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `@types/three` | 0.185.1 | Typings | Always; lockstep with three [VERIFIED: npm registry] |
| `@webgpu/types` | 0.1.71 | WebGPU typings | tsconfig `"types"` entry; needed for any raw device access [VERIFIED: npm registry] |

**Installation:**
```bash
npm create vite@latest . -- --template vanilla-ts
npm install three@0.185.1 lil-gui@0.21.0 stats-gl@4.2.3
npm install -D @types/three@0.185.1 @webgpu/types@0.1.71
# vite + typescript come from the template; align to vite@8.1.5 / typescript@7.0.2
```

tsconfig additions: `"types": ["@webgpu/types", "vite/client"]`, `"moduleResolution": "bundler"`.

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| TSL kernels (recommended) | Raw WGSL via `wgslFn` | Zero need demonstrated — both references implement the full sim in plain TSL. Reserve `wgslFn` for future exotic patterns (subgroups, workgroup-shared memory) |
| lil-gui | three r185 `Inspector` (`three/addons/inspector/Inspector.js`) | The official example uses the new Inspector (params GUI + profiler in one). lil-gui is locked by stack research; note Inspector exists as a dev-only profiling aid for per-kernel timings |
| `kernel.count` + `updateDispatchCount()` (flow) | Indirect dispatch via `IndirectStorageBufferAttribute` (official example) | Indirect is fancier than needed; flow's CPU-side count update is simpler and sufficient. Both verified working |
| flow's tweakpane / vite-plugin-tsl-operator | — | Skip both: lil-gui is locked; the TSL operator plugin is sugar (official example uses plain `.mul()/.add()` chaining, which is fine) |

## Package Legitimacy Audit

`slopcheck` on this machine is an unrelated Python tool (it pip-installs PyPI packages — side effects were reverted this session). Manual verification was performed instead: correct-ecosystem registry check (`npm view`), postinstall-script audit, download counts, and source-repo confirmation. All seven packages are top-of-ecosystem with official repos and **no postinstall scripts**.

| Package | Registry | Downloads/wk | Source Repo | postinstall | Disposition |
|---------|----------|--------------|-------------|-------------|-------------|
| three@0.185.1 | npm | 11.6M | github.com/mrdoob/three.js | none | Approved |
| @types/three@0.185.1 | npm | 7.2M | github.com/DefinitelyTyped/DefinitelyTyped | none | Approved |
| vite@8.1.5 | npm | 144M | github.com/vitejs/vite | none | Approved |
| typescript@7.0.2 | npm | 220M | github.com/microsoft/TypeScript | none | Approved |
| lil-gui@0.21.0 | npm | 169k | github.com/georgealways/lil-gui | none | Approved |
| stats-gl@4.2.3 | npm | 3.0M | github.com/RenaudRohlinger/stats-gl | none | Approved |
| @webgpu/types@0.1.71 | npm | 5.7M | github.com/gpuweb/types | none | Approved |

**Packages removed due to [SLOP]:** none. **Packages flagged [SUS]:** none.

## Architecture Patterns

### System Architecture Diagram

```
page load
   │
   ▼
WebGPU.isAvailable()? ──no──▶ DOM overlay: WebGPU.getErrorMessage()  [SIM-06]
   │ yes
   ▼
WebGPURenderer({ trackTimestamp, requiredLimits }) → await renderer.init()
   │
   ▼
computeAsync(initKernel)  ← also invoked by Reset button        [SIM-04]
   │
   ▼
setAnimationLoop ─ every frame:
   timer.update() → accumulator += clamp(delta) × ... (pause ⇒ skip)
   │
   ├─ while (accumulator ≥ dtFixed, max 2):          [fixed timestep, SIM-03]
   │    renderer.compute(clearGrid)
   │    renderer.compute(p2g1)      — scatter mass·momentum, i32 atomicAdd
   │    renderer.compute(p2g2)      — density → EOS pressure + viscous stress
   │    renderer.compute(updateGrid)— normalize, wall BCs, atomic→float buffer
   │    renderer.compute(g2p)       — gather, gravity, CFL clamp, advect, walls
   │    (every ~30 frames) renderer.compute(diagReduce)
   │
   ├─ renderer.render(scene, camera)
   │     scene: basin mesh · particle view (points|instanced) · velocity arrows
   │     all views read particle/grid storage buffers directly (no readback)
   │
   ├─ stats.update() · resolveTimestampsAsync(COMPUTE) → HUD sim-ms  [UI-03]
   └─ (throttled) getArrayBufferAsync(diagBuffer) → console/HUD drift stats
```

### Recommended Project Structure

```
src/
├── main.ts               # detection gate, renderer init, frame loop, resize
├── sim/
│   ├── mlsMpmSimulator.ts  # buffers, uniforms, 5 kernels + init/diag kernels
│   └── structuredArray.ts  # struct-buffer helper (ported from flow, MIT)
├── render/
│   ├── particleView.ts     # points view + instanced-mesh view, |v| coloring
│   ├── velocityView.ts     # grid-node instanced arrows          [REND-03]
│   └── basin.ts            # fryer basin mesh aligned to sim walls
├── controls/
│   └── timeControl.ts      # pause/resume/reset/slow-mo/single-step [SIM-04/05]
└── ui/
    └── panel.ts            # lil-gui + stats-gl wiring            [UI-03]
```

Keep it this flat. One simulator class (flow's shape), one file per view, one control module.

### Pattern 1: TSL MLS-MPM kernel set (the core port)

**What:** Five compute kernels on two buffers: a particle struct buffer (`position: vec3, velocity: vec3, C: mat3` — 20 floats after WebGPU alignment) and a grid cell buffer of 4 atomic i32s (`x,y,z,mass`) plus a decoded `vec4` float grid buffer.
**When to use:** This is the whole sim. Port from the official example (guaranteed r185-compatible), cross-checking flow for the production variants.
**Key mechanics (all verified in source):**
- Fixed-point atomics: `encodeFixedPoint = f32 → int(f32 × 1e7)`, `decode = int → float/1e7`. i32 range gives ±214 headroom in decoded units — ample at these velocity scales, but the CFL clamp (below) is also the overflow guard.
- Quadratic B-spline weights (`w0/w1/w2` from `fract(gridPos) − 0.5`), 3×3×3 `Loop` scatter/gather.
- EOS pressure `max(0, (ρ/ρ₀)^5 − 1) × stiffness` — the `max(0,…)` clamp prevents negative-pressure clumping.
- Viscous stress from the affine matrix: `stress += (C + Cᵀ) × dynamicViscosity` — per-particle viscosity is native (Phase 2's temperature→viscosity hook is literally this one line).
- Grid BCs in `updateGrid`: zero the normal velocity component in a ~2-cell guard band per axis (free-slip walls; this IS the rectangular fryer basin).
- `g2p`: rebuild `C = 4·B`, apply gravity, advect, clamp position to `[2, gridSize−2]` cells, plus soft wall-spring on predicted position (`wallStiffness ≈ 0.3` in flow; official uses a rounded-box force — a fryer basin has rounded interior corners, so the official `clampToRoundedBox` is directly adoptable).
- Workgroup size 64: `.compute(count, [64,1,1])`.
- Guard every particle kernel with `If(instanceIndex.greaterThanEqual(uint(numParticlesUniform)), Return())` so a runtime count below buffer capacity is safe (flow pattern).

**Unit system decision:** Copy the official example's scheme verbatim — positions normalized to [0,1], `gridPos = position × gridSize`, dt in seconds, gravity ≈ −96 (9.81²), stiffness 50, restDensity 1.5, viscosity 0.1. It's the constant-set proven at r185. flow uses grid-unit positions with stiffness 3 / dt 0.1 — equivalent up to scaling; do NOT mix constants between the two systems.

### Pattern 2: Runtime particle count + restDensity correction

**What:** Pre-allocate buffers at `maxParticles` (recommend 8192×32 = 262,144 ≈ 21 MB particle buffer — far under default 128 MB binding limit; no `maxStorageBufferBindingSize` bump needed). Slide active count at runtime: set `kernel.count = n; kernel.updateDispatchCount()` for p2g1/p2g2/g2p, update `numParticles` uniform, set mesh `count`/`instanceCount`.
**Critical addition the official example lacks:** rest density must scale with active count or the oil level changes with the budget slider. flow's formula: `restDensity = baseDensity × (particles / referenceCount)` (its `0.25 × particles/8192`). With the official's constants: `restDensity = 1.5 × (particles / 32768)` when the spawn volume is fixed. This keeps "basin half-full of oil" true at every budget setting — load-bearing for SIM-03 and the budget measurement.

### Pattern 3: Fixed-timestep controller (new work — references don't have it)

**What:** `THREE.Timer` with `timer.connect(document)` (uses the Page Visibility API to avoid giant post-background deltas — verified in r185 Timer.js source). Accumulate clamped delta; run at most 2 fixed steps of `dtFixed = 1/60` per frame; drop the backlog beyond that (brief slow-motion instead of explosion on hitches).
**Controls mapping:**
- **Pause/resume** — boolean gate around the kernel chain (flow's `run` flag)
- **Slow-mo** — `timeScale ∈ [0.05, 1]` multiplies the dt uniform passed to kernels (flow's `speed` knob proves dt-scaling stable; smaller dt is strictly MORE stable, so slow-mo can never destabilize). Do not allow >1 in Phase 1.
- **Single-step** — while paused, a button runs the kernel chain exactly once at `dtFixed`
- **Reset** — re-run the GPU init kernel (below); no CPU upload needed
- **CFL clamp** — in g2p after all velocity contributions: clamp velocity magnitude to `k × cellSize / dt` with k ≈ 0.4–0.5, exposed as a debug tunable. Neither reference has it; it is the hitch/overflow insurance SIM-03 requires.

### Pattern 4: GPU init kernel = deterministic reset

**What:** Instead of CPU-side `Math.random()` fill (both references), an `initKernel` compute pass writes particle state from `instanceIndex` via TSL `hash()`: jittered lattice filling the lower ~45% of the basin interior, velocity = 0, C = 0. Run once at startup (`await renderer.init()` then `computeAsync(initKernel)`) and again on Reset.
**Why:** (a) reset without re-uploading buffers, (b) deterministic across runs — combined with i32 `atomicAdd` (integer addition is order-independent, so P2G sums are exactly deterministic), enables the run-to-run determinism check from PITFALLS #3 via `getArrayBufferAsync` comparison.

### Pattern 5: Debug views as pure buffer consumers

**What (all three verified in flow/official source):**
- **Points view:** `THREE.Points` + `PointsNodeMaterial` with `positionNode` reading the particle buffer (flow's PointRenderer, 34 lines). Color by `velocity.length()` via `colorNode` for a live |v| heat view.
- **Instanced mesh view:** merged low-poly icosahedron + `MeshStandardNodeMaterial.positionNode = attribute('position') + particleBuffer.element(instanceIndex).get('position')` (official example). `frustumCulled = false` mandatory on both.
- **Velocity arrows (REND-03):** instanced cone/elongated-box, one per decimated grid node (e.g., every 2nd cell = 32³ instances). `positionNode`: derive cell coords from `instanceIndex`, read the decoded `vec4` grid buffer (xyz = velocity, w = mass), orient with flow's `calcLookAtMatrix` TSL function (cross-product basis, ~10 lines, verified), scale length by `clamp(|v|)` and scale to 0 where mass ≈ 0 (hides empty cells — no compaction needed). Toggle = `object.visible`.

### Pattern 6: Instrumentation (UI-03)

**What:**
- `new Stats({ trackGPU: true, trackCPT: true }); stats.init(renderer); document.body.appendChild(stats.dom)` — FPS, CPU, GPU (render-pass ms), CPT (compute-pass ms) panels. [CITED: stats-gl README]
- `new WebGPURenderer({ trackTimestamp: true, requiredLimits: { maxStorageBuffersInVertexStage: 1 } })` — trackTimestamp enables the query pool; the storage-buffer-in-vertex limit is what the official example requests for buffer-driven meshes. r185's backend auto-requests every adapter feature, so `timestamp-query` is present when the browser supports it; guard with `renderer.hasFeature('timestamp-query')` and fall back to CPU frame timing (Safari may lack it). [VERIFIED: r185 WebGPUBackend.js source]
- Per frame: `renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE)` then read `renderer.info.compute.timestamp` (ms) → lil-gui readout "sim ms". `renderer.info.render.timestamp` for render ms. [VERIFIED: r185 Renderer.js/Info.js source]
- Particle count is CPU-known (the uniform) — display directly; no readback.

### Pattern 7: Soak diagnostics readback (SIM-03 verification)

**What:** A small reduction kernel (atomicMax of encoded |v|, atomicAdd of NaN flags, atomicAdd of particle heights → center-of-mass) into a ~32-byte stats buffer; every ~30 frames `renderer.getArrayBufferAsync(statsAttribute)` (verified API, r185 Renderer.js line 1951) → HUD/console. A monotonic center-of-mass trend = volume drift; NaN count > 0 = solver corruption; max|v| at rest above noise floor = jitter. This makes the 10-minute soak objectively pass/fail and doubles as the Phase-1 seed of the project's async-readback pattern.

### Anti-Patterns to Avoid

- **dt from rAF delta** (both references do this!): explodes on hitches; use the fixed-timestep controller. The official example clamps delta to ≤1/60 which prevents explosion but makes sim speed track display refresh — on a 120 Hz ProMotion Mac it would halve/vary effective speed. Fixed dt + accumulator solves both.
- **Changing restDensity without scaling** — official example's own comment: "it might cause the simulation to become unstable." Only change it via the count-proportional formula.
- **CPU-side particle re-upload for reset** — init kernel is cheaper and deterministic.
- **Reading back particle buffers per frame** — only the tiny diag buffer crosses to CPU, throttled.
- **Skipping the `instanceIndex ≥ count` guard** — dispatches round up to workgroup multiples; unguarded kernels write out of the active range.
- **`renderer.compute()` before backend init** — r185 warns and redirects; do `await renderer.init()` explicitly before the init kernel.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| MLS-MPM kernels | From-scratch WGSL | Port official r185 example TSL kernels | Guaranteed-compatible working code in the pinned release |
| Struct buffer layout/alignment | Manual byte-offset math | flow's `StructuredArray` helper (~120 lines, MIT — credit in CREDITS) | WebGPU alignment (vec3→16B, mat3→48B) is the classic silent-corruption bug; helper handles it + the `setAtomic` toggle trick |
| Camera | Custom orbit code | `OrbitControls` from `three/addons` with `minDistance/maxDistance/maxPolarAngle/enablePan=false` | Official example uses exactly this with WebGPURenderer |
| WebGPU detection UI | Manual `navigator.gpu` probing | `WebGPU.isAvailable()` / `WebGPU.getErrorMessage()` from `three/addons/capabilities/WebGPU.js` | Official pattern; returns a ready-made DOM message element |
| Perf HUD | Custom timestamp plumbing | stats-gl `trackGPU/trackCPT` + `trackTimestamp: true` | Query pools, buffer resolution, averaging all handled |
| Device/feature negotiation | Manual `requestAdapter/requestDevice` | WebGPURenderer parameters (`requiredLimits`) | Backend requests all supported features automatically |
| GUI | Custom DOM controls | lil-gui | Locked in stack |

**Key insight:** every "hard" WebGPU problem in this phase (atomics, alignment, timestamps, detection, dispatch sizing) already has a verified solution in the pinned three release or a 120-line MIT helper. Custom code should be confined to: timestep controller, CFL clamp, init/diag kernels, restDensity formula, velocity-arrow view.

## Common Pitfalls

### Pitfall 1: Frame-tied dt (inherited from the references)
**What goes wrong:** Copying the references verbatim ties sim speed to display refresh and hitch length.
**How to avoid:** Fixed dt=1/60, clamped accumulator (≤2 steps), `Timer.connect(document)`, CFL clamp in g2p.
**Warning signs:** Sim runs fast/slow on 120 Hz display; explosion when devtools opens.

### Pitfall 2: restDensity / particle-count mismatch
**What goes wrong:** Sliding the budget slider changes oil level or destabilizes pressure.
**How to avoid:** `restDensity = base × (count / referenceCount)` with fixed spawn volume (flow-verified).
**Warning signs:** Basin drains or overflows as count changes; pressure oscillation at rest.

### Pitfall 3: Unit-system mixing
**What goes wrong:** Grafting flow constants (stiffness 3, dt 0.1, gravity 0.2 — grid units) onto official-example code (normalized positions, stiffness 50, gravity −96) → instant explosion or gel.
**How to avoid:** Adopt the official example's system wholesale; treat flow's numbers as pattern references only.

### Pitfall 4: Fixed-point overflow under splash pileups
**What goes wrong:** 1e7 multiplier leaves ±214 decoded headroom per cell channel; extreme velocity pileups overflow i32 silently.
**How to avoid:** CFL clamp bounds contributions; keep `fixedPointMultiplier` a named constant; debug assert via diag kernel NaN/max checks.
**Warning signs:** Single-cell velocity spikes during dense splashes; run-to-run divergence.

### Pitfall 5: Invisible GPU-driven meshes
**What goes wrong:** Buffer-positioned meshes cull away (bounding sphere at origin) or points never appear.
**How to avoid:** `frustumCulled = false` on every buffer-driven object (both references do this); `InstancedBufferGeometry.instanceCount` set every frame.

### Pitfall 6: timestamp-query absent (Safari)
**What goes wrong:** HUD sim-ms silently reads 0, or code assumes the feature.
**How to avoid:** `renderer.hasFeature('timestamp-query')` gate; fall back to CPU `performance.now()` around the compute chain (approximate but honest). [ASSUMED: Safari 26 may lack timestamp-query — verify in the phase's Safari smoke test]

### Pitfall 7: Boundary guard-band mismatch
**What goes wrong:** Particles reach cells whose 3×3×3 neighborhood indexes off-grid → corrupt scatter, leaks at corners.
**How to avoid:** Keep the reference invariants together: `cellIndex = ivec3(gridPos) − 1`, grid BC band at <2 / >size−2 (flow) and particle clamp `[2, size−2]` + wall-spring at 3 cells. Change none of them independently.

### Pitfall 8: Treating the soak as an eyeball test
**What goes wrong:** "Looks still" hides mm-scale drift/jitter; SIM-03 unverifiable.
**How to avoid:** Diag readback (max|v|, CoM height, NaN count) logged over 10 min; flat trend = pass. Verification steps should quote these numbers.

## Code Examples

All snippets verified against fetched r185/flow source (condensed).

### WebGPU gate + renderer init (SIM-06)
```typescript
// Source: three.js r185 examples/webgpu_compute_particles_fluid.html
import * as THREE from 'three/webgpu';
import WebGPU from 'three/addons/capabilities/WebGPU.js';

if (WebGPU.isAvailable() === false) {
  document.body.appendChild(WebGPU.getErrorMessage()); // style/replace with own overlay
  throw new Error('No WebGPU support');
}
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  trackTimestamp: true,
  requiredLimits: { maxStorageBuffersInVertexStage: 1 },
});
await renderer.init(); // before any computeAsync
```

### Buffers (official example, exact)
```typescript
// Source: three.js r185 example — particle struct is 20 floats due to alignment
const particleStruct = struct({
  position: { type: 'vec3' }, velocity: { type: 'vec3' }, C: { type: 'mat3' },
});
const particleBuffer = instancedArray(maxParticles, particleStruct);
const cellStruct = struct({
  x: { type: 'int', atomic: true }, y: { type: 'int', atomic: true },
  z: { type: 'int', atomic: true }, mass: { type: 'int', atomic: true },
});
const cellBuffer = instancedArray(cellCount, cellStruct);
const cellBufferFloat = instancedArray(cellCount, 'vec4'); // decoded vel + mass
```

### P2G scatter core (official example, exact pattern)
```typescript
// Source: three.js r185 example p2g1Kernel — fixed-point atomicAdd scatter
const encodeFixedPoint = (f32) => int(f32.mul(1e7));
// inside 3x3x3 Loop:
atomicAdd(cell.get('x'), encodeFixedPoint(velContrib.x));
atomicAdd(cell.get('mass'), encodeFixedPoint(massContrib));
// kernel: Fn(() => {...})().compute(particleCount, [64, 1, 1])
```

### Runtime particle count (flow, exact)
```typescript
// Source: holtsetio/flow mlsMpmSimulator.js update()
numParticlesUniform.value = n;
for (const k of [p2g1, p2g2, g2p]) { k.count = n; k.updateDispatchCount(); }
particleMesh.count = n; // and pointsGeometry.instanceCount = n
// every particle kernel begins with:
If(instanceIndex.greaterThanEqual(uint(numParticlesUniform)), () => Return());
```

### Fixed-timestep frame loop (new work; Timer API verified)
```typescript
const timer = new THREE.Timer();
timer.connect(document); // Page Visibility API — no giant delta after tab switch
const DT = 1 / 60; let accumulator = 0;

function frame() {
  timer.update();
  if (!state.paused) accumulator += Math.min(timer.getDelta(), 0.1);
  let steps = 0;
  while (accumulator >= DT && steps < 2) { simStep(DT * state.timeScale); accumulator -= DT; steps++; }
  if (accumulator > DT) accumulator = 0; // drop backlog — hitch becomes slow-mo, never explosion
  renderer.render(scene, camera);
  stats.update();
}
function simStep(dt) {
  dtUniform.value = dt;
  renderer.compute(clearGrid); renderer.compute(p2g1); renderer.compute(p2g2);
  renderer.compute(updateGrid); renderer.compute(g2p);
}
// single-step button: if (state.paused) simStep(DT);
// reset button: await renderer.computeAsync(initKernel);
```

### Camera bounds (official example values, adapted)
```typescript
// Source: three.js r185 example
const controls = new OrbitControls(camera, renderer.domElement);
controls.minDistance = 1; controls.maxDistance = 3;
controls.maxPolarAngle = Math.PI * 0.4; // stay above the oil line
controls.enablePan = false;
```

### Sim-step timing readout (r185 API, verified in source)
```typescript
// Source: r185 Renderer.js resolveTimestampsAsync + Info.js compute.timestamp
if (renderer.hasFeature('timestamp-query')) {
  await renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE);
  hud.simMs = renderer.info.compute.timestamp; // ms for this frame's compute
}
```

### Velocity-arrow orientation (flow, exact)
```typescript
// Source: holtsetio/flow particleRenderer.js — TSL lookAt basis for oriented instances
const calcLookAtMatrix = Fn(([target]) => {
  const ww = normalize(vec3(target)).toVar();
  const uu = normalize(cross(ww, vec3(0, 0, 1))).negate().toVar();
  const vv = normalize(cross(uu, ww)).negate().toVar();
  return mat3(uu, vv, ww);
}).setLayout({ name: 'calcLookAtMatrix', type: 'mat3',
               inputs: [{ name: 'direction', type: 'vec3' }] });
// arrow positionNode: cellCoordsFromInstanceIndex → read cellBufferFloat →
// mat.mul(localArrowVertex.mul(vec3(1,1,|v|))).add(cellCenter); scale 0 if mass≈0
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Raw WGSL + hand-rolled bind groups (WebGPU-Ocean/Splash) | TSL compute with struct atomics in `three/webgpu` | matured through r16x–r185 | Full MLS-MPM without leaving TSL; official example ships in r185 |
| WebGL2 GPGPU texture ping-pong fluids | WebGPU compute + i32 atomics | Chrome 113+ / Safari 26 | Project's hard constraint; no fallback |
| SPH/PBF neighbor search (~30k ceiling) | MLS-MPM grid scatter/gather (100k+) | 2024+ browser fluids | Locked decision, confirmed by this phase's spike |
| stats.js FPS-only | stats-gl 4.x GPU + CPT panels via renderer timestamps | stats-gl 3+/three r16x+ | Sim-step ms on the HUD without custom plumbing |
| Manual feature negotiation | r185 backend auto-requests all adapter features | r18x | Only `requiredLimits` + presence checks needed |

**Deprecated/outdated:** `three/examples/jsm` WebGL-era ShaderMaterial addons with WebGPURenderer (use `three/addons` + node materials); `@dimforge/rapier3d` non-compat (irrelevant this phase — no Rapier at all).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Safari 26 may lack `timestamp-query`; WGSL uniformity strictness differs from Chrome | Pitfall 6, smoke test | HUD falls back to CPU timing; kernel tweaks needed for Safari — caught by per-phase smoke test |
| A2 | M3 Max holds ≥100k particles at 60fps with 1 step/frame | Budget procedure | Phase exit measurement answers this empirically; roadmap already treats later scopes as budget-conditional |
| A3 | Target Mac display may be 120 Hz ProMotion | Fixed-timestep design | Design already refresh-independent; only affects rAF cadence |
| A4 | stats-gl CPT panel interoperates cleanly with `renderer.compute()` (non-async) calls in the loop | Instrumentation | Fallback: read `renderer.info.compute.timestamp` directly into lil-gui (verified API) |
| A5 | `hash()` TSL function suffices for jittered lattice init | Init kernel | Fallback: one-time CPU Float32Array init (official pattern) + keep array for CPU reset path |

## Open Questions

1. **Grid dimensions: cubic 64³ vs rectangular (e.g., 64×48×64)?**
   - What we know: both references use cubic 64³; flow's `gridSize` is an ivec3 uniform so non-cubic works; a home-fryer basin footprint is roughly square.
   - Recommendation: start 64³ (verified constants), treat non-cubic as a tuning option. Claude's discretion.
2. **1 vs 2 sim steps per frame at target scale**
   - What we know: WebGPU-Ocean used 2 substeps; Splash proved 1 at higher counts; both fetched references run 1.
   - Recommendation: default 1; expose substeps 1–2 in the debug folder; the budget measurement records both configurations if 1 shows instability at high counts.
3. **Exact rest-state jitter threshold for the soak pass**
   - What's unclear: no reference quantifies "still"; pick max|v| noise floor empirically on day one of the soak (record it in the parameter manifest).
   - Recommendation: verifier requires flat CoM-height trend + zero NaN + max|v| below the recorded floor for 10 min.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | Vite dev/build | ✓ | v22.23.1 | — |
| npm | installs | ✓ | 10.9.8 | — |
| Chrome | primary dev browser (WebGPU + devtools) | ✓ | installed | — |
| Safari | smoke test (WebGPU on by default in 26+) | ✓ | 26.5 | — |
| Apple Silicon GPU | 60fps target | ✓ | M3 Max | — |
| npm registry access | package install | ✓ | verified this session | — |

**Missing dependencies:** none. Greenfield repo (only CLAUDE.md + .planning) — the phase scaffolds `package.json` from scratch.

## Security Domain

Static, local, single-user page: no auth, sessions, server, or untrusted input — ASVS V2/V3/V4 do not apply. The relevant "security" domain is long-running-GPU-page robustness (per project PITFALLS research):

| Concern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Uncapped runtime tunables (particle count) → device OOM/loss | DoS | Pre-allocate `maxParticles`; GUI slider hard-capped to it; grid size fixed at init |
| Unbounded shader work → Metal watchdog device kill | DoS | Kernels are bounded 3×3×3 loops; keep dispatches split (already 5 passes) |
| Device loss (sleep/wake, GPU reset) → frozen page | Availability | Phase 1: log-and-message skeleton on `device.lost` (via `renderer.backend.device`); full pipeline rebuild deferred to Phase 4 polish per research |
| NaN propagation corrupting the particle buffer | Integrity | Diag kernel NaN counter + CFL clamp; reset button recovers |

## Sources

### Primary (HIGH confidence — fetched and read this session)
- three.js r185 `examples/webgpu_compute_particles_fluid.html` (raw.githubusercontent.com, tag r185) — complete TSL MLS-MPM: kernels, buffers, constants, indirect dispatch, OrbitControls bounds, WebGPU gate, `requiredLimits`
- holtsetio/flow `src/mls-mpm/mlsMpmSimulator.js`, `particleRenderer.js`, `pointRenderer.js`, `structuredArray.js`, `conf.js`, `app.js` (master) — production variants: runtime count, restDensity∝count, pause/speed, guard pattern, `setAtomic` trick, `calcLookAtMatrix`, points debug view
- three.js r185 `src/renderers/common/Renderer.js` (`resolveTimestampsAsync`, `getArrayBufferAsync`, `computeAsync`), `src/renderers/webgpu/WebGPUBackend.js` (auto feature request, `requiredLimits`, timestamp pools), `src/renderers/common/Info.js` (`compute.timestamp`), `src/core/Timer.js` (`connect` → Page Visibility API)
- npm registry (2026-07-19) — all seven package versions, publish dates, no postinstall scripts, download counts, repo URLs
- stats-gl README (github.com/RenaudRohlinger/stats-gl) — `trackGPU`/`trackCPT` options, `stats.init(renderer)` WebGPURenderer flow

### Secondary (MEDIUM confidence)
- Project research docs (.planning/research/STACK.md, ARCHITECTURE.md, PITFALLS.md, SUMMARY.md — 2026-07-19) — MLS-MPM rationale, pitfall catalogue, phase gates
- matsuoka-601/WebGPU-Ocean & Splash READMEs (via project research) — substep counts, particle-scale expectations

### Tertiary (LOW confidence — flagged)
- Safari 26 feature-surface specifics (timestamp-query availability, uniformity strictness) — training data + project research; resolved by the phase's Safari smoke test

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — versions re-verified on npm today; pairing proven by in-release example
- Sim core port: HIGH — two complete, working source implementations read line-by-line
- Timestep/reset/diagnostics additions: HIGH design confidence — small, standard patterns composed from verified APIs (`Timer.connect`, `getArrayBufferAsync`, dt-scaling proven by flow)
- Instrumentation: HIGH — APIs verified in r185 source + stats-gl README
- Safari behavior: MEDIUM — smoke test required
- Particle budget on M3 Max: unknown by design — this phase's exit deliverable

**Research date:** 2026-07-19
**Valid until:** ~2026-08-19 (stable: pinned three release; re-verify only if three is bumped)

---

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| SIM-01 | 3D fryer basin with oil at ~60fps on target Mac | Full stack + kernel port (Patterns 1–2); basin = grid wall BCs + aligned mesh; budget procedure below |
| SIM-02 | GPU particle fluid (MLS-MPM) on WebGPU at measured budget | Official r185 TSL kernels (Pattern 1); runtime count + restDensity∝count (Pattern 2); measurement: start 32k, step +4096 via slider, watch CPT ms, record full count-vs-ms curve, pick max count at 60fps with headroom noted for later phases |
| SIM-03 | Oil at rest stays at rest through 10-min soak + hitches | Fixed-timestep controller + accumulator clamp + `Timer.connect` (Pattern 3); CFL clamp; EOS `max(0,·)`; restDensity formula; objective diag readback (Pattern 7); Pitfalls 1–4, 7–8 |
| SIM-04 | Pause, resume, reset without reload | `run` gate (flow-verified); GPU init kernel reset (Pattern 4) |
| SIM-05 | Slow-mo + single-step while paused | dt-scaling timeScale (flow `speed`-verified stable); stepOnce at fixed dt (Pattern 3) |
| SIM-06 | Clear "requires WebGPU" message | `WebGPU.isAvailable()` / `getErrorMessage()` gate before renderer init (Code Example 1) |
| REND-03 | Velocity-field debug view toggle | Grid-node instanced arrows via `calcLookAtMatrix` + decoded grid buffer, mass-gated scaling (Pattern 5); plus |v|-colored points view |
| UI-01 | Orbit/zoom within sensible bounds | OrbitControls min/maxDistance, maxPolarAngle, enablePan=false (official-example values, Code Example) |
| UI-03 | FPS, particle count, sim-step timing HUD | stats-gl trackGPU/trackCPT + `resolveTimestampsAsync(COMPUTE)` + `info.compute.timestamp` + lil-gui readouts (Pattern 6) |
</phase_requirements>
