# Feature Research

**Domain:** Interactive real-time browser fluid simulation / physics toy (WebGPU particle fluid — deep fryer)
**Researched:** 2026-07-19
**Confidence:** MEDIUM-HIGH (feature sets verified against live comparables: Splash, WebGPU-Ocean, jeantimex/fluid, PavelDoGreat WebGL-Fluid-Simulation, Ten Minute Physics FLIP demo, Sandspiel)

## Feature Landscape

Comparables surveyed: matsuoka-601's **Splash** and **WebGPU-Ocean** (3D MLS-MPM/SPH WebGPU fluids — the closest analogues), **jeantimex/fluid** (WebGPU SPH/FLIP with quality presets and renderer hot-swap), **PavelDoGreat WebGL-Fluid-Simulation** (the canonical fluid toy — dat.gui panel, everything tweakable), **Ten Minute Physics #18 FLIP** (debug-view toggles: particles/grid, drift compensation, PIC/FLIP ratio), **Sandspiel** (physics-toy UX: pause, instant feedback, zero-config fun).

### Table Stakes (Users Expect These)

Features users assume exist. Missing these = product feels incomplete — even for a personal project, these are what make a sim usable at all.

| Feature | Why Expected | Complexity | Notes |
|---------|--------------|------------|-------|
| Pause / resume + reset | Every physics toy has it (Sandspiel pause, Ten Minute Physics restart, jeantimex "Reset Particles"). Reset must restore clean oil state without page reload | LOW | Pause = stop stepping compute passes; reset = re-run particle init. Add single-step-while-paused for free — invaluable for debugging |
| Orbit camera (drag-rotate, scroll-zoom) | Every 3D web demo; users instinctively drag to look around. Splash/WebGPU-Ocean both ship a camera | LOW | Constrained orbit (don't go under the floor / inside the basin). Must not conflict with aim-and-throw drag — needs an explicit mode or modifier-key split |
| Runtime parameter panel | Universal demo convention (dat.gui / lil-gui / Tweakpane). PavelDoGreat exposes everything; users expect to twiddle | LOW | lil-gui or Tweakpane. Curate it: temperature + object params user-facing; solver internals in a collapsed "debug" folder |
| FPS + particle count readout | WebGPU showcase norm (stats.js or custom). The first question anyone asks a fluid demo is "how many particles at what FPS" | LOW | Show FPS, particle count, and sim-step time (ms). Sim/render split timing pays for itself during tuning |
| Live parameter response (no restart) | Already an Active requirement; also the core physics-toy loop — turn the dial, see convection change | MEDIUM | Falls out of correct architecture (uniforms/buffers updated per-frame), not a separate feature. Design for it from day one |
| Immediate idle interest ("attract state") | A fluid toy must do something the moment it loads. Hot oil shimmering with convection micro-bubbles IS the attract state | MEDIUM | Free once temperature field + micro-bubbling exist; default temperature should start hot enough to shimmer |
| WebGPU detection + failure message | Every WebGPU demo does this; blank canvas with console errors feels broken | LOW | `navigator.gpu` check → clear "needs WebGPU" message. No fallback renderer (out of scope) |
| Fluid surface rendering mode | 3D fluid demos are judged on the surface. Screen-space fluid rendering is the established standard (Splash, WebGPU-Ocean) | HIGH | Screen-space rendering with depth smoothing (narrow-range filter per Splash). Particle-sprite mode is the stepping stone and stays as a debug view |
| Particle/surface render toggle | Splash, WebGPU-Ocean, and jeantimex all let you flip between raw particles and reconstructed surface | LOW | Trivial once both paths exist; doubles as the first debug view |

### Differentiators (Competitive Advantage)

Aligned with Core Value: emergent physical behavior. None of the surveyed demos do thermal fluid, moisture physics, or real two-way rigid coupling — this is where fritadeira is genuinely novel.

| Feature | Value Proposition | Complexity | Notes |
|---------|-------------------|------------|-------|
| Spatial temperature field + convection | No surveyed web fluid demo simulates heat. Visible convection currents, hot/cold zones, viscosity change = the project's identity | HIGH | Grid-advected scalar field coupled to buoyancy + viscosity. Prerequisite for almost every other differentiator |
| Physically true moisture-driven bubbling | Clean hot oil shimmers; moist food erupts. Physically correct (oil doesn't boil at frying temp) and visually dramatic — no comparable does this | HIGH | Requires temperature field + object moisture property. Bubble nucleation at hot object surfaces, vapor buoyancy |
| Aim-and-throw object insertion | Surveyed demos only offer mouse push/pull forces or static obstacles. Throwing real rigid bodies with velocity/angle control is a step beyond the genre | MEDIUM | Drag vector → entry velocity/angle; trajectory preview arc makes aiming legible. UI is MEDIUM; the physics it triggers is the HIGH part below |
| Two-way fluid–rigid coupling | Splash/Ocean have one-way obstacles at best. Splash-on-entry, float/sink by density, bobbing, displacement = emergent storytelling | HIGH | The hard problem (per PROJECT.md). Everything user-visible depends on it feeling right |
| Temperature dial with real consequences | Not a cosmetic slider: viscosity, shimmer, convection vigor, bubbling intensity all respond. A skeuomorphic fryer knob sells the fantasy | LOW-MEDIUM | UI is trivial; the value is that the sim genuinely responds (comes from the temperature field) |
| Preset object library | Curated objects (fry, nugget, ice cube, potato) with tuned mass/density/moisture/temperature show off the physics range: floaters vs sinkers, dry vs moist | MEDIUM | Each preset is a parameter bundle over one object system. Include at least one dense sinker and one frozen/moist eruptor |
| Custom parametric object builder | Turns demo into toy: users probe the physics with their own shape/size/density/moisture combos | MEDIUM | Same property schema as presets — build presets first, builder is then mostly UI |
| Debug field visualizations | Ten Minute Physics-style toggles (particles, grid) extended: temperature heatmap (slice or surface tint), velocity vectors, bubble nucleation sites | MEDIUM | For a physics-first project this is both a differentiator (see the convection!) and essential dev tooling. Build temperature view alongside the field itself, not after |
| Time-scale / slow motion | Watching a splash at 0.25x is the showcase moment for a sim whose whole point is emergent detail; also a debugging aid | LOW-MEDIUM | Scale dt / substep count. Needs stable solver at small dt (already required). Pairs with single-step |

### Anti-Features (Commonly Requested, Often Problematic)

| Feature | Why Requested | Why Problematic | Alternative |
|---------|---------------|-----------------|-------------|
| Save / share / gallery (Sandspiel-style) | Sandspiel's gallery is famous; "share your splash" is tempting | Backend, persistence, moderation — all for a single-user local sim. Out of scope per PROJECT.md | Nothing in v1. macOS screen recording covers sharing |
| Broad hardware/mobile support + quality ladder | Every public demo brags about running on integrated graphics/iPad (WebGPU-Ocean explicitly targets this) | Tuning for the worst GPU caps realism on the best one. Project explicitly budgets for one Apple Silicon Mac | WebGPU check + message. One internal particle-count/grid-resolution knob for perf headroom during dev, not a public quality menu |
| Arbitrary mesh import ("throw in any 3D model") | "Custom objects" naturally suggests file upload | Generalized mesh–fluid coupling (SDF generation, arbitrary collision) is a research project on top of a research project | Parametric primitives (box/sphere/capsule/cylinder + size) cover the intent — already the PROJECT.md decision |
| Cooking visuals (browning, crisping) | It's a fryer; the obvious ask | Splits the realism budget away from the fluid — the stated star. Surface-appearance simulation is its own domain | Defer to post-v1 (PROJECT.md). Object temperature already changes behavior; appearance can follow later |
| Expose every solver constant to the end user | PavelDoGreat exposes ~15 knobs and it works for an abstract toy | For a *physical* sim, letting users break incompressibility or gravity destroys the "this is real" claim; 30-slider panels are noise | Two-tier panel: user-facing physical controls (temperature, objects, time scale) + collapsed debug folder with solver internals |
| Multiple fluids / drainable basin / pourable oil | Sandbox instinct: "what if I add water to the oil?" | Multiphase fluid (oil+water) is a large solver complication; real answer (explosion) is also a rendering nightmare | Moisture-in-food already delivers the water-meets-oil drama through vapor bubbling, physically correctly |
| Physically-synthesized sizzle audio | Would be an amazing differentiator; bubble events are right there | Real-time audio synthesis from simulation events is a whole subsystem; scope creep against the fluid budget | v2+ candidate. Bubble-event hooks in the sim keep the door open |

## Feature Dependencies

```
Temperature field (grid scalar, advected)
    └──enables──> Convection currents (buoyancy term)
    └──enables──> Viscosity-by-temperature, shimmer
    └──enables──> Temperature debug heatmap
    └──required-by──> Moisture-driven bubbling ──also-requires──> Object system (moisture, temp props)

Rigid-body system + two-way coupling
    └──required-by──> Aim-and-throw insertion (throw is pointless without splash)
    └──required-by──> Float/sink, bobbing, displacement
    └──required-by──> Object cooling of local oil (needs temperature field too)

Preset object library ──requires──> Object property schema (mass, density, size, shape, moisture, temp)
Custom object builder ──requires──> Preset object library (same schema, UI on top)

Pause/reset infra ──enhances──> Single-step, time-scale/slow-mo
FPS/particle stats ──required-by──> Perf tuning of particle count & grid resolution
Particle render mode ──precedes──> Screen-space surface rendering (debug fallback forever)

Aim-and-throw drag ──conflicts──> Orbit-camera drag  (resolve: modifier key or explicit mode toggle)
```

### Dependency Notes

- **Moisture bubbling requires temperature field AND object system:** nucleation rate is a function of local oil temperature at the object surface and the object's moisture reserve. It's the last major feature, not an early one.
- **Aim-and-throw requires two-way coupling first:** a thrown object that doesn't splash reads as broken. Coupling (even rough) must precede the throwing UI.
- **Builder requires presets:** presets validate the property schema and tuning ranges; the builder is then UI over a proven system. Ship presets first within v1.
- **Throw-drag conflicts with camera-drag:** the single genuinely tricky UX decision. Comparables sidestep it (their mouse interaction is a force field, not a projectile). Decide early; a mode toggle is the simple safe answer.
- **Stats precede tuning:** particle-count/grid-resolution budget for the target Mac can't be set without sim-step timing on screen.

## MVP Definition

### Launch With (v1)

Everything in PROJECT.md Active requirements, plus the table-stakes shell around it:

- [ ] GPU particle fluid in basin + particle-sprite rendering — the foundation; nothing exists without it
- [ ] Orbit camera, pause/reset, FPS + particle-count stats, WebGPU detection — table stakes shell, all LOW cost
- [ ] Screen-space fluid surface rendering + particle/surface toggle — oil must read as liquid, not confetti
- [ ] Temperature field + convection + temperature dial — core value, prerequisite for bubbling
- [ ] Temperature debug heatmap view — build with the field; you cannot tune convection blind
- [ ] Two-way fluid–rigid coupling + float/sink by density — the hard problem; schedule it early, not last
- [ ] Aim-and-throw insertion with preset object library — the primary user verb
- [ ] Moisture-driven bubbling (micro-shimmer + vapor eruption) — the signature emergent behavior; last in dependency order
- [ ] Custom parametric object builder — Active requirement; UI over the preset schema, trails presets within v1
- [ ] Two-tier parameter panel (user controls + collapsed debug/solver folder) — comes almost free with lil-gui/Tweakpane

### Add After Validation (v1.x)

- [ ] Velocity-field debug view (vectors/streamlines) — add when tuning coupling or convection gets hard; cheap once temperature view exists
- [ ] Time-scale / slow motion + single-step — add when the first great splash makes you want to watch it slowly (it will)
- [ ] Trajectory preview arc for throws — add if aiming feels blind in practice
- [ ] Bubble-nucleation debug view — add when tuning moisture physics

### Future Consideration (v2+)

- [ ] Stirring / utensil interaction (grab immersed objects, drag a spoon) — new interaction mode + moving-boundary coupling; defer until throwing is solid
- [ ] Physically-driven sizzle audio from bubble events — great differentiator, whole subsystem; keep event hooks
- [ ] Cooking visuals (browning/crisping) — explicit PROJECT.md deferral
- [ ] Screenshot/recording button — macOS built-ins cover it; only if sharing becomes a habit

## Feature Prioritization Matrix

| Feature | User Value | Implementation Cost | Priority |
|---------|------------|---------------------|----------|
| Particle fluid + surface rendering | HIGH | HIGH | P1 |
| Temperature field + convection + dial | HIGH | HIGH | P1 |
| Two-way rigid coupling + throw + presets | HIGH | HIGH | P1 |
| Moisture-driven bubbling | HIGH | HIGH | P1 |
| Pause/reset, camera, stats, param panel, WebGPU check | MEDIUM | LOW | P1 |
| Temperature debug view | MEDIUM (dev-critical) | MEDIUM | P1 |
| Custom object builder | MEDIUM | MEDIUM | P1 (late) |
| Time-scale / slow-mo, single-step | MEDIUM | LOW | P2 |
| Velocity/bubble debug views | MEDIUM (dev) | LOW-MEDIUM | P2 |
| Trajectory preview arc | MEDIUM | LOW | P2 |
| Stirring tools | MEDIUM | HIGH | P3 |
| Sizzle audio | MEDIUM | HIGH | P3 |

## Competitor Feature Analysis

| Feature | Splash / WebGPU-Ocean | PavelDoGreat fluid toy | Ten Minute Physics FLIP | Our Approach |
|---------|-----------------------|------------------------|-------------------------|--------------|
| Fluid interaction | Mouse push forces on 3D fluid | Mouse splats (2D dye) | Drag an obstacle disc | Thrown rigid bodies with two-way coupling — a class above force-field interaction |
| Parameters | Algorithm toggle (MLS-MPM/SPH), particle scale, render mode | dat.gui: ~15 knobs, all exposed | Checkboxes + PIC/FLIP ratio | Two-tier: physical controls (temperature, objects) up front; solver internals in debug folder |
| Rendering | Screen-space fluid w/ narrow-range filter; particle mode toggle | Dye + bloom post-fx | Flat particles + grid view | Screen-space surface (their standard) + particle & field debug views |
| Thermal / material physics | None | None | None | Temperature field, convection, viscosity-by-temp, moisture bubbling — the differentiator |
| Perf transparency | FPS + headline particle counts (100k–1.6M) | Resolution settings | None | FPS, particle count, sim-step ms; tuned to one Mac, no quality ladder |
| Playful state | Water in a box, resizable box | Infinite doodling | Fixed dam-break | Idle simmering fryer as attract state; throwing food as the verb |

## Sources

- [matsuoka-601/Splash (GitHub)](https://github.com/matsuoka-601/Splash) — MLS-MPM WebGPU, screen-space rendering, particle/surface modes, up to 1.6M particles — HIGH confidence (repo verified)
- [matsuoka-601/WebGPU-Ocean (GitHub)](https://github.com/matsuoka-601/WebGPU-Ocean) — algorithm toggle, 100k–300k particle targets, "SPH mode seems to crash on Mac" (relevant platform warning) — HIGH confidence
- [Codrops: Particles, Progress, and Perseverance — WebGPU fluids](https://tympanus.net/codrops/2025/01/29/particles-progress-and-perseverance-a-journey-into-webgpu-fluids/) and [WebGPU Fluid Simulations: High Performance & Real-Time Rendering](https://tympanus.net/codrops/2025/02/26/webgpu-fluid-simulations-high-performance-real-time-rendering/) — author's rationale on rendering quality and engagement — MEDIUM-HIGH confidence
- [jeantimex/fluid (GitHub)](https://github.com/jeantimex/fluid) — quality presets (UltraHigh/Medium/UltraLow), solver-iteration control, reset, renderer hot-swap, settings panel with perf stats — MEDIUM-HIGH confidence
- [PavelDoGreat/WebGL-Fluid-Simulation (GitHub)](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation) + [live demo](https://paveldogreat.github.io/WebGL-Fluid-Simulation/) — canonical dat.gui parameter-panel toy — HIGH confidence
- [Ten Minute Physics #18: FLIP water simulation](https://matthias-research.github.io/pages/tenMinutePhysics/18-flip.html) — debug toggles (Particles/Grid), Compensate Drift, Separate Particles, PIC↔FLIP ratio — HIGH confidence (page controls verified)
- [Sandspiel](https://sandspiel.club/) + [Making Sandspiel](https://maxbittker.com/making-sandspiel/) — physics-toy UX: pause, brush sizes, instant feedback, gallery (explicitly not copied here) — MEDIUM confidence
- `.planning/PROJECT.md` — scope boundaries and Active requirements — HIGH confidence

---
*Feature research for: interactive WebGPU particle-fluid physics toy (deep fryer)*
*Researched: 2026-07-19*
