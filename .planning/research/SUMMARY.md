# Project Research Summary

**Project:** Fritadeira
**Domain:** Real-time browser-based 3D GPU particle fluid simulation (WebGPU deep-fryer)
**Researched:** 2026-07-19
**Confidence:** HIGH (sim core, rendering, stack) / MEDIUM (two-way coupling, thermal — the project's novel work)

## Executive Summary

Fritadeira is a physics-first interactive fluid toy: a fryer basin of oil simulated as a true GPU particle fluid, where splashes, convection, bubbling, and float/sink behavior emerge from simulation rather than animation. The genre has a well-established recipe, proven by live browser implementations (WebGPU-Ocean, Splash, holtsetio/flow): a hybrid particle–grid solver (MLS-MPM) running as WebGPU compute at 100k–300k particles, rendered with screen-space fluid surface reconstruction (narrow-range depth filtering, refraction, Beer–Lambert absorption). Experts do not use SPH/PBF neighbor-search methods (30k-particle ceiling) or marching cubes (frame-budget killer). The recommended stack — Three.js WebGPURenderer + TSL compute (with `wgslFn` escape hatch to raw WGSL), TypeScript, Vite — has a working MLS-MPM-in-TSL proof (flow) and an official three.js example, so the fluid core and surface rendering are copy-adapt work, not research.

What no reference implements is precisely what makes this project itself: a spatial temperature field with emergent convection, moisture-driven vapor bubbling, and two-way fluid–rigid coupling for thrown food. These three features are where all the genuine risk lives, and the research is unanimous on how to contain it: prove the fluid core at target scale on the actual Mac first (its measured particle budget gates every later phase), keep the grid as the sole coupling bus between fluid and rigid bodies (SDF velocity BCs in, atomically accumulated force/torque out), model bubbles as secondary particles (never a second fluid phase — a two-phase solver at oil:vapor density ratios is an open research problem), and carry temperature on particles (grid advection's numerical diffusion kills convection).

The dominant process risks are equally clear: no debug visualization (tuning millions of invisible GPU numbers blind), timestep tied to frame rate (explosion on the first frame hitch), tuning parameters to mask bugs across half-built subsystems, and treating Safari/Metal as an afterthought on a project whose stated target includes Safari. Mitigation is structural: debug views ship in the same phase as each field they visualize, fixed timestep + CFL clamp land with the first solver milestone, every phase exits through a physical acceptance test (still oil stays still; dropped sphere settles; convection cells form), and Safari smoke tests are in every phase's definition of done.

## Key Findings

### Recommended Stack

Full detail in [STACK.md](STACK.md). Versions verified against npm 2026-07-19; framework pairing verified against live reference projects.

**Core technologies:**
- **Three.js 0.185.1** (`three/webgpu` + TSL): rendering + compute host — official MLS-MPM fluid example exists; `wgslFn` gives raw WGSL when TSL limits; scene/camera/lighting for free
- **MLS-MPM** (algorithm): fluid method — APIC-quality transfer, no pressure Poisson solve, per-particle variable viscosity native (temperature-dependent oil), grid gives a free home for the temperature field and rigid coupling
- **TypeScript 7.0.2 + Vite 8.1.5**: language/build — unanimous across reference projects; WGSL via `?raw` imports; pin TS 5.9.x if tooling chokes
- **`@dimforge/rapier3d-compat` 0.19.3**: rigid-body fallback (see Reconciled Tensions — not the default coupling path)
- **lil-gui 0.21.0 + stats-gl 4.2.3**: parameter panel and GPU-aware perf HUD — both required from Phase 1 (stats gate the particle budget; live tuning gates everything)

**What NOT to use:** SPH/PBF neighbor search (30k ceiling vs 100k+ for MLS-MPM, same hardware), marching cubes, WebGL2 GPGPU tricks, Ammo/cannon-es, WebGL-era three addons with WebGPURenderer.

### Expected Features

Full detail in [FEATURES.md](FEATURES.md).

**Must have (table stakes):**
- Pause/resume/reset, orbit camera, FPS + particle-count + sim-ms readout, WebGPU detection with clear failure message — the shell every physics toy has, all LOW cost
- Screen-space fluid surface + particle/surface render toggle — 3D fluids are judged on the surface; particle mode stays forever as the debug view
- Live parameter response (no restart) — falls out of uniform-driven architecture, must be designed in from day one
- Idle attract state — hot oil shimmering with convection micro-bubbles; free once the temperature field exists

**Should have (differentiators — no surveyed comparable has any of these):**
- Spatial temperature field + convection + a temperature dial with real consequences (viscosity, shimmer, bubbling vigor)
- Two-way fluid–rigid coupling with aim-and-throw insertion — a class above the genre's mouse-force interaction
- Physically true moisture-driven bubbling (clean oil shimmers; moist food erupts)
- Preset object library (floaters, sinkers, frozen/moist eruptors) + custom parametric builder (UI over the same schema; presets first)
- Debug field visualizations (temperature heatmap ships WITH the temperature field, not after)

**Defer (v1.x / v2+):**
- Time-scale/slow-mo, single-step, trajectory preview arc — cheap adds once wanted
- Stirring tools, sizzle audio, cooking visuals, save/share/gallery, mesh import, mobile/quality ladder — out of scope or v2+

**Key UX conflict to resolve early:** throw-drag vs orbit-camera-drag share the mouse. Mode toggle or modifier key; comparables sidestep this entirely so there is no pattern to copy.

### Architecture Approach

Full detail in [ARCHITECTURE.md](ARCHITECTURE.md). Universal hybrid particle–grid pipeline: particles carry state (position, velocity, affine matrix, temperature), the grid does what's hard on particles (pressure, diffusion, boundary conditions, coupling), per-substep transfer passes move data between them. Everything mutable lives GPU-resident; CPU→GPU is a tiny params uniform + spawn ring buffer; GPU→CPU is only an async few-hundred-byte stats/coupling summary via a ring of staging buffers.

**Major components:**
1. **Frame orchestrator (TS)** — fixed timestep + substeps, pass scheduling, sole `queue.submit` caller; single buffer-registry module owns all allocations and layouts (prevents the classic WebGPU silent-corruption bug)
2. **Sim core (WGSL compute)** — clear grid → P2G scatter (fixed-point `atomicAdd`; WGSL has no float atomics) → grid update (forces, buoyancy, viscosity(T), rigid BCs) → G2P → advect
3. **Thermal model** — not a module: extra fields on existing buffers, extra terms in existing passes; temperature carried on particles, diffused on grid, Boussinesq buoyancy closes the convection loop
4. **Rigid-body world + coupling layer** — analytic SDFs for parametric primitives; grid is the sole coupling bus (velocity BCs in, atomic force/torque bins out); one tiny integration pass
5. **Bubble system** — separate secondary-particle buffer, one-way coupled (reads fluid, writes nothing back), hard pool cap
6. **Renderer** — pure consumer of sim buffers: depth → narrow-range smooth → normals → thickness → refraction/absorption composite; bubbles as billboards

### Critical Pitfalls

Full detail in [PITFALLS.md](PITFALLS.md) — 15 catalogued with phase mapping. Top five:

1. **No debug visualization before the pretty renderer** — debug particle/grid/field views are a Phase 1 deliverable and never get deleted; every new field ships with its view
2. **Timestep tied to frame rate → explosion on frame hitch** — fixed dt + substepping + CFL velocity clamp + accumulator clamp, in the first solver milestone
3. **P2G scatter races (WGSL has no float atomics)** — fixed-point i32 `atomicAdd` with a deliberately chosen scale factor (overflow on hot cells under splashes); verify with run-to-run determinism checks
4. **Coupling that injects energy (perpetual-motion fryer)** — conserve momentum by construction (equal/opposite impulses same step), multi-sample submerged fraction (never a binary flag), explicit relative-velocity drag (physically justified in viscous oil), fixed known coupling latency; exit criterion: dropped floater settles, logged kinetic energy decays
5. **Tuning before correctness** — strict physical phase gates (still oil stays still 10 min before thermal; convection cells form before bubbling; sphere settles at correct depth before throw polish) + a parameter manifest for every non-physical constant

## Reconciled Tensions

Two disagreements across research files, resolved here so the roadmap has one story.

### 1. Rigid-body coupling: GPU-resident integrator vs Rapier

- STACK.md recommends Rapier (`@dimforge/rapier3d-compat`) with async force/torque readback (fixed 1-frame latency).
- ARCHITECTURE.md recommends a GPU-resident ~100-line 6-DOF WGSL integrator, calling CPU-engine-in-the-loop an anti-pattern (delayed feedback → bobbing jitter; the readback bridge is more code than the integrator).
- PITFALLS.md accepts either, with conditions, and says measure before committing.

**Resolution — recommended default: GPU-resident 6-DOF integrator.** All three files agree on everything up to the integrator: grid-only coupling bus, analytic SDF bodies, atomic force/torque accumulation. The only question is who integrates 1–10 bodies. Two of three files favor GPU-resident; the project's most-watched moment (splash → settle → bob) is exactly where 1-frame delayed feedback hurts most; body–body contact needs are minimal (fluid separates bodies; the basin is an SDF); and fidelity is the stated top priority. Rapier's real value (broadphase, stacks, joints) is irrelevant at this body count.

**Decision trigger — final call lands in the coupling phase (Phase 5) research spike.** Adopt Rapier (with fixed exactly-1-frame latency + explicit coupling damping, per PITFALLS.md) if either: (a) the GPU integrator's contact handling (body–body pushout, wall restitution) exceeds ~2–3 days of work, or (b) measured settle-test jitter with the GPU path is somehow worse than the Rapier path. Keep the option cheap: the async ring-buffer readback pattern is built in Phase 1 regardless (needed for HUD stats), so switching costs a bridge module, not an architecture change. Do not install Rapier until the trigger fires.

### 2. Transfer scheme: MLS-MPM vs FLIP/APIC

- STACK.md is firm on MLS-MPM. ARCHITECTURE.md and PITFALLS.md note FLIP/APIC as alternatives sharing the identical pass architecture.

**Resolution — default: MLS-MPM.** APIC-quality transfer built in (sidesteps the FLIP-noise/PIC-mush tradeoff, PITFALLS #4, and PBF surface clumping, #6), no iterative pressure solve (weakly-compressible EOS), native variable viscosity for viscosity(T), and it is what every serious browser WebGPU fluid since 2024 uses. **The final call is confirmed in the solver phase (Phase 2) spike**, and the architecture makes it cheap: P2G/grid/G2P staging, buffers, and every downstream component are scheme-agnostic, so a swap to FLIP/APIC touches only sim-core internals. The FLIP-specific pitfalls (pressure-solve iterations, blend-ratio tuning) apply only if that swap ever happens; the scheme-independent ones (CFL clamp, fixed-point atomics, volume drift, boundary SDFs) apply regardless and are budgeted in Phase 2.

## Implications for Roadmap

All four research files converge on the same 7-phase shape. FEATURES' dependency graph, ARCHITECTURE's build order, and PITFALLS' phase mapping are mutually consistent.

### Phase 1: WebGPU Foundation + Debug Rendering
**Rationale:** Everything after this must be visible and measurable; platform negotiation done once, correctly.
**Delivers:** Device/limits negotiation (explicit `maxStorageBufferBindingSize`/`maxBufferSize`, feature-detect `timestamp-query`), device-loss recovery skeleton, canvas + constrained orbit camera + basin mesh, instanced-particle debug rendering, fixed-timestep loop skeleton, async ring-buffer readback pattern (trivial payload), stats HUD, lil-gui shell, pause/reset, WebGPU-detection message.
**Addresses:** Table-stakes shell (camera, stats, pause/reset, detection).
**Avoids:** Pitfalls 1 (debug viz), 10 (readback pattern), 12 (Safari/limits). Safari smoke test enters every phase's definition of done from here.

### Phase 2: Fluid Core at Target Scale
**Rationale:** Highest risk. The measured particle count at 60fps on the actual Mac budgets every later phase; nothing else is trustworthy until this number exists.
**Delivers:** MLS-MPM compute pipeline (clear/P2G/grid-update/G2P/advect) in TSL/WGSL, fixed-point atomic scatter with chosen scale factor, CFL clamp + substep policy, basin SDF boundaries (free-slip grid BCs + particle projection — never position clamps only), density-drift control, oil settling and sloshing convincingly.
**Uses:** three/webgpu TSL compute, `wgslFn` escape hatch, stats-gl timing.
**Exit gate:** 10-minute rest-state soak (no jitter, no volume drift, no leaks), hitch resilience (devtools/tab-switch/window-drag), run-to-run determinism check, measured particle budget recorded.
**Avoids:** Pitfalls 2–7.

### Phase 3: Screen-Space Oil Surface
**Rationale:** Independent of thermal and coupling; makes the sim legible as oil, which improves all later tuning. Deliberately after the core is proven (anti-pattern: polishing rendering against a fluid that later shrinks 3×).
**Delivers:** Depth sprites → narrow-range filter (world-space-scaled radius) → normal reconstruction → thickness pass → refraction + Beer–Lambert golden-oil absorption + Fresnel composite; particle/surface toggle (debug view survives).
**Avoids:** Pitfall 11 (verify with camera-orbit-during-splash test).

### Phase 4: Thermal Field + Convection + Temperature UI
**Rationale:** Prerequisite for bubbling; independent of coupling; landing viscosity(T) before coupling avoids re-validating coupling afterward.
**Delivers:** Per-particle temperature through existing transfer passes, heater-floor heat-flux BC, grid diffusion, Boussinesq buoyancy (applied pre-projection), temperature→viscosity mapping, temperature dial, temperature heatmap debug view (same phase as the field), convection micro-shimmer preview.
**Exit gate:** Convection cells visibly form at target grid resolution within the CFL clamp; cold-ingot test produces a descending cool plume.
**Avoids:** Pitfall 14, anti-pattern 3 (bulk scalar + faked shimmer).

### Phase 5: Rigid Bodies + Two-Way Coupling + Aim-and-Throw
**Rationale:** Second-highest risk and the project's genuinely novel integration work; needs a stable, tuned, thermally-correct fluid to couple against. Throw UI is pointless before coupling (an unsplashing throw reads as broken).
**Delivers:** Analytic-SDF bodies, grid velocity BCs + atomic force/torque accumulation, 6-DOF integration (default GPU-resident; see Reconciled Tensions), emergent float/sink by density, entry substepping/swept-SDF for fast throws + throw-speed clamp derived from cell size, aim-and-throw input (pointer sampled at native rate, velocity fit over last ~100ms), camera/throw mode split, first 2–3 preset objects.
**Exit gate:** Every preset settles to stable float/sink rest; logged kinetic energy decays after each splash; max-speed corner flick — no tunneling, no rogue particles, splash scales with speed.
**Avoids:** Pitfalls 8, 9, 10.

### Phase 6: Bubble System (Moisture Eruption + Convection Shimmer)
**Rationale:** Last major feature by dependency — moisture bubbling needs temperature (4) and bodies with moisture reservoirs (5).
**Delivers:** Secondary-particle bubbles (decision locked now: never a second fluid phase): nucleation on moist hot surfaces driven by local temperature + moisture reservoir, advection by grid velocity + buoyancy, surface pop with ripple impulse, hard pool cap with rate scaling, billboard rendering; convection micro-bubbles for clean-oil attract state.
**Exit gate:** Max-moisture object at full bubbling holds frame rate; no immortal or airborne bubbles.
**Avoids:** Pitfall 13.

### Phase 7: Object Library + Builder + Polish
**Rationale:** Builder is UI over the preset schema proven in Phases 5–6; polish spends measured headroom, never assumed headroom.
**Delivers:** Full preset library (floater, sinker, frozen/moist eruptor), custom parametric builder, two-tier parameter panel curation (physical controls up front, solver internals collapsed), parameter manifest completed, headroom spend (particles/grid up toward ~300k/128³ if budget allows), device-loss recovery hardened, full Safari pass, live-UAT acceptance per PROJECT.md (burst screenshots, temperature + drop exercises, console clean).
**Avoids:** Pitfall 15 (manifest + gates enforced throughout).

### Phase Ordering Rationale

- **Phase 2 gates everything:** the 60fps particle budget on the one target machine is the project's load-bearing number; every feature re-budgets if it moves.
- **3 and 4 are independent of each other** and both low-risk relative to 5; either order works, but surface-then-thermal lets convection be tuned while looking at oil, not confetti.
- **5 before 6:** bubble nucleation reads body moisture and local temperature; coupling must exist and be stable first.
- **Risk fronting:** the two research-flagged hard problems (solver at scale, coupling) sit at positions 2 and 5 — each entered only after its prerequisites are provably stable, per the phase-gate discipline PITFALLS demands.

### Research Flags

Phases likely needing deeper research during planning (`/gsd-plan-phase --research-phase <N>`):
- **Phase 2 (fluid core):** transfer-scheme final confirmation, fixed-point scale factor selection, EOS stiffness tuning, TSL-vs-`wgslFn` boundary — study Splash/flow/WebGPU-Ocean sources directly
- **Phase 4 (thermal):** no browser comparable simulates heat; thermal-MPM literature + real-time convection scaling (exaggerated expansion coefficient within CFL) needs a dedicated pass
- **Phase 5 (coupling):** the novel work — no off-the-shelf browser implementation exists; CPIC-style MLS-MPM coupling (Hu 2018) + SDF-coupling real-time work; integrator decision (GPU vs Rapier) resolved here

Phases with standard patterns (skip research-phase):
- **Phase 1:** WebGPU bootstrap + limits negotiation is thoroughly documented (toji.dev, webgpufundamentals)
- **Phase 3:** screen-space fluid rendering is a canonical pipeline (GDC 2010 lineage + Truong & Yuksel filter, working reference in Splash)
- **Phase 6:** secondary/diffuse-particle bubbles are an industry-standard pattern (Ihmsen 2012); the risky design decision is already made
- **Phase 7:** UI + tuning over proven systems

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | HIGH | Versions verified via npm; framework pairing proven by live reference projects incl. official three.js MLS-MPM example |
| Features | MEDIUM-HIGH | Feature sets verified against live comparables; differentiators are by definition uncharted |
| Architecture | HIGH (core, rendering) / MEDIUM (coupling, bubbles) | Sim + rendering verified against working WebGPU implementations; coupling proven in literature but not in-browser |
| Pitfalls | HIGH (solver/coupling/rendering) / MEDIUM (Safari/Metal) | Established literature + verified implementations; platform specifics move fast — re-verify limits at Phase 1 |

**Overall confidence:** HIGH for the proven foundation (Phases 1–3, 6–7); MEDIUM for the novel work (Phases 4–5), mitigated by dedicated phase research and physical exit gates.

### Gaps to Address

- **Two-way rigid coupling has no browser reference implementation:** the project's real novelty. Handle via Phase 5 research spike + incremental build order (one sphere: body→fluid, then fluid→body, then throws) + settle/energy exit gates.
- **Thermal MPM at real-time scales:** convection-cell emergence at 64–96³ grids with exaggerated coefficients is tuning-heavy and uncharted in-browser. Handle via Phase 4 research + temperature debug view built alongside the field + cold-ingot test.
- **Actual particle budget on the target Mac:** all scaling numbers are from other hardware. Resolved empirically as Phase 2's exit deliverable; roadmap should treat later phase scopes as budget-conditional.
- **TSL compute friction risk:** exotic atomics patterns may fight TSL's abstraction. Escape hatches known (`wgslFn`, standalone passes on `renderer.backend`); validate in the Phase 2 spike before committing the pass structure.
- **Safari/Metal specifics (limits, uniformity analysis, watchdog):** MEDIUM-confidence, fast-moving. Handle via Phase 1 negotiation + per-phase Safari smoke tests, developing primarily in Chrome.

## Sources

### Primary (HIGH confidence)
- [matsuoka-601/Splash](https://github.com/matsuoka-601/Splash) — SOTA template: 1-substep MLS-MPM, narrow-range-filter rendering, TS+WGSL+Vite
- [matsuoka-601/WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean) — foundational implementation: fixed-point atomicAdd P2G, MLS-MPM vs SPH A/B (30k→100k+), screen-space pipeline
- [holtsetio/flow](https://github.com/holtsetio/flow) + [three.js `webgpu_compute_particles_fluid`](https://threejs.org/examples/webgpu_compute_particles_fluid.html) — MLS-MPM in Three.js TSL compute, proof of the recommended pairing
- npm registry (2026-07-19) — all pinned versions verified
- Truong & Yuksel 2018 (narrow-range filter); Simon Green GDC 2010 (screen-space fluid pipeline)
- [gpuweb#4894](https://github.com/gpuweb/gpuweb/issues/4894) (no WGSL float atomics), [gpuweb#3595](https://github.com/gpuweb/gpuweb/issues/3595) + [toji.dev](https://toji.dev/webgpu-best-practices/) (readback stalls, staging-ring pattern)
- Macklin & Müller PBF + phys-sim-book (tensile instability); PavelDoGreat / Ten Minute Physics #18 / jeantimex/fluid (feature-set comparables, verified live)

### Secondary (MEDIUM confidence)
- Hu et al. SIGGRAPH 2018 (CPIC MLS-MPM rigid coupling) + SDF-coupling real-time SPH work — coupling approach; real-time WebGPU applicability unproven → Phase 5 research
- Ihmsen et al. 2012 — secondary-particle bubble architecture
- Safari 26 WebGPU ship timeline, Metal watchdog/limits behavior — re-verify at Phase 1
- Codrops WebGPU fluid articles (2025) — ecosystem survey

### Tertiary (LOW confidence)
- None load-bearing; training-data specifics in PITFALLS.md are placed as prevention advice, not asserted platform facts

---
*Research completed: 2026-07-19*
*Ready for roadmap: yes*
