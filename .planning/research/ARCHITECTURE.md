# Architecture Research

**Domain:** Real-time browser-based GPU particle fluid simulation (WebGPU deep-fryer)
**Researched:** 2026-07-19
**Confidence:** HIGH (sim core + rendering, verified against working WebGPU implementations); MEDIUM (two-way coupling + bubble system — approaches proven in literature, but real-time WebGPU implementations are rare)

## Standard Architecture

Real-time GPU particle fluids are universally structured as a **hybrid particle–grid pipeline**: particles carry state (position, velocity, temperature), a background grid does the physics that is hard on particles (pressure/incompressibility, diffusion, boundary conditions), and per-frame transfer passes move data between them. FLIP, APIC, and MLS-MPM are all variations of this same staging — the architecture below holds for any of them.

The proven reference for this exact stack is matsuoka-601's WebGPU-Ocean: MLS-MPM on WebGPU compute, ~100k particles on integrated graphics / ~300k on a decent GPU at real-time rates, screen-space fluid rendering. That is the architecture to copy, extended with thermal, bubbles, and rigid coupling.

### System Overview

```
┌────────────────────────────────────────────────────────────────────┐
│  UI / INTERACTION LAYER (DOM + pointer events, CPU)                │
│  temperature dial · object library · custom builder · aim-and-throw│
│         │ writes params uniform + spawn-command buffer (CPU→GPU)   │
├─────────▼──────────────────────────────────────────────────────────┤
│  FRAME ORCHESTRATOR (main loop, TS)                                │
│  fixed timestep + substeps · encodes one command buffer per frame  │
│  owns all GPU buffer allocation · frame-graph of passes below      │
├────────────────────────────────────────────────────────────────────┤
│  SIMULATION CORE (WebGPU compute, per substep)                     │
│  ┌──────────┐ ┌──────────┐ ┌───────────────┐ ┌─────────┐ ┌───────┐ │
│  │clear grid│→│P2G scatter│→│grid update:   │→│G2P +    │→│advect │ │
│  │          │ │(atomicAdd)│ │forces·pressure│ │thermal  │ │       │ │
│  │          │ │fluid+solid│ │buoyancy·rigid │ │exchange │ │       │ │
│  │          │ │           │ │BC + force acc │ │         │ │       │ │
│  └──────────┘ └──────────┘ └───────┬───────┘ └─────────┘ └───────┘ │
│        particle buffers ↑          │ grid buffers                  │
│        (pos·vel·affine·temp)       │ (vel/mass atomics·temp·flags) │
├────────────────────────────────────▼───────────────────────────────┤
│  RIGID-BODY WORLD (tiny GPU pass or CPU, ~1–10 bodies)             │
│  6-DOF state buffer · analytic SDFs · integrate forces from grid   │
├────────────────────────────────────────────────────────────────────┤
│  BUBBLE SYSTEM (secondary particles, one-way: reads fluid state)   │
│  emit (moisture + convection) → advect (grid vel + buoyancy) →     │
│  pop at surface → compact                                          │
├────────────────────────────────────────────────────────────────────┤
│  RENDERER (render passes, reads sim buffers, never writes)         │
│  particle depth → narrow-range smooth → normals → thickness →      │
│  refraction/absorption composite · basin+bodies meshes · bubble    │
│  billboards · temperature-driven shimmer                           │
└────────────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Responsibility | Typical Implementation |
|-----------|----------------|------------------------|
| Frame orchestrator | Timestep/substep loop, pass scheduling, buffer ownership, single command encoder per frame | TS module; 2–4 sim substeps per rendered frame (WebGPU-Ocean uses 2 for stability) |
| Sim core | Fluid particle + grid buffers; the 5-pass compute pipeline; incompressibility; viscosity | WGSL compute shaders; P2G via `atomicAdd` on fixed-point grid values (floats don't have atomics in WGSL) |
| Thermal model | Per-particle temperature (Lagrangian advection is free), grid-side diffusion, Boussinesq buoyancy force, heater boundary condition, temperature→viscosity mapping | Not a separate runtime module — extra fields on existing particle/grid buffers, extra terms inside P2G/grid-update/G2P passes |
| Rigid-body world | 6-DOF state (position, quaternion, lin/ang velocity, inertia) for thrown food; analytic SDF per parametric primitive; basin collision | Small storage buffer + one single-workgroup compute pass; NOT a full physics engine |
| Coupling layer | Two-way exchange: bodies impose velocity BCs on grid nodes inside their SDF; fluid momentum change accumulated back as force/torque via atomics | Lives inside the grid-update pass; SDF-based coupling (grid nodes test `sdf(body, nodePos) < 0`) |
| Bubble system | Emit from moist immersed bodies + hot-region nucleation; advect by grid velocity + strong buoyancy; kill at surface | Separate particle buffer, 2–3 small compute passes; one-way coupled (reads fluid, doesn't write it) |
| Renderer | Screen-space fluid surface, scene meshes, bubbles, compositing | Simon Green GDC 2010 pipeline + narrow-range depth filter (Truong & Yuksel 2018) |
| UI/interaction | Temperature control, object presets/builder, aim-and-throw drag → spawn command with velocity vector | DOM overlay; writes one params uniform + a spawn ring buffer; reads back only async debug stats |

## Recommended Project Structure

```
src/
├── main.ts                 # bootstrap: WebGPU device, canvas, frame loop
├── orchestrator/           # frame graph: substep loop, pass encoding order
├── sim/
│   ├── buffers.ts          # all particle/grid buffer allocation + layouts (single owner)
│   ├── passes/             # one file per compute pass (clearGrid, p2g, gridUpdate, g2p, advect)
│   └── shaders/            # WGSL: p2g.wgsl, grid_update.wgsl, g2p.wgsl, ...
├── rigid/
│   ├── bodies.ts           # body state buffer, spawn/despawn, presets + parametric builder
│   └── shaders/            # rigid_integrate.wgsl, SDF functions (shared WGSL include)
├── bubbles/                # emit/advect/compact passes + shaders
├── render/
│   ├── fluidSurface/       # depth, narrow-range smooth, thickness, composite passes
│   ├── scene/              # basin, body meshes, bubble billboards, camera
│   └── shaders/
└── ui/                     # DOM controls, pointer→world raycast, params upload
```

### Structure Rationale

- **sim/buffers.ts as single owner:** hybrid pipelines have ~10 interdependent buffers (positions, velocities, affine matrices, temperatures, grid atomics ×2 for ping-pong, flags). One allocation site with documented layouts prevents the bind-group drift that plagues WebGPU projects.
- **One file per pass:** each compute pass is a natural unit (pipeline + bind group + dispatch). Mirrors how WebGPU-Ocean and every serious WebGPU sim is organized.
- **Thermal has no folder:** temperature is fields on existing buffers and terms in existing shaders, not a subsystem. Making it a "module" forces artificial boundaries through the middle of the P2G/G2P passes.
- **Shared WGSL SDF include:** rigid coupling (sim), rigid integration, and rendering all need the same analytic SDFs for the parametric primitives — one source of truth, string-included into shaders at pipeline creation.

## Architectural Patterns

### Pattern 1: Hybrid particle–grid core (FLIP/APIC/MLS-MPM staging)

**What:** Per substep: clear grid → scatter particle mass/momentum to grid (`atomicAdd` on fixed-point values) → grid update (gravity, buoyancy, viscosity, incompressibility, boundaries) → gather grid velocity back to particles → advect particles.
**When to use:** Always, for this project. The alternative (PBF/SPH with neighbor search) capped WebGPU-Ocean at ~30k particles before the author switched to grid transfer and hit 100k+ — neighbor search is the bottleneck, and the grid you get for free is exactly where thermal diffusion, buoyancy, and rigid boundary conditions want to live.
**Trade-offs:** Grid memory (a 64³–128³ grid of atomics); FLIP needs an iterative pressure solve (Jacobi/red-black, ~20–40 iterations as compute dispatches), MLS-MPM replaces it with a weakly-compressible equation of state (no iteration, slight compressibility). MLS-MPM is the pragmatic pick; the pass structure is identical either way, so the transfer scheme is swappable inside the sim core without touching any other component.

**Example (per-substep pass order):**
```typescript
// orchestrator/substep.ts — one encoder, N dispatches, no CPU in the loop
pass.dispatch(clearGrid);      // zero grid atomics
pass.dispatch(p2gFluid);       // scatter mass·momentum·heat  (atomicAdd)
pass.dispatch(p2gSolid);       // scatter rigid-surface samples (coupling, later phase)
pass.dispatch(gridUpdate);     // normalize, forces, buoyancy, viscosity(T),
                               // rigid SDF velocity BCs + force accumulation, walls
pass.dispatch(g2p);            // gather velocity + temperature back to particles
pass.dispatch(advect);         // move particles, clamp to basin
pass.dispatch(rigidIntegrate); // 1 workgroup: apply accumulated force/torque
pass.dispatch(bubbleEmit);     // read moisture/temp → append bubbles
pass.dispatch(bubbleAdvect);   // grid velocity + buoyancy, kill at surface
```

### Pattern 2: GPU-resident everything — no per-frame readback

**What:** All mutable simulation state (fluid particles, grid, rigid bodies, bubbles) lives in GPU storage buffers. CPU→GPU is a small params uniform (temperature setpoint, dt) plus a spawn-command ring buffer written on throw. GPU→CPU readback happens only for async, non-blocking debug/HUD stats.
**When to use:** Always. This is the decision that rules out driving coupling through a CPU physics engine.
**Trade-offs:** Rigid integration in WGSL instead of a library — but for 1–10 convex food items whose hard interactions are all *with the fluid*, a ~100-line 6-DOF integrator is less code than the Rapier↔GPU sync bridge, and `mapAsync` readback every frame would stall the pipeline and forfeit 60fps. (The user floated Rapier; this is the "more appropriate dedicated approach" caveat firing — Rapier earns its place only if body-vs-body stacking ever becomes a feature.)

**Example:**
```typescript
// ui → gpu, once per frame, fire-and-forget
device.queue.writeBuffer(paramsBuf, 0, new Float32Array([
  targetTempC, dt, heaterPower, viscosityScale,
]));
// throw: append {shapeParams, density, moisture, temp, pos, vel} to spawn ring
// gpu → cpu: only stats, only async: buf.mapAsync(READ) consumed frames later
```

### Pattern 3: SDF-based two-way rigid coupling inside the grid pass

**What:** Each body is an analytic SDF (sphere, capsule, rounded box — matches the parametric builder). During grid update, nodes with `sdf < 0` take the body's local velocity (solid velocity BC → splash, drag, displacement); the momentum the fluid would have kept is `atomicAdd`-accumulated into per-body force/torque bins, then one tiny pass integrates the bodies. Buoyancy/float-sink emerges from the pressure field acting through these BCs — never hand-coded.
**When to use:** From the first coupling phase. This is the SDF-coupling approach validated in recent real-time GPU work (SPH+SDF coupling with atomic impulse accumulation) and is the real-time simplification of CPIC-style MLS-MPM rigid coupling (Hu et al. 2018).
**Trade-offs:** Restricted to shapes with cheap SDFs — which the project already restricted itself to (presets + parametric primitives, no arbitrary meshes: the constraint pays off here). Thin/fast bodies can tunnel through grid cells; substeps and a particle-vs-SDF pushout in the advect pass cover it. This is the highest-risk component — flag its phase for dedicated research.

### Pattern 4: Screen-space fluid surface rendering

**What:** Render particles as camera-facing sphere sprites into a depth texture → smooth depth with the narrow-range filter → reconstruct normals from smoothed depth → additive thickness pass → composite with refraction (grab-pass of the scene), Beer–Lambert absorption tinted by oil color, Fresnel specular. Temperature shimmer = small time-varying normal/IOR perturbation scaled by local temperature (thickness-pass channel).
**When to use:** v1 rendering, unconditionally. It is what every real-time WebGPU fluid demo ships (WebGPU-Ocean uses exactly this), it reads particle buffers directly with zero sim-side changes, and cost scales with screen area not particle count.
**Trade-offs:** Surface only exists from the camera's view (fine — the fryer is viewed from above/side); marching-cubes mesh reconstruction gives a true mesh but costs a large compute budget better spent on particles. Defer mesh reconstruction unless screen-space visibly fails.

## Data Flow

### Per-frame flow

```
UI events (dial, drag-throw)
    ↓ writeBuffer: params uniform + spawn commands          [CPU→GPU, ~bytes]
Orchestrator: one command encoder
    ↓
×N substeps:
  fluid particles ──P2G──▶ GRID ◀──solid samples── rigid bodies
                            │  grid update: forces · buoyancy(T) ·
                            │  incompressibility · rigid velocity BCs
                            │  └─ atomicAdd force/torque ──▶ rigid state buffer
  fluid particles ◀──G2P──┘         (rigidIntegrate pass consumes it)
        │ advect + temp exchange with bodies (moisture ↓, body T ↑, oil T ↓)
        ▼
  bubble emit (moisture flux + hot-zone nucleation) → bubble advect/pop
    ↓
Render passes: fluid depth → smooth → normals → thickness →
               scene (basin, bodies) → fluid composite (refraction/absorption)
               → bubbles → HUD
    ↓
queue.submit() — CPU never waits on GPU
```

### Key data flows

1. **UI → sim (one-way, per frame):** params uniform (temperature, tuning) + spawn ring buffer. The sim never blocks on the UI and the UI never blocks on the sim.
2. **Fluid ↔ rigid (two-way, through the grid only):** bodies write velocity BCs into grid nodes; grid writes accumulated force/torque into body bins. Particles and bodies never interact directly — the grid is the sole coupling bus. This keeps the coupling O(grid nodes near bodies), not O(particles × bodies).
3. **Fluid/bodies → bubbles (one-way):** bubbles read grid velocity, temperature, and per-body moisture flux; they write nothing back. (Optional later: bubble volume as a divergence source in the pressure step for surface heave — explicitly a stretch goal.)
4. **Sim → renderer (one-way):** renderer binds particle position/temperature and body state buffers read-only. Rendering never mutates sim state.
5. **Heat:** heater params → grid cells at basin floor (heat flux BC) → grid diffusion → particles carry temperature Lagrangian-style → buoyancy force (Boussinesq) in grid update closes the convection loop. Cold moist body → local particle cooling + moisture-driven bubble emission closes the frying loop.

## Scaling Considerations

Scaling axis here is particle count / grid resolution against the ~60fps Apple Silicon budget, not users.

| Scale | Architecture Adjustments |
|-------|--------------------------|
| ~30k particles, 64³ grid | Works even with PBF/neighbor-search methods; too coarse for convincing splash detail in a full basin |
| ~100k particles, 64–96³ grid | The target. Proven on *integrated* graphics with MLS-MPM staging; Apple Silicon (M-series unified memory, real GPU) has headroom for the thermal + bubble + coupling passes on top |
| ~300k particles, 128³ grid | Reachable on M-series if passes stay lean; spend headroom here only after all features exist |

### Scaling priorities

1. **First bottleneck: P2G atomic contention + grid pass count.** Fix by fixed-point atomics (mandatory in WGSL anyway), fewer/larger fused passes, and keeping the pressure strategy iteration-free (weakly-compressible EOS) or low-iteration.
2. **Second bottleneck: substeps × passes.** Each substep replays the whole compute chain. 2 substeps is the WebGPU-Ocean-validated default; buy stability with slightly stiffer EOS before buying it with substeps.
3. **Non-bottleneck: rigid + bubble passes.** 1–10 bodies and ~10k bubbles are noise next to the fluid core. Don't optimize them.

## Anti-Patterns

### Anti-Pattern 1: CPU physics engine in the coupling loop

**What people do:** Run Rapier (WASM/CPU) for rigid bodies, read fluid forces back from the GPU each frame, push body transforms back up.
**Why it's wrong:** `mapAsync` readback is asynchronous by design; a synchronous per-frame GPU→CPU→GPU round trip either stalls the frame or introduces multi-frame coupling latency — floating objects visibly lag the waves. The engine's value (broadphase, stacks, joints) is irrelevant for a handful of food items in oil.
**Do this instead:** GPU-resident 6-DOF state + SDF coupling (Pattern 3). Body-vs-body: start with none (fluid separates them), add sphere-vs-SDF pushout if items visibly interpenetrate.

### Anti-Pattern 2: Choosing a neighbor-search method (SPH/PBF) for the core

**What people do:** Reach for PBF because "position-based" sounds simple, then build GPU spatial hashing + sort + neighbor lists.
**Why it's wrong:** Neighborhood search is the documented performance ceiling (WebGPU-Ocean: 30k particles with SPH → 100k+ after switching to grid transfer), and you still need a grid anyway for thermal diffusion and rigid BCs — you'd be maintaining two spatial structures.
**Do this instead:** Hybrid particle–grid (MLS-MPM recommended; FLIP acceptable). The grid is the shared substrate for pressure, heat, buoyancy, and coupling.

### Anti-Pattern 3: Bulk temperature scalar with faked convection

**What people do:** One global temperature number driving a noise-based shimmer shader.
**Why it's wrong:** Violates the project's core value — convection currents, hot/cold zones, and object cooling must emerge. Retrofitting a spatial field later touches every pass.
**Do this instead:** Per-particle temperature + grid temperature from day one of the thermal phase; it's one extra float per particle and one extra grid channel through the existing transfer passes.

### Anti-Pattern 4: Building the pretty surface before the fluid is real

**What people do:** Start with screen-space rendering and marching cubes against a placeholder sim, because visuals demo well.
**Why it's wrong:** The entire project's risk is concentrated in "does the fluid core hit 60fps at a convincing particle count on this machine." If it doesn't, every downstream feature re-budgets. Rendering polish against a fluid that later shrinks 3× is wasted tuning.
**Do this instead:** Debug-render particles as instanced colored spheres until the core is proven at target scale, then build the surface pipeline (build order below).

### Anti-Pattern 5: Scattered buffer ownership

**What people do:** Each module allocates its own GPU buffers and bind groups ad hoc.
**Why it's wrong:** The grid buffer alone is touched by five passes plus coupling plus bubbles; divergent layout assumptions between WGSL structs and TS allocation are the classic silent-corruption bug in WebGPU projects.
**Do this instead:** One buffer-registry module owns allocation and documents byte layouts; passes receive bind groups, never raw buffers.

## Integration Points

### External Services

None — fully local, static page. Only external dependency surface is the WebGPU API itself (Chrome/Edge/Safari on macOS) and optionally a thin renderer helper (or none: raw WebGPU is viable and keeps the render/sim buffer sharing trivial — stack research owns this call).

### Internal Boundaries

| Boundary | Communication | Notes |
|----------|---------------|-------|
| UI → orchestrator | params uniform + spawn ring buffer, per frame | One-way; UI never reads sim synchronously |
| Sim core ↔ rigid world | Grid only: SDF velocity BCs in; atomic force/torque bins out | The coupling bus; no direct particle↔body path |
| Sim/bodies → bubbles | Read-only: grid velocity, temperature, body moisture flux | One-way; keeps bubbles droppable/tunable without destabilizing fluid |
| Sim → renderer | Read-only storage buffer binds (particle pos/temp, body states, bubbles) | Renderer is a pure consumer |
| Orchestrator → everything | Owns pass order, substeps, dt; sole `queue.submit` caller | No module submits its own GPU work |

## Suggested Build Order

Dependencies and risk both point the same way: prove the fluid core first, on the actual target machine.

1. **Scaffold + debug rendering** — WebGPU device/canvas, camera, basin mesh, instanced-sphere particle rendering, frame loop. Everything after this is visible.
2. **Fluid core at target scale** *(highest risk — de-risk first)* — hybrid particle–grid sim; water settling and sloshing in the basin; measure particle count at 60fps on the Mac. This number budgets every later phase. Flag for phase research (transfer-scheme details, WGSL atomics, EOS tuning).
3. **Screen-space oil surface** — depth/smooth/normals/thickness/composite. Independent of features 4–6; makes the sim legible as oil, which helps tune everything after.
4. **Thermal + temperature UI** — per-particle temp, heater BC, grid diffusion, buoyancy, viscosity(T), the dial. Depends only on 2. Convection shimmer micro-bubbles can piggyback here as a purely visual preview.
5. **Rigid bodies + two-way coupling** *(second-highest risk)* — one thrown sphere first: body→fluid (splash from moving SDF BC), then fluid→body (force accumulation; float/sink by density), then aim-and-throw UI. Depends on 2; benefits from 3–4 for evaluation. Flag for phase research.
6. **Bubble system** — moisture-driven emission needs bodies (5) and temperature (4); convection micro-bubbles need only 4. Emit/advect/pop passes + billboard rendering.
7. **Object library + custom builder + polish** — presets, parametric builder UI (SDF params already exist from 5), runtime tuning, performance headroom spending.

Ordering rationale: 2 gates everything (perf budget). 3 and 4 are independent of each other and low-risk. 5 is the stated hard problem but needs a stable, tuned fluid to couple against — doing it before thermal would mean re-validating coupling after viscosity(T) lands. 6 consumes outputs of 4 and 5, so it must follow both.

## Sources

- [WebGPU-Ocean (matsuoka-601)](https://github.com/matsuoka-601/WebGPU-Ocean) — MLS-MPM on WebGPU, pass staging (P2G/grid/G2P via atomicAdd), 100k particles on iGPU / 300k on dGPU, 2 substeps/frame, screen-space rendering; SPH→MPM switch rationale (neighbor search ceiling at 30k). **HIGH confidence — working reference implementation.**
- [jeantimex/fluid](https://github.com/jeantimex/fluid) — WebGPU SPH + PIC/FLIP; prefix-sum linear grid neighbor search numbers. **MEDIUM.**
- [Codrops: WebGPU Fluid Simulations](https://tympanus.net/codrops/2025/02/26/webgpu-fluid-simulations-high-performance-real-time-rendering/) — ecosystem survey, compute-shader pipeline norms. **MEDIUM.**
- [A Narrow-Range Filter for Screen-Space Fluid Rendering (Truong & Yuksel, ACM i3D 2018)](https://ttnghia.github.io/posts/narrow-range-filter/) — depth-smoothing filter of choice; beats bilateral Gaussian on quality and cost. **HIGH.**
- Simon Green, *Screen Space Fluid Rendering for Games*, GDC 2010 — canonical depth/thickness/composite pipeline (used by WebGPU-Ocean). **HIGH.**
- [Hu et al., MLS-MPM with two-way rigid body coupling (SIGGRAPH 2018)](https://dl.acm.org/doi/10.1145/3197517.3201293) — CPIC-style rigid coupling in the MPM grid pass. **MEDIUM for real-time WebGPU applicability — flag coupling phase for research.**
- [Real-Time Two-Way Fluid–Rigid Interaction via SDF Coupling, GPU SPH](https://doi.org/10.3390/math14111845) — validates SDF-based coupling with atomic impulse accumulation in real time. **MEDIUM.**
- Ihmsen et al., *Unified Spray, Foam and Air Bubbles for Particle-Based Fluids* (2012) — standard secondary-particle (diffuse particle) architecture the bubble system follows. **MEDIUM — training-data recall, pattern widely reproduced.**

---
*Architecture research for: WebGPU particle-fluid deep-fryer simulation (fritadeira)*
*Researched: 2026-07-19*
