# Pitfalls Research

**Domain:** Real-time browser-based GPU particle fluid simulation (WebGPU FLIP/PBF, two-way rigid coupling, thermal field)
**Researched:** 2026-07-19
**Confidence:** HIGH for solver/coupling/rendering pitfalls (established literature + verified implementations); MEDIUM for Safari/Metal specifics (fast-moving platform)

## Critical Pitfalls

### Pitfall 1: No debug visualization before the "real" renderer

**What goes wrong:**
The team builds the pretty screen-space fluid surface first, then tries to debug solver problems (drift, clumping, divergence, dead cells) through a blurred, filtered surface that hides exactly the artifacts you need to see. Every solver bug becomes "the water looks weird" with no way to localize it.

**Why it happens:**
The rendered surface is the demo; debug views feel like throwaway work. In fluid sims the state is millions of invisible numbers on the GPU — without visualization you are tuning blind.

**How to avoid:**
Make debug visualization a deliverable of the very first phase: raw particle point rendering colored by velocity magnitude / density / temperature, grid-cell overlay showing divergence and cell type (fluid/air/solid), a "rest state" camera, and toggleable slices of the temperature field later. Keep the debug renderer alive for the whole project — never delete it when the pretty renderer lands.

**Warning signs:**
"I think the pressure solve is wrong but I can't tell." Tuning sessions where parameters are changed without knowing which subsystem misbehaves.

**Phase to address:**
Phase 1 (WebGPU foundation / first particles). Debug views for each new field (temperature, moisture, coupling forces) ship in the same phase as the field itself.

---

### Pitfall 2: Timestep tied to frame rate → particle explosion

**What goes wrong:**
Simulation dt = rAF delta. One dropped frame (tab switch, GC pause, window drag) produces a giant dt, particles violate CFL, velocities blow up, and the fluid "explodes" out of the basin. Also: tab backgrounding throttles rAF; on resume the first delta can be seconds.

**Why it happens:**
`requestAnimationFrame` delta is the obvious dt source. Vanilla FLIP/MPM needs small timesteps for stability; hard flicks (an explicit requirement here) create the fastest particles the sim will ever see, exactly when the user is watching.

**How to avoid:**
Fixed simulation dt with substepping, decoupled from render rate. Clamp accumulated time (drop time, never simulate a >2–3 substep backlog). Enforce CFL per substep: clamp max particle velocity to k·(cellSize/dt) — a hard clamp is physically impure but non-negotiable for interactive throws. Reset accumulator on visibilitychange.

**Warning signs:**
Sim stable at 60fps but explodes when devtools open or window resizes. Explosions correlate with throws or with frame hitches, not with steady state.

**Phase to address:**
Phase 2 (core solver loop) — the fixed-timestep loop and CFL clamp are part of the first solver milestone, not a later hardening task.

---

### Pitfall 3: P2G scatter without float atomics (WGSL has none)

**What goes wrong:**
FLIP's particle-to-grid transfer needs parallel scatter-add of floats. WGSL only has i32/u32 atomics ([gpuweb#4894](https://github.com/gpuweb/gpuweb/issues/4894)). Naive non-atomic accumulation produces racy, nondeterministic, subtly wrong grids — the sim "mostly works" but jitters, loses momentum, and behaves differently run to run.

**Why it happens:**
Every CUDA/Metal reference implementation uses float atomicAdd; developers port the pattern and don't notice WGSL lacks it. Races don't crash — they corrupt quietly.

**How to avoid:**
Use the established fixed-point trick (proven in [WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean)): encode velocity/mass contributions as i32 fixed-point (e.g., value × 2^16 or a tuned constant), `atomicAdd`, decode after. Pick the scale factor deliberately: too small loses precision, too large overflows i32 when many particles hit one cell (hot cells under a splash). Alternative: gather-based P2G (each cell loops its neighboring particles via the spatial hash) — no atomics, deterministic, often comparable speed.

**Warning signs:**
Sim results differ between runs with identical input. Momentum slowly drains or the fluid twitches at rest. Overflow shows as sudden single-cell velocity spikes under dense splashes.

**Phase to address:**
Phase 2 (core solver). Decide scatter-vs-gather and the fixed-point scale before writing the transfer kernels; add an overflow assertion path in a debug build of the shader.

---

### Pitfall 4: Pure FLIP noise vs pure PIC mush (and skipping APIC)

**What goes wrong:**
Pure FLIP transfer preserves energy but accumulates velocity noise — the surface boils with spurious jitter and eventually destabilizes. Overcorrecting to PIC kills the noise and also kills all the splashes, waves, and convection detail the project exists for.

**Why it happens:**
The FLIP/PIC blend ratio is presented in tutorials as a taste knob; it's actually a stability/energy tradeoff that interacts with dt, grid resolution, and the pressure solve quality.

**How to avoid:**
Implement the blend from day one (typical 0.95–0.99 FLIP), expose it as a live-tunable. Strongly consider APIC transfers instead: roughly FLIP's energy retention with PIC-like stability, well-documented, and a modest extra cost (one affine matrix per particle). For a project where "emergent realism" is the core value, APIC is the opinionated pick.

**Warning signs:**
Oil at rest shimmers/jitters with no heat applied (too much FLIP). Splashes die instantly into gel (too much PIC / too much viscosity masking transfer dissipation).

**Phase to address:**
Phase 2 (core solver) for the transfer choice; the rest-state acceptance test (see checklist) verifies it.

---

### Pitfall 5: Volume loss / density drift — the oil level slowly drops

**What goes wrong:**
Over minutes of runtime, FLIP particles drift into compressed configurations; the oil level visibly sinks or the fluid develops dense clumps and sparse voids. For a persistent simulation (this app runs indefinitely, not a 10-second demo), drift compounds until the fryer is half empty.

**Why it happens:**
The pressure projection enforces divergence-free grid velocity, not uniform particle density. Advection error accumulates. Most demos run too briefly to notice; this project will run for minutes.

**How to avoid:**
Add explicit density correction: particle push-apart (position-based separation pass using the spatial hash) or a density-projection term in the pressure solve (drift compensation: add k·(density − restDensity) to the divergence target). Budget for it from the start — it's a solver component, not a patch.

**Warning signs:**
Measure it: track total fluid height / particle count per column over 5+ minutes of idle sim. Any monotonic trend is the bug. Visually: particles form crystalline clusters or the surface develops holes.

**Phase to address:**
Phase 2 (core solver) for the mechanism; long-run soak test as a phase exit criterion.

---

### Pitfall 6: Surface clumping / tensile instability (if PBF path chosen)

**What goes wrong:**
Particles near the free surface have deficient neighborhoods → computed density < rest density → negative pressure → particles clump into strings and blobs at exactly the most visible place: the oil surface.

**Why it happens:**
Known SPH/PBF artifact ([Macklin & Müller PBF; phys-sim-book](https://phys-sim-book.github.io/lec32.4-position_based_fluids.html)). The density constraint cannot be satisfied at free surfaces; naive implementations skip the artificial pressure term because the demo "works" in a filled box.

**How to avoid:**
If PBF: include the artificial pressure term (s_corr) from the first implementation, clamp the density constraint at zero (no negative-pressure attraction), and tune s_corr with the debug particle view visible. If FLIP (recommended for this project): this pitfall largely disappears, which is one reason to prefer FLIP/APIC for a basin-shaped domain.

**Warning signs:**
Surface particles form filaments/pearls; the surface looks like caviar in the debug view even when the screen-space render smooths it.

**Phase to address:**
Phase 2 (core solver) — part of the FLIP-vs-PBF decision criteria, then verified with the debug renderer.

---

### Pitfall 7: Boundary artifacts — sticking, leaking, and the "gap of shame"

**What goes wrong:**
Three flavors: (a) particles stick to walls (no-slip applied where free-slip intended → oil creeps down walls unnaturally), (b) particles leak through corners and under the basin over time, (c) a visible gap forms between fluid and wall because collision push-out is too aggressive. In a rectangular basin the walls are always in view, so all three are highly visible.

**Why it happens:**
Boundary conditions are the least glamorous part of the solver and are usually hacked in (position clamp) rather than designed (solid-cell velocity BCs in the pressure solve + SDF-based particle collision). Corners are where two hacked constraints fight.

**How to avoid:**
Treat the basin as an SDF (a rounded box — analytic, cheap). Enforce boundaries in both places: solid-cell velocities in the grid solve (free-slip: zero normal component only) and SDF projection for particles that penetrate. Never only clamp positions. Test corners explicitly with a splash aimed at them.

**Warning signs:**
Particle count inside the basin decreases over time (leaks). Oil "climbs" walls at rest. Visible daylight between oil and glass.

**Phase to address:**
Phase 2 (core solver) for grid BCs; re-verified in the coupling phase because rigid objects hitting walls stress the same code.

---

### Pitfall 8: Two-way coupling that injects energy (perpetual-motion fryer)

**What goes wrong:**
Fluid pushes object, object pushes fluid, and because the two solvers exchange forces asymmetrically (different timesteps, one-frame-stale data, impulses applied without conserving momentum), the pair pumps energy: floating objects vibrate, orbit, or launch out of the oil; the fluid around an immersed object churns forever.

**Why it happens:**
The natural architecture here is Rapier (CPU/WASM rigid bodies) + WebGPU fluid: two solvers on two processors with a data round-trip between them. Coupling forces computed from last frame's fluid state applied to this frame's body is a delayed feedback loop — delayed feedback oscillates. Buoyancy is the worst case: an object at the surface flips between "fully buoyant" and "not buoyant" each frame and jitters violently.

**How to avoid:**
- Conserve momentum by construction: every impulse applied to the body has an equal and opposite impulse applied to the fluid cells/particles, same magnitude, same step.
- Smooth buoyancy: compute submerged fraction from an SDF/voxelization of the object against the fluid level per-sample (many sample points on the object), not a binary submerged flag.
- Add explicit coupling damping (drag proportional to relative velocity) — it is physically justified (viscous oil!) and stabilizes the loop.
- Keep the coupling data path's latency fixed and known (e.g., always exactly 1 frame) rather than variable.
- Strongly consider integrating rigid bodies on the GPU inside the fluid substep loop for the immersed phase (a box/sphere/capsule integrator is small), using Rapier only for object–object and object–wall contacts — or accept Rapier with a documented 1-frame coupling delay and damping tuned for it.

**Warning signs:**
A floating object never settles; its bobbing amplitude grows or stays constant forever. Kinetic energy of the system (log it!) rises without user input.

**Phase to address:**
Dedicated coupling phase, after the fluid is stable alone. Entry criterion: fluid passes rest-state soak. Exit criterion: dropped floating object settles to rest within N seconds; energy monotonically decays after a splash.

---

### Pitfall 9: Fast thrown objects tunnel through fluid and floor

**What goes wrong:**
A hard flick (explicit requirement) moves the object multiple grid cells / particle diameters per substep. The object passes through the fluid with no splash (particles never see it), or through the basin floor (rigid solver misses the contact), or particles end up inside the object and get ejected at high speed next frame.

**Why it happens:**
Discrete collision detection and per-step voxelization both assume small displacements. Splash quality on entry is the single most-watched moment of this app, and it's exactly the moment assumptions break.

**How to avoid:**
Enable CCD in Rapier for thrown objects (it's a per-body flag). For fluid coupling, substep the object's SDF along its trajectory during entry frames (swept SDF or multiple sampled positions per fluid substep). Clamp maximum throw speed to what the coupling can resolve — expose the clamp as a tunable and set it from measured cell size and substep count, not vibes. Push out particles found inside the object along the SDF gradient with velocity projection, never with a raw position teleport (teleporting creates energy).

**Warning signs:**
Hard throws make smaller splashes than medium throws. Objects occasionally appear below the basin. Sparse ultra-fast "rogue particles" after object entry.

**Phase to address:**
Coupling phase; the throw-input phase must forward entry velocity so coupling tests use real worst-case speeds.

---

### Pitfall 10: GPU→CPU readback stalls the pipeline

**What goes wrong:**
Coupling (and any CPU-side logic reading fluid state) needs GPU data on the CPU. A synchronous-style `await mapAsync` mid-frame serializes CPU and GPU, and frame rate collapses to well below 60fps even though both processors are mostly idle. mapAsync also cannot map a buffer that's in use — naive code gets rejections or waits full frames ([gpuweb#3595](https://github.com/gpuweb/gpuweb/issues/3595), [toji.dev best practices](https://toji.dev/webgpu-best-practices/)).

**Why it happens:**
The WebGPU async model is deceptive: every unnecessary await on the content timeline is a stall. Fluid demos don't read back; this project must (coupling forces to Rapier).

**How to avoid:**
Ring of 2–3 staging buffers: frame N encodes copy of coupling data → staging[i], maps it without awaiting in the frame loop; frame N+1 consumes whichever staging buffer resolved. Accept and design for exactly one frame of coupling latency (see Pitfall 8). Read back only the tiny coupling summary (per-object force/torque accumulators, a few hundred bytes), never particle buffers. Everything else (temperature, moisture, bubbles) stays GPU-resident forever.

**Warning signs:**
GPU frame time (timestamp queries) is short but wall-clock frame time is long. Frame rate quantizes to 30/20fps steps.

**Phase to address:**
Phase 1 (foundation) establishes the ring-buffer readback pattern with a trivial payload; coupling phase reuses it.

---

### Pitfall 11: Screen-space fluid rendering that flickers and blobs

**What goes wrong:**
The standard pipeline (depth sprites → bilateral blur → normal reconstruction → shading + thickness) has well-documented failure modes: naive Gaussian blur bleeds across depth discontinuities (silhouettes melt together), separable "bilateral" blur creates streak artifacts in reconstructed normals, fixed screen-space filter size makes surface quality depend on camera distance, grazing angles show noisy/discontinuous surfaces, and camera motion causes popping. Result: oil that looks like mercury blobs or vaseline instead of a glossy liquid.

**Why it happens:**
Each pass looks simple; the artifacts emerge from pass interaction. Teams burn weeks tuning blur radii when the fix is a better filter (curvature flow / narrow-range filter) or depth-aware weights.

**How to avoid:**
Use curvature-flow smoothing (van der Laan et al.) or a narrow-range bilateral filter with explicit depth-discontinuity rejection, world-space (depth-scaled) filter radius, and reconstruct normals from the smoothed depth only. Render thickness additively at low res for absorption (hot oil is yellow-tinted and fairly clear — absorption matters more than refraction fireworks). Keep the raw-particle debug view for A/B checks: if the surface looks wrong, first confirm the particles underneath are right.

**Warning signs:**
Silhouette edges "swim" as the camera moves. Distant oil looks smooth, near oil looks like frogspawn (fixed screen-space radius). Two separate splashes visually merge while airborne.

**Phase to address:**
Dedicated rendering phase, after solver stability — and it should budget explicit iterations for filter quality, not treat rendering as one task.

---

### Pitfall 12: Treating Safari/Metal as "it's WebGPU, it'll work"

**What goes wrong:**
Code developed only in Chrome breaks or degrades in Safari: Safari 26 (macOS Tahoe) only shipped WebGPU in late 2025, and its optional-feature and limits surface differs from Chrome's Dawn/Metal path. Common tripwires: default `maxStorageBufferBindingSize` is 128MB and `maxBufferSize` 256MB unless you explicitly request higher limits at `requestDevice`; `timestamp-query` (your profiling tool) and `shader-f16` are optional features that must be requested and may be absent; WGSL validation strictness differs (uniformity analysis failures that Chrome tolerates as warnings). Device loss on Metal is real: a compute pass that runs too long can trip the command-buffer watchdog and kill the device.

**Why it happens:**
Chrome DevTools + Dawn error messages make Chrome the default dev target; Safari gets tried the week before "done." On this project the target machine is a Mac where Safari is a stated target browser.

**How to avoid:**
- At startup, `requestDevice` with explicitly requested limits (compute per-frame buffer needs; particle buffers at 1M+ particles with 32–48 bytes/particle approach default binding limits fast) and feature-detect `timestamp-query`/`shader-f16` with fallbacks (f16 is an optimization, never a correctness dependency).
- Run the sim in Safari at every phase end, not at the end of the project. Chrome remains the primary dev browser (better tooling), Safari is a recurring smoke test.
- Handle `device.lost` by rebuilding the pipeline and reinitializing particle state — an indefinitely-running sim page will eventually see a device loss (sleep/wake, GPU restart).
- Keep single compute dispatches bounded (split mega-kernels) to stay under Metal watchdog limits.

**Warning signs:**
"Works in Chrome, black canvas in Safari." Uniformity-analysis errors only in one browser. Random total freezes after sleep/wake.

**Phase to address:**
Phase 1 (foundation): device/limits/feature negotiation and device-loss recovery skeleton. Every phase: Safari smoke test in the definition of done.

---

### Pitfall 13: Modeling vapor bubbles as a real second fluid phase

**What goes wrong:**
Attempting true two-phase flow (oil + vapor with interface tracking) for the frying bubbles. This is an open research problem in real-time settings; the density ratio oil:vapor (~700:1) destroys pressure-solve conditioning, and the project stalls in solver research instead of shipping bubbling.

**Why it happens:**
"Physical accuracy is the top priority" gets over-applied. The physically honest observation — bubbles are water vapor escaping moist food, not boiling oil — does not require simulating the vapor as a fluid.

**How to avoid:**
Model bubbles as secondary particles: nucleated on moist-object surfaces at a rate driven by local oil temperature and the object's moisture reservoir, rising with buoyancy + drag against the local fluid velocity field, optionally injecting small upward momentum into nearby oil (one-way or weak two-way), popping at the surface with a ripple impulse. This is the industry-standard "diffuse/secondary particles" approach and preserves the causal chain the project cares about (moisture → temperature-dependent vapor rate → bubbling location and vigor) without a two-phase solver. Same for the clean-oil shimmer: micro-bubbles from convection are secondary particles seeded by near-element temperature.

**Warning signs:**
Any design doc containing "volume-of-fluid," "level set for the vapor phase," or a pressure solve spanning both phases.

**Phase to address:**
Bubbling phase design — the decision belongs in the roadmap now so the phase is scoped as secondary particles from the start.

---

### Pitfall 14: Buoyancy/temperature coupling that destabilizes the solver

**What goes wrong:**
The temperature field is added, Boussinesq buoyancy force (hot = light = rises) is applied, and either (a) nothing visible happens because the grid is too coarse / diffusion too high for convection cells to form, or (b) the buoyancy coefficient is cranked to force visible convection and the solver explodes or produces cartoonish geysers. Additionally, advecting temperature on the grid smears it (numerical diffusion) until the field is uniform and convection dies.

**Why it happens:**
Real thermal convection in a fryer is driven by small density differences over long times; real-time budgets push toward exaggerated coefficients. Semi-Lagrangian grid advection of temperature is diffusive by nature.

**How to avoid:**
Carry temperature on particles (FLIP-style advection is nearly diffusion-free) and transfer to grid only for the buoyancy force and diffusion step — this matches the existing P2G machinery. Apply Boussinesq force in the grid velocity update before pressure projection (projection then keeps it divergence-free and stable). Accept scaled-up physics: exaggerate thermal expansion coefficient but keep the CFL clamp; tune with a temperature-colored debug view until convection cells visibly form at the target grid resolution. Validate with the "cold ingot" test: a cold object should create a visible descending cool plume.

**Warning signs:**
Uniform temperature within seconds of any stirring (diffusion too high / grid advection). Buoyancy tuning that requires velocities near the CFL clamp (coefficient too high for resolution).

**Phase to address:**
Temperature/convection phase — scoped after core solver, before bubbling (bubble nucleation reads this field).

---

### Pitfall 15: Tuning before correctness / all subsystems at once

**What goes wrong:**
Temperature, bubbling, coupling, and rendering all half-built simultaneously; parameters tuned to hide bugs (viscosity raised to mask transfer noise, buoyancy raised to mask dead convection). Later fixes invalidate every tuned parameter, and nobody knows which behaviors are physics and which are compensations.

**Why it happens:**
The demo pressure of a visual project: everything is more fun to build than a rest-state test. Fluid parameters interact strongly, so masking is easy and diagnosis is hard.

**How to avoid:**
Strict phase gates with physical acceptance tests: (1) still oil stays still — hydrostatic rest for 10 minutes, no jitter, no volume drift, before temperature is added; (2) convection cells form and a cold object cools its neighborhood, before bubbling; (3) a dropped sphere settles at the physically correct floating depth for its density, before throw polish. Keep a parameter manifest: every non-physical tunable documented with its physically-motivated default and why it deviates.

**Warning signs:**
"It looks right if viscosity is 10× the physical value." Reverting one subsystem breaks another's tuning.

**Phase to address:**
Roadmap structure itself — sequential phases with physical exit criteria, plus the runtime tuning panel built early (Phase 1–2) so tuning is cheap and observable.

## Technical Debt Patterns

| Shortcut | Immediate Benefit | Long-term Cost | When Acceptable |
|----------|-------------------|----------------|-----------------|
| Position-clamp boundaries instead of SDF + grid BCs | Days saved in Phase 2 | Wall sticking, corner leaks, gap artifacts; rework when coupling lands | Never — the SDF is needed for coupling anyway |
| Rapier-only coupling with per-frame readback (no GPU rigid integration) | Reuses mature contact solver | 1-frame coupling latency; jitter risk needing damping tuning | Acceptable for v1 *if* latency is fixed at exactly 1 frame and damping is explicit |
| Binary submerged flag for buoyancy | Trivial to implement | Surface jitter, objects vibrate at interface | Never — multi-sample submerged fraction is ~1 day |
| Grid-carried temperature (semi-Lagrangian) | No new particle attributes | Numerical diffusion kills convection; redo on particles | Only as a spike to validate the buoyancy force path |
| Hard-coded workgroup sizes / limits | Faster start | Breaks on Safari or after limit changes | MVP only; centralize constants by Phase 2 |
| Skipping device-loss handling | Less plumbing | Indefinite-runtime page freezes after sleep/wake | Acceptable through mid-project; must exist before "done" |
| f32 everywhere, no shader-f16 | Simpler, always correct | Leaves bandwidth on the table on Apple Silicon | Fine indefinitely — treat f16 as an optimization pass |

## Integration Gotchas

| Integration | Common Mistake | Correct Approach |
|-------------|----------------|------------------|
| Rapier (WASM, CPU) ↔ WebGPU fluid | Awaiting readback mid-frame to feed forces "this frame" | Fixed 1-frame-latency ring-buffer readback of a tiny force/torque summary; equal-and-opposite impulses applied same step on the fluid side |
| Rapier CCD | Not enabling CCD on thrown bodies (off by default) | `setCcdEnabled(true)` on thrown objects; test with max flick speed |
| Three.js WebGPURenderer/TSL vs raw WebGPU | Mixing raw compute passes with Three's renderer without understanding its command encoding, causing hazards/perf loss | Either raw WebGPU end-to-end (recommended: full control of passes) or Three TSL compute end-to-end; don't straddle |
| WebGPU limits negotiation | Using default device limits, hitting 128MB storage-binding cap as particle count grows | Compute buffer budget up front; request `maxStorageBufferBindingSize`/`maxBufferSize` explicitly at `requestDevice` |
| timestamp-query profiling | Assuming it exists everywhere | Feature-detect; fall back to CPU-side frame timing; never ship logic depending on it |
| Canvas/context | Recreating bind groups or pipelines per frame; resizing without reconfiguring depth/intermediate targets | Cache pipelines/bind groups; centralize resize handling for all screen-space fluid render targets |

## Performance Traps

| Trap | Symptoms | Prevention | When It Breaks |
|------|----------|------------|----------------|
| Atomics contention on hot cells (P2G) | Frame time spikes exactly during splashes | Fixed-point atomics with good hash distribution, or gather-based P2G; consider workgroup-shared accumulation before global atomics | High particle density events — i.e., the money shots |
| Full GPU sort of particles every substep for the spatial hash | Sort dominates GPU time | Counting-sort/prefix-sum reindex (O(n)) instead of comparison sort; sort once per frame, not per substep, if substeps share the grid | >200–500k particles |
| Wrong workgroup size | Uniform mystery slowness | 64–256 threads/workgroup (Apple SIMD width 32; 64 is the safe default, 256 often best for grid passes); make it a compile-time constant you can sweep | Always — costs 2–3× silently |
| Many small dispatches with bind-group churn | High CPU time in the frame, GPU idle gaps | Batch passes into few command encoders; reuse bind groups; use pipeline layout compatibility to avoid rebinds | >20–30 passes/frame |
| Per-frame buffer allocation | GC pauses, memory growth | Allocate all buffers at init; resize only on explicit particle-count change (a runtime-tunable here — pre-allocate max) | Minutes of runtime |
| Reading back particle data for anything | Frame rate halves | Only the coupling summary crosses to CPU; all visualization stays GPU-side | Any readback >few KB/frame |
| Rendering particles as instanced sphere meshes | Vertex-bound rendering | Billboard/point-sprite depth pass for screen-space pipeline | >100k particles |
| Bubbling particle count unbounded | Perf collapse when wet object enters (worst moment) | Hard cap secondary-particle pool with recycling; nucleation rate scales down as pool fills | First wet-object stress test |

## Security Mistakes

Domain-adapted: robustness of a long-running GPU page rather than classic web security.

| Mistake | Risk | Prevention |
|---------|------|------------|
| No `device.lost` handling | Page permanently frozen after sleep/wake or GPU reset; user thinks app is broken | Listen for loss, rebuild device/pipelines, reinitialize sim state |
| Unbounded loops / long kernels in WGSL | Metal command-buffer watchdog kills device (looks like a crash) | Bound all shader loops; split mega-kernels; keep single dispatch well under watchdog time |
| NaN propagation from solver edge cases | One NaN infects the whole particle buffer within frames; permanent black/frozen fluid | NaN-scrub pass in debug builds; clamp inputs to pressure solve; assert-style debug visualization of non-finite counts |
| Uncapped memory from runtime tunables (particle count, grid res) | Device OOM → device loss | Validate tunables against negotiated limits; pre-allocate max and refuse beyond |

## UX Pitfalls

| Pitfall | User Impact | Better Approach |
|---------|-------------|-----------------|
| Parameter changes require sim restart | Breaks the core "runtime-adjustable" requirement; tuning becomes painful for the developer too | Uniform-buffer-driven parameters read every substep; only buffer-size changes (particle count) rebuild |
| Throw input sampled at rAF only | Flick velocity quantized/underestimated; weak splashes from hard throws | Sample pointer events at native rate, fit velocity over the last ~100ms of drag |
| No thermal feedback | User can't tell 150°C from 190°C oil until bubbling exists | Early visible temperature proxies: debug heat overlay first, then shimmer/convection intensity |
| Frame pacing tied to sim load | Splash moments (highest load) are exactly when it stutters | Substep budget with graceful degradation (drop to fewer substeps under load) rather than frame drops |
| Camera without constraints | User views fryer from below, sees screen-space rendering fall apart | Constrain camera to plausible viewing angles above the oil line |

## "Looks Done But Isn't" Checklist

- [ ] **Core solver:** Often missing long-run stability — verify still oil stays perfectly still for 10 minutes (no jitter, no volume/level drift, no leaked particles).
- [ ] **Core solver:** Often missing hitch resilience — verify sim survives tab background/foreground, window drag, and devtools opening without exploding.
- [ ] **P2G transfer:** Often missing determinism check — two runs with identical input should match closely; wild divergence signals atomics races or fixed-point overflow.
- [ ] **Coupling:** Often missing settle test — every preset object dropped gently must reach a stable float/sink rest state; log system kinetic energy and confirm decay after each splash.
- [ ] **Coupling:** Often missing worst-case throw — max flick speed at basin corner: no tunneling, no rogue particles, splash scales with speed.
- [ ] **Temperature:** Often missing emergence check — convection cells visible in debug view at target resolution without exceeding CFL; cold object produces a cool plume.
- [ ] **Bubbling:** Often missing pool cap — wet object at max moisture doesn't drop frame rate below target; bubbles pop at surface (no bubbles escaping into air or living forever).
- [ ] **Rendering:** Often missing camera-motion test — orbit the camera during a splash; no silhouette popping, no blob merging of separate splashes.
- [ ] **Platform:** Often missing Safari pass — full feature run in Safari 26+, limits negotiated, no uniformity errors, device-loss recovery demonstrated (force via sleep/wake).
- [ ] **Tuning:** Often missing parameter manifest — every non-physical constant documented with default and rationale.

## Recovery Strategies

| Pitfall | Recovery Cost | Recovery Steps |
|---------|---------------|----------------|
| Particle explosion in the field | LOW | CFL clamp + substep audit; add NaN scrub; usually a dt or transfer-ratio fix |
| Volume drift discovered late | MEDIUM | Add push-apart/density-projection pass; retune rest density; re-run soak test |
| Coupling jitter/energy gain | MEDIUM | Add relative-velocity drag + multi-sample buoyancy first (cheap); if insufficient, restructure to same-step momentum exchange (expensive) |
| Screen-space renderer looks wrong | MEDIUM | Swap blur for curvature-flow/narrow-range filter — pipeline structure survives, filter is replaceable |
| Chose PBF, hit clumping/incompressibility ceiling | HIGH | Solver swap to FLIP/APIC — mitigate by making the P2G/G2P + grid machinery shared infrastructure from the start |
| Built vapor as second fluid phase | HIGH | Delete and rebuild as secondary particles — prevent via roadmap decision now |
| Safari incompatibility found at the end | MEDIUM | Usually limits/feature negotiation + WGSL uniformity fixes; prevent via per-phase smoke tests |

## Pitfall-to-Phase Mapping

Assumes a roadmap shaped roughly as: (1) WebGPU foundation + debug viz → (2) core FLIP/APIC solver → (3) fluid rendering → (4) temperature/convection → (5) two-way coupling + throws → (6) moisture/bubbling → (7) polish/tuning.

| Pitfall | Prevention Phase | Verification |
|---------|------------------|--------------|
| No debug visualization (1) | Phase 1 | Particle/grid/field debug views exist and survive all later phases |
| Timestep/CFL explosion (2) | Phase 2 | Hitch-resilience test; explosion impossible via clamp by construction |
| Float-atomics P2G races (3) | Phase 2 | Determinism run-to-run comparison; overflow assert in debug shader |
| FLIP noise / PIC mush (4) | Phase 2 | Rest-state soak (no shimmer) + splash liveliness A/B with blend slider |
| Volume drift (5) | Phase 2 | 10-minute oil-level measurement, flat trend |
| PBF clumping (6) | Phase 2 (solver choice) | Debug-view surface inspection; prefer FLIP/APIC to sidestep |
| Boundary artifacts (7) | Phase 2, re-check Phase 5 | Corner-splash test; particle-count conservation; wall behavior at rest |
| Coupling energy injection (8) | Phase 5 | Settle test + logged kinetic-energy decay |
| Tunneling (9) | Phase 5 | Max-speed flick test with CCD on; no rogue particles |
| Readback stalls (10) | Phase 1 (pattern), Phase 5 (use) | GPU-vs-wall frame time comparison; readback ≤ few KB/frame |
| Screen-space artifacts (11) | Phase 3 | Camera-orbit-during-splash test; near/far consistency |
| Safari/Metal divergence (12) | Phase 1 setup; every phase gate | Safari smoke test in each phase's definition of done |
| Bubbles as second phase (13) | Roadmap now; Phase 6 design | Bubbling phase spec says "secondary particles" |
| Thermal coupling instability (14) | Phase 4 | Convection-cell emergence + cold-plume test within CFL |
| Tuning before correctness (15) | Roadmap structure | Physical exit criteria at each phase gate; parameter manifest exists |

## Sources

- [matsuoka-601/WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean) — real WebGPU 3D fluid (MLS-MPM/FLIP-class): fixed-point atomicAdd for P2G, timestep-explosion notes, volume recalculation for stability. HIGH confidence (working implementation + writeup).
- [gpuweb/gpuweb#4894 — WGSL f32 atomics request](https://github.com/gpuweb/gpuweb/issues/4894) — confirms no float atomics in WGSL. HIGH (official spec repo).
- [gpuweb/gpuweb#3595 — mapAsync is very slow](https://github.com/gpuweb/gpuweb/issues/3595) and [#1972 — readBuffer API request](https://github.com/gpuweb/gpuweb/issues/1972) — readback stall reality. HIGH.
- [toji.dev WebGPU best practices](https://toji.dev/webgpu-best-practices/compute-vertex-data.html) — staging-buffer/ring readback pattern, compute practices. HIGH (Chrome WebGPU team).
- [webgpufundamentals — compute shader basics](https://webgpufundamentals.org/webgpu/lessons/webgpu-compute-shaders.html) — workgroup-size guidance (default 64). HIGH.
- [Macklin & Müller, Position Based Fluids](https://www.researchgate.net/publication/260398844_Position_Based_Fluids) and [phys-sim-book PBF chapter](https://phys-sim-book.github.io/lec32.4-position_based_fluids.html) — tensile instability, artificial pressure, constraint clamping. HIGH (primary literature).
- [Codrops — WebGPU Fluid Simulations (2025)](https://tympanus.net/codrops/2025/02/26/webgpu-fluid-simulations-high-performance-real-time-rendering/) — browser fluid perf landscape. MEDIUM.
- [Screen-space fluid rendering (SIGGRAPH 2010, van der Laan et al. lineage)](https://www.geeks3d.com/20100809/siggraph-2010-screen-space-fluid-rendering-for-games/), [Kitware SSF in VTK](https://www.kitware.com/screen-space-fluid-rendering-vtk/), [anisotropic SSF paper](https://www.sciencedirect.com/science/article/pii/S0097849322002308) — bilateral-blur discontinuity bleeding, grazing-angle noise, popping, fixed-radius distance dependence. HIGH for artifact list.
- [WebKit/Safari 26 WebGPU ship](https://webkit.org/blog/14879/webgpu-now-available-for-testing-in-safari-technology-preview/), [web.dev — WebGPU in major browsers](https://web.dev/blog/webgpu-supported-major-browsers), [WWDC 2025 WebGPU on Apple platforms](https://dev.to/arshtechpro/wwdc-2025-webgpu-on-apple-platforms-16pa) — Safari 26/macOS Tahoe timeline, Metal mapping. MEDIUM (platform moves fast; re-verify limits at Phase 1).
- [SDF-based real-time two-way SPH–rigid coupling (2025)](https://doi.org/10.3390/math14111845), [Monolith strong coupling (TOG 2020)](https://dl.acm.org/doi/10.1145/3414685.3417798) — weak-vs-strong coupling stability, atomic impulse accumulation. HIGH for coupling failure modes.
- Training-data domain knowledge (FLIP/APIC tradeoffs, Boussinesq stability, CCD, secondary/diffuse bubble particles): consistent with the above sources; individual unverified specifics marked by their placement in prevention advice rather than asserted platform facts. MEDIUM where no source listed.

---
*Pitfalls research for: real-time WebGPU particle-fluid deep-fryer simulation*
*Researched: 2026-07-19*
