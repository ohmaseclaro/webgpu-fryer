# Stack Research

**Domain:** Real-time browser-based 3D GPU particle fluid simulation (WebGPU deep-fryer sim)
**Researched:** 2026-07-19
**Confidence:** HIGH (versions verified via npm; approach verified against live reference projects)

## Recommended Stack

### Core Technologies

| Technology | Version | Purpose | Why Recommended |
|------------|---------|---------|-----------------|
| **Three.js** (`three/webgpu` + TSL) | 0.185.1 (r185) | Rendering framework, WebGPU compute host | WebGPURenderer is mature (official docs page, dedicated `three/webgpu` build). Three.js ships an **official MLS-MPM fluid compute example** (`webgpu_compute_particles_fluid`), and holtsetio/flow proves a full MLS-MPM sim in TSL compute at 60fps. You get scene graph, OrbitControls, tone mapping, environment lighting for the oil's specular look — and `wgslFn` as an escape hatch to raw WGSL when TSL is limiting. |
| **MLS-MPM** (Moving Least Squares Material Point Method) | — (algorithm) | Fluid simulation method | The proven-in-browser method for WebGPU at interactive rates. WebGPU-Ocean: ~100k particles on *integrated* graphics, ~300k on real GPUs, 2 substeps/frame; Splash improved to 1 substep. No neighbor search (grid scatter/gather with fixed-point `atomicAdd`) — the pattern WebGPU handles best. Critically for this project: **per-particle variable viscosity is native to the constitutive model** (temperature-dependent oil viscosity), the grid gives a free home for the temperature field, and rigid coupling is done at grid nodes (well-trodden in MPM literature). |
| **Rapier** (`@dimforge/rapier3d-compat`) | 0.19.3 | Rigid-body dynamics for thrown objects | Actively maintained Rust/WASM engine, deterministic, small API. Handles body–body contacts and basin-wall collisions robustly — the part not worth writing yourself. `-compat` variant embeds WASM as base64: zero Vite config. Fluid coupling is custom either way (see below); Rapier is the CPU half of that split. |
| **WebGPU compute (WGSL)** | Chrome 113+ / Safari 26+ | Simulation substrate | Required by project constraint. Target machine (Apple Silicon Mac, current Chrome/Safari) is fully covered — Safari shipped WebGPU on by default in Safari 26 (Sept 2025). |
| **TypeScript** | 7.0.2 | Language | Current stable (native Go compiler, ~10x faster typecheck). Vite transpiles independently of tsc, so TS7 is drop-in. If any tooling chokes on TS7, pin 5.9.x — no code changes. |
| **Vite** | 8.1.5 | Build tool / dev server | The unanimous choice across every reference project (WebGPU-Ocean, Splash, flow). WGSL imports via `?raw`, instant HMR for shader iteration. |

### Supporting Libraries

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| `@types/three` | 0.185.1 | Three.js typings | Always; keep version matched to `three`. |
| `@webgpu/types` | 0.1.71 | WebGPU API typings | If/when touching raw WebGPU beneath the renderer (custom passes, readback buffers). |
| `lil-gui` | 0.21.0 | Runtime parameter panel | Temperature control, sim tuning knobs, debug toggles — the standard in the three.js ecosystem. |
| `stats-gl` | 4.2.3 | GPU-aware perf HUD | Frame/compute timing during the entire 60fps budget-tuning effort. Works with WebGPURenderer (used by official three examples). |

### Development Tools

| Tool | Purpose | Notes |
|------|---------|-------|
| Vite dev server | HMR for shader/TSL iteration | Import standalone WGSL as `import shader from './x.wgsl?raw'` — no plugin needed. |
| `tsc --noEmit` | Typecheck gate | Vite doesn't typecheck; run tsc separately (fast under TS7). |
| Chrome DevTools WebGPU profiling + `chrome://gpu` | Compute pass timing | Use `timestamp-query` feature for per-pass GPU timings when tuning the particle/grid budget. |

## Key Architecture-Driving Choices

### Fluid method: MLS-MPM over FLIP/APIC and PBF/SPH

- **MLS-MPM (recommended):** APIC-quality transfer is built in (MLS-MPM is the successor to APIC-MPM). Weakly compressible via equation of state — **no pressure Poisson solve**, which is the expensive, convergence-fiddly part of FLIP on GPU. Variable viscosity, multi-material (oil + vapor bubbles as a second particle material), and grid-node rigid coupling are all natural. Every serious browser WebGPU fluid since 2024 uses it. Confidence: HIGH.
- **FLIP/APIC (rejected for v1):** Sharper splashes and true incompressibility, but requires an iterative pressure solve (Jacobi/multigrid in WGSL) *plus* a separate variable-viscosity solve to match what MLS-MPM gives free. Significantly more implementation risk for marginal visual gain at this scale. Revisit only if MLS-MPM's slight dissipation/compressibility visibly hurts.
- **PBF/SPH (rejected):** Neighbor search caps throughput (~30k particles in WebGPU-Ocean's own SPH mode vs 100k+ MLS-MPM on the same hardware), viscosity is faked (XSPH), incompressibility is iterative. Weakest physical accuracy — disqualified by the project's fidelity priority. Confidence: HIGH (direct same-codebase comparison in WebGPU-Ocean).

### Two-way fluid–rigid coupling: hybrid GPU/CPU split

The standard architecture for "GPU fluid + CPU rigid bodies," and the right one here (few bodies, huge fluid):

1. **CPU→GPU (cheap):** Upload each Rapier body's transform + linear/angular velocity per frame (tiny uniform buffer; ~10s of bodies max).
2. **GPU (sim):** Represent bodies as analytic SDFs (parametric primitives only — a deliberate project scope decision that makes this easy). Grid nodes inside a body get solid boundary conditions (body's velocity); momentum exchanged at those nodes is accumulated per-body into force/torque bins via `atomicAdd`.
3. **GPU→CPU (the tricky part):** Async readback (`mapAsync`) of per-body force/torque — a few hundred bytes. Apply to Rapier bodies as external forces next step. **One frame of latency is invisible at 60fps.** Buoyancy, drag, and splash reaction all emerge from this exchange; do not model buoyancy separately.

Rapier handles gravity, body–body stacking, and basin-wall contacts. Confidence: MEDIUM-HIGH (standard MPM coupling technique; no off-the-shelf browser implementation exists — this is the project's genuinely novel integration work, flag the phase for deeper research).

### Fluid surface: screen-space fluid rendering, not marching cubes

Depth pass → **Narrow-Range Filter** (Truong & Yuksel 2018, used by Splash — visibly better than bilateral) → normals → shade with refraction + Beer–Lambert absorption (golden oil tint) + environment reflection + thickness pass. Bubbles render as a separate instanced particle pass, not part of the surface. Marching cubes rejected: per-frame mesh extraction at oil-smoothness resolutions blows the frame budget and looks blobby; no reference project uses it. Confidence: HIGH (unanimous across WebGPU-Ocean, Splash, and GDC 2010 lineage).

## Installation

```bash
# Core
npm install three@0.185.1 @dimforge/rapier3d-compat@0.19.3 lil-gui stats-gl

# Dev dependencies
npm install -D vite typescript @types/three @webgpu/types
```

## Alternatives Considered

| Recommended | Alternative | When to Use Alternative |
|-------------|-------------|-------------------------|
| Three.js WebGPURenderer + TSL | **Raw WebGPU** (matsuoka-601 style) | If TSL's compute abstraction fights you on low-level control (fixed-point atomics, bind-group layout). Viable — WebGPU-Ocean/Splash prove it — but you rebuild camera, controls, tone mapping, resize handling, and post pipeline for zero fidelity gain. Escape hatch: TSL's `wgslFn` gives raw WGSL inside three, so full ejection should never be needed. |
| Three.js | **Babylon.js 9.17** | Its `ComputeShader` class takes raw WGSL directly, and it ships a built-in screen-space `FluidRenderer` — genuinely relevant. But zero MLS-MPM ecosystem, heavier engine, and every reference implementation you'll crib from is three/raw-WebGPU. Only pick it if you'd rather adapt its FluidRenderer than write screen-space passes. |
| Rapier (CPU, WASM) | **Custom GPU 6-DOF integrator** | Eliminates the readback hop entirely (whole loop stays on GPU). Worth it only if the 1-frame latency or WASM boundary measurably hurts — you'd hand-roll contact resolution against basin walls and body–body collision. Not for v1. |
| MLS-MPM | **FLIP/APIC** | If v2 demands sharper high-velocity splashes and you're ready to implement a WGSL pressure projection + viscosity solve. |

## What NOT to Use

| Avoid | Why | Use Instead |
|-------|-----|-------------|
| SPH/PBF with neighbor lists | Neighbor search is the bottleneck in WebGPU: ~30k particle ceiling vs 100k+ for MLS-MPM on identical hardware (WebGPU-Ocean's own A/B) | MLS-MPM grid scatter/gather |
| Marching cubes surface extraction | Per-frame cost + blobby results at real-time resolutions | Screen-space fluid rendering with narrow-range filter |
| `@dimforge/rapier3d` (non-compat) | Requires `vite-plugin-wasm` + top-level-await config for zero benefit at this scale | `@dimforge/rapier3d-compat` |
| WebGL2 / GPGPU-via-fragment-shader techniques (david.li-era FLIP) | No compute shaders, no atomics — forces awkward texture ping-pong architectures; project already mandates WebGPU | WebGPU compute + WGSL |
| `three-stdlib` / legacy `three/examples/jsm` WebGL-only addons | WebGPU builds use `three/addons` and TSL-native materials; mixing WebGL-era shader materials with WebGPURenderer fails | `three/webgpu`, `three/tsl`, `three/addons` |
| Ammo.js / Cannon-es for rigid bodies | Unmaintained (Ammo) or dormant (cannon-es); Rapier is the actively developed standard | `@dimforge/rapier3d-compat` |

## Stack Patterns by Variant

**If TSL compute hits a wall (exotic atomics patterns, subgroup ops):**
- Drop to `wgslFn` nodes within three, or run standalone compute passes on the renderer's `GPUDevice` (accessible via `renderer.backend`)
- Because partial ejection preserves the scene/camera/lighting stack while freeing the hot path.

**If particle budget falls short of the look (needs >~500k particles):**
- Profile substeps first (Splash reached 1 substep/frame vs WebGPU-Ocean's 2); then shrink grid resolution before particle count
- Because substep count multiplies every pass; grid resolution dominates P2G/G2P cost.

**If Safari-specific WGSL bugs appear on the target Mac:**
- Develop against Chrome (best WebGPU devtools), verify on Safari 26+ periodically
- Because the project targets one machine, not broad compat — don't burn budget on workarounds early.

## Version Compatibility

| Package A | Compatible With | Notes |
|-----------|-----------------|-------|
| three@0.185.1 | @types/three@0.185.1 | Keep versions in lockstep; typings track releases exactly. |
| three@0.185.x | Vite 8.x | Import from `three/webgpu` and `three/tsl` (not bare `three`) for the WebGPU build; tree-shakes cleanly. |
| typescript@7.0.2 | vite@8.1.5 | Vite transpiles via esbuild/oxc regardless of tsc — TS7 affects typecheck speed only. Fallback: typescript@5.9.x. |
| @dimforge/rapier3d-compat@0.19.3 | Vite 8 (no plugins) | WASM embedded as base64; async `init()` before first use. |

## Reference Projects (study these, in order)

| Project | What to Take From It |
|---------|---------------------|
| [matsuoka-601/Splash](https://github.com/matsuoka-601/Splash) (176★) | The current SOTA template: MLS-MPM at **1 substep/frame**, narrow-range-filter screen-space rendering, raymarched density shadows. TypeScript + WGSL + Vite, raw WebGPU. |
| [matsuoka-601/WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean) (532★) | The foundational implementation: fixed-point `atomicAdd` P2G scatter, MLS-MPM vs SPH A/B in one codebase, bilateral screen-space rendering. |
| [holtsetio/flow](https://github.com/holtsetio/flow) | MLS-MPM implemented **in Three.js TSL compute** — the direct proof and template for the recommended framework pairing. |
| [three.js `webgpu_compute_particles_fluid`](https://threejs.org/examples/webgpu_compute_particles_fluid.html) | Official, maintained-with-releases MLS-MPM TSL example — guaranteed compatible with the pinned three version. |
| [matsuoka-601/WaterBall](https://github.com/matsuoka-601/WaterBall) (390★) | MLS-MPM variant with different boundary handling (spherical) — useful for boundary-condition ideas. |
| Ten Minute Physics #18 (Matthias Müller, FLIP) / nialltl's MLS-MPM notes | Algorithm pedagogy: the clearest explanations of FLIP and MLS-MPM respectively. Read before writing WGSL. |

**Gap to flag for roadmap:** none of these implement two-way rigid coupling or a temperature field — those are this project's novel contributions on top of the Splash/flow foundation. The phases covering them need dedicated research (MPM rigid coupling papers; thermal MPM).

## Sources

- npm registry (2026-07-19) — verified latest: three 0.185.1, @types/three 0.185.1, @dimforge/rapier3d-compat 0.19.3, vite 8.1.5, typescript 7.0.2, @webgpu/types 0.1.71, @babylonjs/core 9.17.0, lil-gui 0.21.0, stats-gl 4.2.3 — HIGH
- github.com/matsuoka-601/WebGPU-Ocean README — MLS-MPM vs SPH particle counts, fixed-point atomicAdd P2G, screen-space rendering, stack — HIGH
- github.com/matsuoka-601/Splash README — 1-substep MLS-MPM, narrow-range filter (Truong & Yuksel 2018) — HIGH
- github.com/holtsetio/flow README — MLS-MPM in Three.js WebGPURenderer/TSL, based on WebGPU-Ocean — HIGH
- threejs.org — WebGPURenderer manual/docs pages, `webgpu_compute_particles_fluid` official example — HIGH
- Coupling architecture (GPU force accumulation + async readback to CPU rigid solver) — standard technique from MPM/graphics literature, no browser reference implementation found — MEDIUM
- Safari 26 WebGPU ship date (Sept 2025), Chrome 113+ macOS WebGPU — training data, consistent with project context — MEDIUM

---
*Stack research for: real-time WebGPU particle fluid simulation (deep fryer)*
*Researched: 2026-07-19*
