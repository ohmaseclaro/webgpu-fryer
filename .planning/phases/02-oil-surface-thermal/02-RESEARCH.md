# Phase 2: Oil Surface & Thermal - Research

**Researched:** 2026-07-19
**Domain:** Screen-space fluid rendering (Truong & Yuksel narrow-range filter) in three.js r185 TSL/WebGPU + thermal MPM (particle-carried temperature, grid diffusion, Boussinesq convection, viscosity(T))
**Confidence:** HIGH (rendering — Splash source read line-by-line this session; all needed r185 APIs verified in three source) / MEDIUM (thermal — literature-grounded design, no browser reference exists; tuning is empirical by construction)

## User Constraints (from PROJECT.md / STATE.md — no CONTEXT.md exists)

### Locked Decisions
- **MLS-MPM confirmed** as the transfer scheme (Phase 1 spike done); Phase 2 must not alter the verified 5-kernel chain's stability invariants: CFL clamp, FIXED_POINT_MULTIPLIER=1e6, wall band [2,62], restDensity ∝ count (STATE.md)
- **Phase 1's measured budget gates this phase:** 262144 particles, worst sim step 9.37 ms vs 13.33 ms bound, 44% frame headroom (BUDGET.md) — Phase 2's additions must fit or be explicitly justified against it
- **Temperature is a spatial field carried by the fluid** — convection emerges, never scripted (REQUIREMENTS HEAT-02; ARCHITECTURE.md Anti-Pattern 3: no bulk scalar + faked shimmer)
- **Screen-space fluid rendering with narrow-range filter** — not marching cubes (STACK.md, ARCHITECTURE.md Pattern 4); Splash is the named reference implementation
- **Stack pinned:** three@0.185.1 (three/webgpu + TSL), Vite 8.1.5, lil-gui, stats-gl; **TypeScript stays 5.9.3** (TS7 hangs on deep TSL chains — Phase 1 locked decision)
- **Verification = live UAT:** burst screenshots ~1s apart proving animation, temperature dial exercised, toggles exercised, console clean (PROJECT.md); Safari smoke test in the DoD (STATE.md)
- **No Rapier / rigid bodies this phase** (Phase 3 scope)

### Claude's Discretion
- Exact golden-oil absorption/IOR values, environment lighting choice, heatmap visual design, GUI layout, thermal tuning constants (buoyancy, heater/cooling rates, viscosity curve) — all runtime-tunable knobs anyway

### Deferred (OUT OF SCOPE for Phase 2)
- Rigid bodies, throwing, coupling (Phase 3); bubbles incl. convection micro-bubbles as particles (Phase 4); cold-object cool zones HEAT-04 (Phase 3, needs objects); device-loss pipeline rebuild (Phase 4)

## Summary

Phase 2 adds two independent slices on top of the verified Phase 1 simulator: (1) a screen-space fluid surface renderer, and (2) a temperature field threaded through the existing MLS-MPM kernels. The rendering slice is a port job with a complete reference: matsuoka-601/Splash's entire pipeline was fetched and read this session — depth sprites → narrow-range filter (2 iterations of separable 1D + 1 iteration 2D) → half-res additive thickness + Gaussian blur → single composite pass doing normal-from-depth reconstruction, refraction, Beer–Lambert absorption, and Fresnel. Every three.js r185 API needed to reproduce it in TSL was verified in the r185 source this session: `NodeMaterial.depthNode` (custom frag_depth for sphere impostors), `QuadMesh`, `Discard`, `textureLoad`, `screenUV`/`screenCoordinate`, render targets with float formats. No raw WebGPU and no new npm packages are needed; `wgslFn` remains the escape hatch if TSL fights the dynamic-width filter loop.

The thermal slice has no browser precedent, but the design is fully determined by the project's own research plus the canonical thermal-MPM literature (Stomakhin et al. SIGGRAPH 2014: temperature carried on particles, heat equation on the grid, transferred back through the existing P2G/G2P machinery). Concretely: one extra float on the particle struct (normalized T ∈ [0,1] ≡ 20–200 °C — deliberately normalized so the existing 1e6 fixed-point encode works unchanged), one extra atomic channel on the grid cell struct, a T-scatter added to p2g1, buoyancy applied in updateGrid, one new small grid kernel (diffusion + heater floor BC + free-surface cooling), and a FLIP-style temperature gather added to g2p. Viscosity(T) is literally the one line Phase 1 left hooked: p2g2's `dynamicViscosityUniform` becomes a per-particle function of the particle's temperature. Sustained convection cells require the Rayleigh–Bénard setup — hot floor AND cooling at the free surface — without the surface-loss term the basin heats uniformly and convection dies; this is the single most important design point for HEAT-02.

Budget: estimated sim additions ≈ +1.5–2 ms (worst ~11.5 ms vs the 13.33 ms bound — fits) and SSF rendering ≈ +2–4 ms if offscreen targets run at pixelRatio-1 resolution (Splash's own choice). Total worst frame ≈ 15 ms — inside 16.67 ms but tight enough that the phase must measure per-pass timings (machinery already exists) and hold a tuning ladder that does NOT start with cutting particle count.

**Primary recommendation:** Build the renderer as a Splash port into TSL (7 passes, all plain three RenderTargets + QuadMesh), build thermal as field-extensions to the existing kernels (never a new subsystem), keep every new constant a lil-gui uniform, and gate the phase on: golden surface + live toggles + dial-driven sluggish/shimmer + visible convection plumes in the heatmap slice.

## Architectural Responsibility Map

All tiers client-side (static page). New capabilities in bold.

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| MLS-MPM sim + **T scatter/diffuse/gather** | GPU compute (TSL) | — | Fields on existing buffers, terms in existing kernels + 1 new grid kernel |
| **Buoyancy + heater/cooling BCs** | GPU compute (updateGrid / thermal kernel) | CPU (dial uniform) | Grid is where forces and BCs live; dial writes one uniform |
| **Viscosity(T)** | GPU compute (p2g2) | — | Per-particle stress term — native to MLS-MPM constitutive model |
| **SSF pipeline (depth/filter/thickness/composite)** | GPU render passes (TSL NodeMaterials + QuadMesh) | CPU (pass ordering in main loop) | Pure consumer of particle buffer; cost scales with screen area |
| **Surface/particle toggle (REND-02)** | CPU (mode flag skips SSF passes) | — | Particle mode must skip pass cost entirely, not just hide the quad |
| **Heatmap debug views (HEAT-05)** | GPU render (buffer-consumer nodes) | — | Same zero-readback pattern as particleView/velocityView |
| **Temperature dial (HEAT-01)** | CPU (lil-gui → uniform) | GPU reads uniform per step | Uniform-driven = responds immediately, no restart |
| Diag readback (+ **meanT**) | GPU reduce + CPU async readback | — | Extends Phase 1's diag pattern for objective thermal evidence |

## Standard Stack

### Core — NO new packages

Phase 2 installs **nothing**. Everything runs on the Phase 1 stack: three@0.185.1 (`three/webgpu`, `three/tsl`, `three/addons`), vite@8.1.5, typescript@5.9.3 (pinned — do NOT bump to 7.x), lil-gui@0.21.0, stats-gl@4.2.3, @types/three@0.185.1, @webgpu/types@0.1.71. [VERIFIED: package.json in repo]

New three.js APIs used (all verified in r185 source this session):

| API | Import | Purpose | Verified |
|-----|--------|---------|----------|
| `QuadMesh` | `three/webgpu` | Fullscreen filter/composite passes | [VERIFIED: Three.WebGPU.js line 12] |
| `NodeMaterial.depthNode` | material property | Sphere-impostor frag_depth in the depth pass | [VERIFIED: NodeMaterial.js `setupDepth` — `depth.assign(depthNode)`] |
| `Discard` | `three/tsl` | Cut sprite corners outside the circle | [VERIFIED: Three.TSL.js] |
| `textureLoad` | `three/tsl` | Unfiltered float-texture reads in filter passes | [VERIFIED: Three.TSL.js] |
| `screenUV` / `screenCoordinate` | `three/tsl` | Fullscreen pass UV / integer pixel coords | [VERIFIED: Three.TSL.js] |
| `THREE.RenderTarget` + `DepthTexture` | `three/webgpu` | Offscreen scene/depth/thickness targets | [VERIFIED: standard r185 postprocessing substrate] |
| `viewZToPerspectiveDepth` etc. | `three/tsl` | Depth-space conversions if needed | [VERIFIED: Three.TSL.js] |
| `RoomEnvironment` + `PMREMGenerator` | `three/addons` | Cheap environment for oil reflections (discretion) | [ASSUMED: standard addon, unchanged for many releases] |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Manual RenderTargets + QuadMesh (recommended) | `PostProcessing` + `pass()` node | pass() is built for scene post — the SSF chain needs custom float targets, additive sprite passes, and ping-pong; manual targets map 1:1 to Splash's pipeline and stay debuggable |
| TSL filter kernels | `wgslFn` port of Splash's WGSL verbatim | Pre-authorized escape hatch. Try TSL first (dynamic-bound `Loop` is supported); if the narrow-range filter's mutable-threshold loop fights TSL, wrap just that fragment in `wgslFn` — the WGSL source is already in hand |
| Explicit sceneRT for refraction background | `viewportSharedTexture()` | sceneRT gives deterministic pass ordering and a scene depth texture for wall occlusion; viewportSharedTexture ties you to three's internal pass ordering |
| RoomEnvironment PMREM | HDR cubemap asset (Splash ships PNGs) | RoomEnvironment is zero-asset and sufficient for a metal tub + oil; a real HDRI is a later polish option |

## Package Legitimacy Audit

**No new packages are installed in this phase.** All imports resolve inside the already-audited three@0.185.1 release (Phase 1 audit: top-of-ecosystem, no postinstall scripts). Nothing to run slopcheck against.

## Architecture Patterns

### System Architecture Diagram

```
per frame (main.ts stays sole compute/render caller):
  timeControl.update ─▶ per granted step:
     clearGrid ─▶ p2g1 (+ T·mass scatter, 5th atomicAdd)
               ─▶ p2g2 (stress uses μ(T_particle))          [HEAT-03]
               ─▶ updateGrid (decode v,mass AND T; wall BCs;
                              vy += dt·buoyancy·T_cell)      [HEAT-02]
               ─▶ thermalKernel (NEW, per cell:
                     T' = T + α∇²T                 diffusion
                     floor band: T' → heaterT      dial BC   [HEAT-01]
                     surface cells: T' → ambient   cooling)
               ─▶ g2p (gather v; T_p += Σw·(T'−T_p2g) FLIP;
                        5% PIC blend; clamp)
  render:
   mode == 'particles' [REND-02]:
     renderer.render(scene: basin+points+arrows+slice) → screen
   mode == 'surface' [REND-01]:
     1. sceneRT   ◀ render basin scene (color + DepthTexture)
     2. depthRT   ◀ 262k instanced billboard quads
                    (view-z color, sphere frag_depth, Discard corners)
     3-6. narrow-range filter: QuadMesh ping-pong depthRT⇄tmpRT
          (2× separable 1D X,Y + 1× small 2D)  — Splash schedule
     7. thicknessRT (half-res, r16f additive) ◀ same sprites
        + 1× separable Gaussian blur (15 taps)
     8. composite QuadMesh → screen:
        viewPos from smoothed depth → normals (ddx/ddy w/ edge select)
        → Fresnel(F0=0.036, IOR 1.47) · refract into sceneRT color
        · Beer–Lambert exp(−σ_gold·thickness) · specular(sun)
        · occlude vs sceneRT depth · background = sceneRT
```

### Recommended Project Structure (additions only)

```
src/
├── sim/
│   └── mlsMpmSimulator.ts   # MODIFIED: T field, thermal kernel, μ(T), thermal uniforms, diag meanT
├── render/
│   ├── fluidSurface.ts      # NEW: RT allocation/resize, sprite scenes, filter QuadMeshes, composite (one owner)
│   ├── tempSliceView.ts     # NEW: grid-temperature cross-section plane   [HEAT-05]
│   ├── particleView.ts      # MODIFIED: color mode velocity | temperature
│   └── (basin.ts, velocityView.ts unchanged)
├── ui/panel.ts              # MODIFIED: Oil temperature dial (physical, top-level); Debug: render mode,
│                            #   heatmap toggles, thermal tunables (buoyancy, μ curve, heater/cool rates)
└── main.ts                  # MODIFIED: render-mode branch, SSF pass ordering, resize hook for RTs
```

Thermal deliberately has no folder/module (ARCHITECTURE.md: "thermal is not a module — extra fields on existing buffers, extra terms in existing passes"). `fluidSurface.ts` is one file owning all SSF targets and passes — mirrors Splash's single `fluidRender.ts` (700 lines).

### Pattern 1: Splash's SSF pass schedule (port target, read in full this session)

Verified facts from `matsuoka-601/Splash` source [CITED: github.com/matsuoka-601/Splash render/fluidRender.ts, render/*.wgsl]:

- **Depth pass:** instanced camera-facing quads (`draw(6, numParticles)`), vertex places corners at `viewPos + corner·sphereSize`, fragment computes sphere normal from sprite UV, discards `r² > 1`, writes BOTH `frag_depth` (clip z of the sphere point, for z-testing) and a color channel holding **view-space z** (r32float target cleared to 1e6, depth32float attachment).
- **Narrow-range filter (Truong & Yuksel 2018):** operates on view-space depth. Dynamic filter radius `filterSize = min(maxFilterSize=50, ceil(projectedParticleConstant / depth))` where `projectedParticleConstant = (blurFilterSize=12 · diameter · 0.05 · (h/2)) / tan(fov/2)` — i.e., **world-space-scaled radius** (Pitfall 11's fix). Narrow-range core: per-sample, low outliers get weight 0, high outliers are clamped to `depth + μ`, thresholds adapt as the window widens. Splash hardcodes `μ = 1.8`, `depthThreshold = 6.0` **in its world units** (≈64-unit box) — these must be re-scaled for our [0,1] world (see Pitfall 1). Schedule: 2 iterations of separable X/Y 1D + one final small 2D pass (filterSize2D=2) to clean separable-blur streak artifacts.
- **Thickness pass:** same billboard geometry at **half resolution** into r16float with additive blending (`src one, dst one`), each sprite contributing `0.05·sqrt(1−r²)`; then ONE separable Gaussian (15-tap) blur.
- **Composite pass:** view pos reconstructed from smoothed depth; normals from `cross(ddx, ddy)` where ddx/ddy each pick the smaller-|Δz| of forward/backward differences (edge-robust one-liner worth porting exactly); refraction = sample background texture at UV offset along the refracted ray scaled by thickness (`refractionStrength = 3`); absorption `exp(−density·10·thickness·(1−diffuseColor))` (Beer–Lambert); Fresnel Schlick with `F0 = 0.02` (water) — use 0.036 for oil IOR 1.47; specular `pow(max(0,dot(H,n)),300)`.
- **Perf proof:** this exact pipeline runs 1 sim substep/frame with 100k+ particles at 60 fps on ordinary GPUs; the `million` branch reaches ~1.6M particles [CITED: Splash README]. 262k on an M3 Max is comfortably inside the envelope.

### Pattern 2: SSF in three/webgpu TSL — the mapping

| Splash (raw WebGPU) | three r185 TSL equivalent |
|---|---|
| `device.createTexture(r32float)` | `new THREE.RenderTarget(w, h, { format: THREE.RedFormat, type: THREE.FloatType, depthBuffer: true })` (depth pass) / `depthBuffer: false` (filter ping-pong) |
| depth sprite pipeline | `THREE.InstancedBufferGeometry` (plane, `instanceCount = sim.numParticles`) + `NodeMaterial`: `positionNode` = billboard from `sim.particleBuffer.element(instanceIndex)`, `colorNode` = view-z, `depthNode` = sphere clip depth, `Discard(r2.greaterThan(1))` |
| fullscreen filter pipelines | one `QuadMesh` per filter material; `textureLoad(rtTexture, ivec2(screenCoordinate.xy))` reads; `renderer.setRenderTarget(dst); quad.render(renderer)` |
| additive thickness | same sprite geometry, `MeshBasicNodeMaterial` with `blending: THREE.AdditiveBlending`, `depthTest: false`, half-res RT `type: THREE.HalfFloatType` |
| bg/cubemap sampling | `texture(sceneRT.texture, uv)` + `sceneRT.depthTexture` for wall occlusion |
| final present | `renderer.setRenderTarget(null); compositeQuad.render(renderer)` |

Key TSL notes (all APIs verified in r185 source):
- **Dynamic-bound loop:** TSL `Loop({ start: int(1), end: filterSizeNode, type: 'int', condition: '<=' })` accepts node ends. If the narrow-range filter's mutable thresholds (`depthThresholdLow/High` reassigned inside the loop) fight TSL's `.toVar()` semantics, port that one fragment via `wgslFn` — the WGSL is already written (155 lines).
- **Blending on float targets:** additive blending on `float32` targets requires the `float32-blendable` feature — sidestep entirely by using `HalfFloatType` (r16float) for thickness, exactly as Splash does. Depth targets are written, never blended, and read via `textureLoad` (no filtering needed → no `float32-filterable` dependency).
- **frustumCulled = false** on every buffer-driven sprite mesh (Phase 1 Pitfall 5 carries over).
- **Resize:** all 5–6 RTs must resize in the existing `window.resize` handler (Pitfall 7 below).

### Pattern 3: Temperature field through the existing kernels (thermal MPM)

Literature basis: temperature lives on particles (Lagrangian advection is free and diffusion-free), the grid solves the heat step, and the P2G/G2P machinery moves it — Stomakhin et al., "Augmented MPM for phase-change and varied materials," SIGGRAPH 2014 [CITED: dl.acm.org/doi/10.1145/2601097.2601176]; matches PITFALLS.md #14's prescription exactly.

**Units decision (load-bearing):** normalized T ∈ [0,1] ≡ 20–200 °C. Rationale: T·weight contributions are then the same magnitude as mass contributions, so the existing `FIXED_POINT_MULTIPLIER = 1e6` encode works unchanged with the same overflow headroom Phase 1 measured. Celsius on the grid would put 200×1e6×11 contributions ≈ 2.2e9 > i32 max — guaranteed repeat of the plan 01-04 overflow bug. Map to °C only at the GUI boundary.

Concrete kernel changes:
1. **Particle struct:** add `temperature: { type: 'float' }` (struct grows 80→96 B with alignment; 262144 × 96 ≈ 25 MB, trivial). `initKernel` sets T = 0 (ambient) — reset = cold oil.
2. **Cell struct:** add `temp: { type: 'int', atomic: true }` (5th channel). `clearGrid` zeroes it.
3. **p2g1:** inside the existing 3×3×3 loop add `atomicAdd(cell.get('temp'), encodeFixedPoint(weight.mul(T_p)))` — mass-weighted T scatter (particle mass = 1).
4. **updateGrid:** decode `T_cell = tempSum / mass`; write it to a NEW per-cell float buffer `gridTempP2G` (empty cells write 0, same stale-data hygiene as cellBufferFloat). Apply Boussinesq buoyancy to the y velocity **before** it is stored: `vy += dt · buoyancyUniform · T_cell` (T_ref = ambient = 0; the uniform-T component is absorbed by the pressure/EOS at equilibrium — standard Boussinesq treatment).
5. **thermalKernel (NEW, after updateGrid, before g2p):** per fluid cell (mass > 0), read `gridTempP2G`, compute
   - explicit diffusion: `T' = T + α·dt·Σ₆(T_nbr − T)` with α small (stability bound α·dt ≤ 1/6 in grid units → α ≤ 10; default ~1–3; P2G/G2P already smooths, so this mostly denoises),
   - heater BC: cells with `y == WALL_CELLS` (floor-adjacent fluid) relax `T' += k_heat·dt·(heaterT − T')`,
   - surface cooling: fluid cells whose +y neighbor has mass ≈ 0 relax `T' += k_cool·dt·(0 − T')`,
   and write to a second float buffer `gridTempNew`. **Both** heater and cooling are required for sustained convection cells (Rayleigh–Bénard: gradient must persist; a uniformly hot basin has no gradient and convection dies — this is the HEAT-02 make-or-break detail).
6. **g2p:** inside the existing 3×3×3 gather loop also accumulate `Σw·gridTempNew` and `Σw·gridTempP2G`; then FLIP-style update `T_p += (ΣwT_new − ΣwT_p2g)` blended 5% PIC: `T_p = mix(T_p + ΔT, ΣwT_new, 0.05)`, clamp to [0, 1.05]. Pure PIC transfer would smear the field until convection dies (PITFALLS #14); pure FLIP accumulates noise — the 0.05 blend is the standard compromise, exposed as a debug tunable.
7. **p2g2 — viscosity(T) (HEAT-03, the Phase-1-prepared hook):** replace the constant with a per-particle value:
   `μ(T_p) = μ_hot · pow(viscosityColdRatio, 1 − T_p)` — exponential interpolation from `μ_cold = μ_hot·ratio` at T=0 to `μ_hot` at T=1. Defaults to try: `μ_hot = 0.05`, `ratio = 20` (cold ⇒ 1.0). Real cooking oil drops ~30× in kinematic viscosity from 20 °C to 180 °C [ASSUMED: standard food-science figure], so a 10–30× ratio is physically shaped. The cold end is a stability risk (explicit stress term) — see Pitfall 3.
8. **Diag kernel:** add `meanT` (fixed-point atomicAdd of T_p, scale 4096 like heightSum) so live UAT has objective evidence that the dial moves the field. `[diag]` line grows one number.

Step order per granted step: `clearGrid → p2g1 → p2g2 → updateGrid → thermalKernel → g2p`. One new dispatch of 262144 cells ≈ clearGrid-class cost (~0.2–0.4 ms).

### Pattern 4: Temperature dial (HEAT-01) and control surface

- lil-gui top-level (physical tier): **"Oil temperature (°C)"** slider 20–200 → `heaterTempUniform = (v − 20)/180`. Uniform is read by thermalKernel every step ⇒ response is immediate, no restart — exactly the Phase 1 uniform-driven pattern.
- Debug folder additions: render mode (surface/particles), heatmap toggles (particle-T colors, slice plane), buoyancy, μ_hot, viscosityColdRatio, k_heat, k_cool, α, FLIP/PIC temp blend. Every non-physical constant gets a knob (PITFALLS #15 parameter manifest discipline).

### Pattern 5: Heatmap debug views (HEAT-05) — reuse Phase 1 patterns, no new machinery

Two views, both pure buffer consumers (zero readback), both toggleable live:
1. **Particle color mode** (primary, ~10 lines): `particleView` gets a mode switch — `colorNode = mix(coldColor, hotColor, T_p)` (deep blue → gold → red-orange ramp) instead of the |v| ramp. Rising hot plumes and circulation are directly visible in 3D. Implement as a uniform-driven `select` so the toggle needs no material rebuild.
2. **Grid slice plane** ("see the field directly"): a `PlaneGeometry` cross-section through the basin center (z-normal), `MeshBasicNodeMaterial` whose `colorNode` maps world position → cell index → `gridTempNew` sample → same color ramp; mass ≈ 0 cells render dark. This is the view that makes convection **cells** (plumes + return circulation) legible for the success criterion and the exit-gate screenshots. Same index arithmetic as `velocityView.ts` (copy the decimation-free variant), ~60 lines.

Recommendation: build both; the slice is the HEAT-05 requirement-closer, the particle mode is nearly free and doubles as the "shimmering hot vs sluggish cold" UAT view.

### Pattern 6: Render-mode toggle (REND-02) that actually saves the cost

`mode: 'surface' | 'particles'` in main.ts. Particle mode: skip ALL SSF passes and render the existing scene straight to screen (points + arrows + slice as toggled). Surface mode: hide points, run passes 1–8. The toggle is a frame-loop branch, not a `visible` flag — in particle mode the SSF pipeline must cost 0 ms (it's the debug/perf-comparison view and the fallback if SSF regresses).

### Anti-Patterns to Avoid

- **Faked shimmer** (noise-perturbed normals driven by a bulk temperature scalar): violates the core value; shimmer must emerge from real convection motion + low hot viscosity moving the real depth field. If hot oil doesn't shimmer, tune buoyancy/μ — don't paint it.
- **Grid-carried temperature (semi-Lagrangian advection):** numerical diffusion kills convection (PITFALLS #14). Temperature advects with particles, full stop.
- **Celsius-scale values through the fixed-point atomics:** guaranteed i32 overflow (see Pattern 3 units decision).
- **`visible = false` as the render-mode toggle:** hides the quad but still pays every pass.
- **Rebuilding NodeMaterials on toggle/slider changes:** everything uniform-driven; material graphs built once.
- **Bumping TypeScript to 7.x** because new TSL files appear: Phase 1 measured a >6-minute hang; stay on 5.9.3.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Depth-smoothing filter | Custom bilateral/curvature-flow experiments | Port Splash's `narrowRangeFilter.wgsl` logic (fetched, 155 lines) | Weeks of artifact-tuning already done; Pitfall 11's known failure modes solved |
| Sphere impostor math | From-scratch billboard + depth derivation | Splash's `depthMap.wgsl` vertex/fragment (fetched, 80 lines) | Correct frag_depth + view-z output, proven at 1.6M particles |
| Normal reconstruction | Naive cross(dFdx, dFdy) | Splash's fwd/bwd-difference `select` trick (`fluid.wgsl` L88–96) | The one-line edge-robustness fix that stops silhouette normal streaks |
| Fullscreen pass plumbing | Hand-rolled fullscreen triangle + raw pipelines | `THREE.QuadMesh` + NodeMaterial | Exactly what three's own post-processing uses; handles viewport/format |
| Environment lighting | Hand-built cubemap | `RoomEnvironment` + `PMREMGenerator` (three/addons) | Zero-asset, one-time cost at init |
| Thermal solver design | Novel coupled heat solver | Stomakhin 2014 particle-T/grid-diffuse/FLIP-back scheme | Canonical, matches existing pass structure exactly |
| Struct layout math | Manual byte offsets for the grown structs | TSL `struct(...)` (already in use) | Alignment handled; Phase 1 verified |

**Key insight:** every hard sub-problem in this phase has either a fetched working source (rendering) or a canonical paper recipe that maps 1:1 onto kernels that already exist (thermal). Custom work is confined to: TSL translation, the thermal kernel body, tuning constants, and the two heatmap views.

## Common Pitfalls

### Pitfall 1: Porting Splash's filter constants without rescaling to the [0,1] world
**What goes wrong:** Splash hardcodes `μ = 1.8` and `depthThreshold = 6.0` in a ~64-unit world; our view-space depths are ~1–3 units. Copied verbatim, the thresholds exceed the whole depth range — the filter degenerates to an unbounded Gaussian and silhouettes melt together (the exact artifact the narrow-range filter exists to prevent).
**How to avoid:** Parameterize by particle radius: `depthThreshold ≈ 5–10 × particleRadius`, `μ ≈ 1–3 × particleRadius` (Truong & Yuksel define both relative to particle size). With ~262k particles at rest the inter-particle spacing is ≈ 0.007 world units → sprite radius ≈ 0.006–0.010; expose radius/threshold/μ as debug knobs and tune with the camera orbiting during a slosh.
**Warning signs:** separate splash blobs merging in mid-air; surface looking like mercury; grazing-angle silhouettes swimming.

### Pitfall 2: Temperature scatter overflowing i32 (Phase 1's bug, thermal edition)
**What goes wrong:** any temperature representation with magnitude ≫ 1 through `encodeFixedPoint` at 1e6 re-creates the plan 01-04 overflow (CFL-pinned rest state).
**How to avoid:** normalized T ∈ [0,1] on GPU (Pattern 3); T contributions then have identical magnitude to mass contributions, which Phase 1 measured 10× headroom for. Assert in review: no Celsius values cross into any kernel.
**Warning signs:** rest maxV pinned at the CFL cap after heating; comHeight off-trend; run-to-run divergence.

### Pitfall 3: Cold-viscosity explosion (explicit viscous stress)
**What goes wrong:** μ(T) at the cold end multiplies the explicit `(C + Cᵀ)·μ` stress term; too-large μ makes the explicit integration unstable — cold oil jitters or explodes, the opposite of "sluggish."
**How to avoid:** clamp μ to a GUI-capped max (start 1.0); verify the coldest setting passes a rest soak (diag maxV at noise floor) before shipping the curve; if 1.0 is unstable, lower the ratio — sluggishness also comes from buoyancy being weak at low T, so the visual goal survives a smaller ratio. Slow-mo (dt scaling) makes any μ MORE stable, so test at full speed.
**Warning signs:** cold oil at rest with maxV above the Phase 1 noise floor (12.94 at 262k); shimmer that increases when the dial goes DOWN.

### Pitfall 4: Buoyancy tuned into the CFL clamp (PITFALLS.md #14)
**What goes wrong:** to force visible convection, buoyancy gets cranked until plume velocities ride the CFL cap (24 grid-units/s) — the clamp then silently reshapes the flow and the "convection" is clamp artifact, not physics.
**How to avoid:** tune buoyancy watching the diag maxV: convection plumes should cruise well below the cap (≤ ~half, ~12). Starting point: buoyancy ≈ 10–50 grid-units/s² (vs |gravity| = 96) — i.e., a hot cell at T=1 feels ≤ half a gravity of lift. Tune with the slice view live.
**Warning signs:** maxV pinned at 24 while heating; plumes all rising at identical speed (clamp signature).

### Pitfall 5: Convection dies after warm-up (missing surface cooling)
**What goes wrong:** heater-only thermal BC → basin asymptotes to uniform heaterT → no gradient → buoyancy uniform → pressure absorbs it → motion stops. Demo looks great for 2 minutes, then HEAT-02's emergent convection quietly disappears.
**How to avoid:** the free-surface cooling term (Pattern 3 step 5) is not optional — it maintains the vertical gradient that drives steady-state Rayleigh–Bénard cells. Verify convection is STILL visible in the slice view after 5+ minutes at a fixed dial setting.
**Warning signs:** slice view uniform gold after warm-up; shimmer fades over minutes at constant dial.

### Pitfall 6: SSF passes at full retina resolution
**What goes wrong:** `setPixelRatio(devicePixelRatio)` means ~6 MP offscreen targets on the target Mac; 6+ float fullscreen passes with up-to-50-tap filters at 6 MP can eat several ms and blow the frame budget during splashes (highest sim cost + most fluid on screen at the same moment).
**How to avoid:** allocate SSF targets at canvas CSS size × `ssfScale` (default 1.0 ≡ pixelRatio 1 — Splash's own choice; the smoothed surface hides the resolution). Expose ssfScale as a debug knob. The composite pass upscales fine (surface is smooth by construction).
**Warning signs:** RENDER timestamp > ~4 ms; fps dips only in surface mode during sloshes.

### Pitfall 7: Render-target resize drift
**What goes wrong:** window resize reallocates the canvas but not the 5–6 SSF targets → stretched/garbage surface or WebGPU size-mismatch validation errors (Integration Gotchas from project PITFALLS.md).
**How to avoid:** `fluidSurface.ts` owns ALL its targets and exposes one `resize(w, h)` called from the existing resize handler. Never allocate targets anywhere else.

### Pitfall 8: Toggle-off that still pays (REND-02) / stale-cell heatmap ghosts
**What goes wrong:** (a) surface hidden but passes still encoded — particle mode inherits the SSF cost; (b) the slice view reads `gridTempNew` cells the fluid has left → phantom warm ghosts (the exact stale-cell bug Phase 1 hit with velocity arrows).
**How to avoid:** (a) frame-loop branch (Pattern 6); (b) thermalKernel writes 0 (or ambient) into `gridTempNew` for empty cells, mirroring the Phase 1 `cellBufferFloat` fix.

### Pitfall 9: FLIP temperature noise
**What goes wrong:** pure FLIP delta-transfer of T accumulates per-particle noise — speckled temperature field, flickering particle-T colors, eventually noisy buoyancy.
**How to avoid:** the 5% PIC blend (Pattern 3 step 6) + small grid diffusion α denoise it; both are knobs. If speckle persists, raise the PIC blend toward 0.1 before raising α (diffusion costs gradient sharpness, blend costs less).
**Warning signs:** salt-and-pepper particle-T colors; buoyancy jitter at rest with the heater off.

## Code Examples

All Splash snippets are from source fetched this session; TSL sketches compose APIs verified in r185 source.

### Depth-pass sprite material (TSL sketch, from Splash depthMap.wgsl)
```typescript
// Billboard: corner offsets in view space, sphere depth in fragment.
// positionGeometry.xy = plane corner in [-0.5, 0.5]
const particle = sim.particleBuffer.element(instanceIndex);
const viewPos = cameraViewMatrix.mul(vec4(particle.get('position'), 1)).xyz;
const corner = positionGeometry.xy.mul(spriteDiameterUniform);
// clip position: project(viewPos + corner) — via material.vertexNode or positionView override
const uv2 = positionGeometry.xy.mul(2);              // [-1,1] sprite space
const r2 = uv2.dot(uv2);
Discard(r2.greaterThan(1));
const nz = sqrt(float(1).sub(r2));
const sphereViewZ = viewPos.z.add(nz.mul(spriteRadiusUniform)); // near face toward camera
material.colorNode = vec4(sphereViewZ.negate(), 0, 0, 1);        // store positive view depth
material.depthNode = /* clip-space depth of (viewPos + normal*radius), Splash depthMap.wgsl L75-79 */;
// target: RenderTarget(w, h, { format: RedFormat, type: FloatType, depthBuffer: true }), cleared to 1e6
```

### Narrow-range filter core (port target — Splash narrowRangeFilter.wgsl L26–47, verbatim logic)
```wgsl
let filterSize = min(i32(maxFilterSize), i32(ceil(projectedParticleConstant / depth)));
let sigma = f32(filterSize) / 2.0;  let sigmaSquareInv = 1.0 / (2.0 * sigma * sigma);
// narrow-range thresholds — RESCALE mu/depthThreshold to particle radius (Pitfall 1)
let higherDepthBound = depth + mu;
for (var r = 1; r <= filterSize; r++) {
  var w = exp(-f32(r*r) * sigmaSquareInv);
  var s = abs(textureLoad(depthTexture, coord ± r*blurDir, 0).r);
  if (s < depthThresholdLow) { w = 0.0; }                 // behind-gap: reject
  else if (s > depthThresholdHigh) { s = higherDepthBound; } // front outlier: clamp
  else { /* widen thresholds toward s (see source L60-62) */ }
  sum += s * w;  wsum += w;
}
// schedule per frame: 2 × (1D X then 1D Y) then 1 × 2D(filterSize2D=2)   [fluidRender.ts L629-651]
```

### Composite normals — the edge-robust difference select (Splash fluid.wgsl L88–96)
```wgsl
var ddx = viewPos(uv + du) - surfacePosView;
var ddy = viewPos(uv + dv) - surfacePosView;
let ddx2 = surfacePosView - viewPos(uv - du);
let ddy2 = surfacePosView - viewPos(uv - dv);
ddx = select(ddx, ddx2, abs(ddx.z) > abs(ddx2.z));  // pick smaller |Δz| side
ddy = select(ddy, ddy2, abs(ddy.z) > abs(ddy2.z));
let normal = -normalize(cross(ddx, ddy));
```

### Golden-oil composite terms (adapted from Splash fluid.wgsl L104–125)
```typescript
// Oil IOR ≈ 1.47 → F0 = ((1.47-1)/(1.47+1))^2 ≈ 0.036   [ASSUMED: standard optics]
const F0 = 0.036;
const eta = 1 / 1.47;
// Beer–Lambert, golden transmit: absorb blue >> green >> red (tunable, artistic)
const sigmaGold = vec3(0.12, 0.55, 1.6).mul(absorptionDensityUniform);
const transmittance = exp(sigmaGold.mul(thickness).negate());
const refrDir = refract(rayDirView, normal, eta);
const refrUV = screenUv.add(refrDir.xy.mul(thickness).mul(refractionStrength)); // Splash: offset trick
const refracted = texture(sceneColorRT.texture, refrUV).rgb.mul(transmittance);
const fresnel = clamp(F0 + (1 - F0) * pow(1 - dot(normal, -rayDirView), 5), 0, 1);
const color = mix(refracted, reflectionColor, fresnel).add(specular);
// occlusion: if sceneDepth(uv) closer than fluid depth → output scene color (basin walls in front)
```

### Thermal: p2g1 scatter + g2p FLIP gather (additions to existing loops)
```typescript
// p2g1, inside the 3×3×3 loop (5th atomic channel):
atomicAdd(cell.get('temp'), encodeFixedPoint(weight.mul(particleTemp)));

// updateGrid, after mass-normalize (buoyancy — Boussinesq, T_ref = ambient = 0):
const tCell = decodeFixedPoint(atomicLoad(cell.get('temp'))).div(mass);
vy.addAssign(this.buoyancyUniform.mul(tCell).mul(this.dtUniform));
gridTempP2G.element(instanceIndex).assign(tCell);

// g2p, inside the existing gather loop:
tNew.addAssign(gridTempNew.element(ptr).mul(weight));
tOld.addAssign(gridTempP2G.element(ptr).mul(weight));
// after the loop — FLIP delta with 5% PIC blend, clamped:
const tFlip = particleTemp.add(tNew.sub(tOld));
particle.get('temperature').assign(clamp(mix(tFlip, tNew, tempPicBlendUniform), 0.0, 1.05));

// p2g2 — the Phase-1-prepared hook becomes:
const mu = this.muHotUniform.mul(pow(this.viscosityColdRatioUniform, float(1).sub(particleTemp)));
stress.addAssign(strain.mul(mu));
```

### Thermal grid kernel (NEW — diffusion + heater + surface cooling)
```typescript
// per cell, mass > 0 only; neighbors via ±1 index offsets (interior guaranteed by wall band)
const t = gridTempP2G.element(idx);
const lap = tXp.add(tXm).add(tYp).add(tYm).add(tZp).add(tZm).sub(t.mul(6));
const tNew = t.add(lap.mul(alphaUniform).mul(dt)).toVar();
If(cellY.equal(int(WALL_CELLS)), () => {              // heater floor
  tNew.addAssign(heaterTempUniform.sub(tNew).mul(kHeatUniform).mul(dt));
});
If(massAbove.lessThanEqual(0), () => {                // free surface → ambient
  tNew.addAssign(tNew.negate().mul(kCoolUniform).mul(dt));
});
gridTempNew.element(idx).assign(clamp(tNew, 0, 1.05));
// empty cells: gridTempNew = 0  (Pitfall 8b)
```

## Performance Budget Analysis (Q7 — against the locked 262144 budget)

Phase 1 measured (BUDGET.md): worst sim step 9.37 ms; 20%-headroom bound 13.33 ms; 44% of the 16.67 ms frame free.

**Sim additions (estimates, must be measured via the existing CPT/sim-ms readout):**

| Addition | Basis | Estimate |
|---|---|---|
| p2g1 5th atomicAdd + T read | +25% atomics in the dominant pass | +0.7–1.0 ms |
| updateGrid T decode + buoyancy | few ops in a fixed-cost grid pass | +0.1 ms |
| thermalKernel (262k cells, 6 reads) | ≈ clearGrid-class pass | +0.2–0.4 ms |
| g2p 2× extra buffer reads ×27 + p2g2 μ(T) | wider gather | +0.5–1.0 ms |
| **Sim total** | | **≈ 10.9–11.9 ms worst — inside the 13.33 ms bound** |

**Render additions (surface mode only, at ssfScale = 1.0 ≈ pixelRatio-1 resolution):** depth sprites + 6 filter passes + half-res thickness + composite ≈ **2–4 ms** (Splash proof: same pipeline, 100k–1.6M particles, 60 fps on lesser GPUs [CITED: Splash README]). Worst frame ≈ 15 ms < 16.67 ms.

**Verdict: no particle-count reduction is anticipated or pre-authorized.** The phase must record per-pass numbers (sim-ms + RENDER timestamp already wired). If measurement busts the budget, the tuning ladder is: (1) ssfScale 1.0 → 0.75, (2) narrow-range iterations 2→1, (3) thickness res ÷2 → ÷4, (4) filter maxFilterSize 50 → 30, and only then (5) count — which would require explicit justification recorded against BUDGET.md.

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Bilateral Gaussian depth blur | Narrow-range filter (Truong & Yuksel 2018) | Splash (2025) vs WebGPU-Ocean (2024) | Cleaner silhouettes, no discontinuity bleed — the filter this phase ports |
| Marching-cubes fluid surfaces | Screen-space depth/thickness/composite | long-established (GDC 2010 lineage) | Cost scales with pixels, not particles |
| Grid-carried (semi-Lagrangian) temperature | Particle-carried T + grid heat step (Stomakhin 2014) | canonical since 2014 | Convection survives; the project's locked approach |
| Raw WebGPU for SSF (Splash) | Same pipeline in three TSL (QuadMesh + depthNode + textureLoad) | r18x maturity | Keeps scene/camera/lighting stack; this phase's translation work |

**Deprecated/outdated for this phase:** `viewportSharedTexture` for the refraction grab (works, but explicit sceneRT gives orderable passes + scene depth for occlusion); TS 7.x (hangs on TSL chains — Phase 1 measurement).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Sim additions fit in ~+2 ms (worst ≤ ~11.9 ms) | Perf analysis | Measured in-phase; tuning ladder + (last-resort, justified) count reduction |
| A2 | SSF at ssfScale 1.0 costs ≤ ~4 ms on M3 Max | Perf analysis | Ladder steps 1–4 recover it without touching the sim |
| A3 | TSL `Loop` handles the narrow-range filter's dynamic bound + mutable thresholds | Pattern 2 | Pre-authorized `wgslFn` fallback; WGSL source already in hand |
| A4 | μ up to ~1.0 is stable in the explicit stress term at dt=1/60 | Pattern 3 / Pitfall 3 | Lower viscosityColdRatio; sluggish-cold look survives smaller ratios |
| A5 | Buoyancy 10–50 + heater/cool defaults produce visible cells at 64³ within CFL | Pitfall 4/5 | Pure tuning risk — slice view + diag maxV make tuning observable; research says exaggerated coefficients are expected |
| A6 | Oil IOR 1.47 / F0 0.036 / golden σ (0.12, 0.55, 1.6) | Code examples | Artistic knobs; verified visually in UAT |
| A7 | `RoomEnvironment` + PMREM works under WebGPURenderer r185 | Stack | Fallback: simple gradient env via TSL node, or skip reflections (Fresnel-weighted refraction still reads as oil) |
| A8 | Particle struct growth (80→96 B) has no measurable bandwidth impact | Pattern 3 | ~25 MB total; would show in the in-phase measurement |

## Open Questions

1. **Thermal tuning constants (buoyancy, k_heat, k_cool, α, μ curve)** — cannot be resolved by research; no comparable exists. What's in place: every constant is a live GUI uniform, the slice view + diag maxV/meanT make tuning observable, and the exit gate is behavioral (cells visible, plumes below CFL, cold soak clean). Recommendation: plan a dedicated tuning task with explicit pass criteria, not a fixed constant list.
2. **Sprite radius vs filter-parameter coupling** — radius, depthThreshold, μ, and projectedParticleConstant interact; Splash's values need rescaling (Pitfall 1). Recommendation: expose all four in the Debug folder, tune once during the camera-orbit-during-slosh test, record final values in the parameter manifest.
3. **Reflection source** — RoomEnvironment PMREM vs procedural gradient. Recommendation: try RoomEnvironment first (zero assets); this is pure discretion and swappable in one place (composite reflectionColor).

## Environment Availability

No new external dependencies. Phase 1 verified: Node 22, npm, Chrome (CDP-drivable), Safari 26.5 (safaridriver), M3 Max, dev server. All still required, all present. No installs this phase.

## Security Domain

Same posture as Phase 1 (static local page — ASVS auth/session/input categories N/A; the domain is long-running-GPU-page robustness):

| Concern | STRIDE | Mitigation |
|---------|--------|-----------|
| 5–6 new render targets + resize | DoS (memory) | Single owner (`fluidSurface.ts`), allocate once, resize in the one handler; ssfScale bounds size |
| New grid kernel unbounded work | DoS (Metal watchdog) | 262k-cell bounded dispatch, 6-tap loop — same class as existing passes |
| Temperature NaN/∞ propagation | Integrity | clamp T to [0, 1.05] at g2p; diag NaN counter already covers the particle buffer; meanT added to diag |
| Fixed-point overflow via new channel | Integrity | Normalized T (Pattern 3) keeps encode within Phase 1's measured 10× headroom |

## Sources

### Primary (HIGH confidence — fetched and read this session)
- [matsuoka-601/Splash](https://github.com/matsuoka-601/Splash) `render/fluidRender.ts` (700 lines — full pass schedule, target formats, filter constants), `narrowRangeFilter.wgsl`, `depthMap.wgsl`, `thicknessMap.wgsl`, `fluid.wgsl` — the complete SSF reference this phase ports
- three.js r185 source: `src/Three.TSL.js` (Discard/textureLoad/screenUV/screenCoordinate/viewZToPerspectiveDepth exports), `src/Three.WebGPU.js` (QuadMesh/PostProcessing exports), `src/materials/nodes/NodeMaterial.js` (`depthNode` → `setupDepth` → frag_depth)
- Phase 1 codebase read in full: `src/sim/mlsMpmSimulator.ts` (all integration points: p2g1/p2g2/updateGrid/g2p/diag, uniforms, fixed-point constants), `main.ts`, `particleView.ts`, `velocityView.ts`, `basin.ts`
- `.planning/phases/01-fluid-foundation/BUDGET.md` — the measured budget, noise floors, overflow post-mortem

### Secondary (MEDIUM confidence)
- [Stomakhin et al., "Augmented MPM for phase-change and varied materials," SIGGRAPH 2014](https://dl.acm.org/doi/10.1145/2601097.2601176) — canonical particle-T / grid-heat-step MPM scheme (existence + approach verified via web search this session; paper details from training)
- [Truong & Yuksel, "A Narrow-Range Filter for Screen-Space Fluid Rendering," i3D 2018](https://ttnghia.github.io/posts/narrow-range-filter/) — filter semantics; working parameterization taken from Splash's implementation
- Splash README — 1 substep/frame, 100k+ particles, `million` branch ~1.6M (perf envelope proof)
- Project research docs (STACK.md, ARCHITECTURE.md, PITFALLS.md #11/#14/#15) — locked pipeline + thermal prescriptions

### Tertiary (LOW confidence — flagged as tunables)
- Cooking-oil viscosity-vs-temperature magnitude (~30× drop 20→180 °C), IOR 1.47, golden absorption coefficients — training data; all land as GUI knobs verified visually in UAT

## Metadata

**Confidence breakdown:**
- SSF pipeline + r185 API mapping: HIGH — reference source read line-by-line; every needed API located in r185 source
- Thermal design: MEDIUM-HIGH — structure is literature-canonical and maps 1:1 onto existing kernels; MEDIUM only on tuning constants (empirical by nature, made safe by observability + behavioral gates)
- Performance fit: MEDIUM — estimates from measured Phase 1 baselines + Splash's proof; must be measured in-phase (machinery exists)
- Golden-oil look values: LOW-as-constants, HIGH-as-knobs

**Research date:** 2026-07-19
**Valid until:** ~2026-08-19 (three pinned; Splash is a static reference)

---

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| HEAT-01 | Temperature control, immediate response, no restart | Pattern 4: dial → heaterTempUniform read by thermalKernel every step; diag meanT gives objective UAT evidence |
| HEAT-02 | Spatial temperature field, emergent convection | Pattern 3: particle-carried T + grid diffusion + Boussinesq buoyancy in updateGrid + heater/surface-cooling BCs (Rayleigh–Bénard, Pitfall 5); FLIP transfer preserves gradients (Pitfall 9) |
| HEAT-03 | Viscosity/surface motion visibly change with T | Pattern 3 step 7: per-particle μ(T) in p2g2 (the Phase-1-prepared one-line hook), exponential cold→hot curve, stability guard (Pitfall 3); shimmer emerges from real convection + low hot μ (Anti-Patterns) |
| HEAT-05 | Toggleable temperature heatmap debug view | Pattern 5: particle color-mode (T ramp) + grid-temp slice plane reading gridTempNew (velocityView index pattern, stale-cell hygiene per Pitfall 8b) |
| REND-01 | Screen-space continuous oil surface with refraction/absorption | Patterns 1–2: Splash pipeline (depth → narrow-range filter → thickness → composite) ported to TSL; golden Beer–Lambert + Fresnel(IOR 1.47) + sceneRT refraction + wall-depth occlusion |
| REND-02 | Toggle surface vs raw particle view | Pattern 6: frame-loop mode branch — particle mode pays zero SSF cost; points/arrows/slice views all survive |
</phase_requirements>
