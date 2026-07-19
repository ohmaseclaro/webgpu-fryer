<!-- GSD:project-start source:PROJECT.md -->
## Project

**Fritadeira**

A web page hosting a real-time 3D simulation of a deep fryer: a rectangular fryer basin filled with cooking oil, simulated as a true GPU particle fluid. The user controls oil temperature and throws objects in; every splash, ripple, bubble, and float/sink behavior emerges from the physics simulation rather than being predefined animation. Built primarily for the author, tuned to run at ~60fps on an Apple Silicon Mac.

**Core Value:** The oil's behavior emerges naturally from real physical simulation — heating, convection, bubbling, splashing, buoyancy, and wave propagation are all simulated, never canned.

### Constraints

- **Tech**: WebGPU compute required — full GPU particle fluid was chosen over a WebGL2-compatible heightfield hybrid for maximum emergent realism.
- **Performance**: ~60fps on the author's Apple Silicon Mac — simulation resolution is tuned to this budget, not to broad hardware.
- **Realism**: Physical accuracy is the top priority; when fidelity and convenience conflict, fidelity wins within the real-time budget.
- **Verification**: Nothing is "done" on claims alone. Final acceptance requires live UAT by the agent in the in-app browser: launch the app, capture a burst of screenshots ~1s apart to confirm the simulation is actually animating (bubbles moving, waves propagating), exercise the temperature control and object drops, and check the console for errors. Static "it compiles" or a single screenshot is not sufficient.
<!-- GSD:project-end -->

<!-- GSD:stack-start source:research/STACK.md -->
## Technology Stack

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
### Fluid surface: screen-space fluid rendering, not marching cubes
## Installation
# Core
# Dev dependencies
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
- Drop to `wgslFn` nodes within three, or run standalone compute passes on the renderer's `GPUDevice` (accessible via `renderer.backend`)
- Because partial ejection preserves the scene/camera/lighting stack while freeing the hot path.
- Profile substeps first (Splash reached 1 substep/frame vs WebGPU-Ocean's 2); then shrink grid resolution before particle count
- Because substep count multiplies every pass; grid resolution dominates P2G/G2P cost.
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
## Sources
- npm registry (2026-07-19) — verified latest: three 0.185.1, @types/three 0.185.1, @dimforge/rapier3d-compat 0.19.3, vite 8.1.5, typescript 7.0.2, @webgpu/types 0.1.71, @babylonjs/core 9.17.0, lil-gui 0.21.0, stats-gl 4.2.3 — HIGH
- github.com/matsuoka-601/WebGPU-Ocean README — MLS-MPM vs SPH particle counts, fixed-point atomicAdd P2G, screen-space rendering, stack — HIGH
- github.com/matsuoka-601/Splash README — 1-substep MLS-MPM, narrow-range filter (Truong & Yuksel 2018) — HIGH
- github.com/holtsetio/flow README — MLS-MPM in Three.js WebGPURenderer/TSL, based on WebGPU-Ocean — HIGH
- threejs.org — WebGPURenderer manual/docs pages, `webgpu_compute_particles_fluid` official example — HIGH
- Coupling architecture (GPU force accumulation + async readback to CPU rigid solver) — standard technique from MPM/graphics literature, no browser reference implementation found — MEDIUM
- Safari 26 WebGPU ship date (Sept 2025), Chrome 113+ macOS WebGPU — training data, consistent with project context — MEDIUM
<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->
## Conventions

Conventions not yet established. Will populate as patterns emerge during development.
<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->
## Architecture

Architecture not yet mapped. Follow existing patterns found in the codebase.
<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->
## Project Skills

No project skills found. Add skills to any of: `.claude/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->
## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->



<!-- GSD:profile-start -->
## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
