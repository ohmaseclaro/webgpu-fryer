# Phase 3: Objects & Two-Way Coupling - Research

**Researched:** 2026-07-20
**Domain:** GPU-resident 6-DOF rigid bodies + two-way fluid–rigid coupling inside the existing MLS-MPM TSL pipeline; aim-and-throw input; cold-object thermal coupling
**Confidence:** HIGH (mechanism design, TSL expressibility, integration points — grounded in the verified Phase 1/2 codebase read in full this session) / MEDIUM (coupling stability tuning — no browser reference implementation exists anywhere; this is the project's novel work by design)

## User Constraints (from PROJECT.md / STATE.md / research SUMMARY.md — no CONTEXT.md exists)

### Locked Decisions
- **GPU-resident 6-DOF integrator is the default coupling path** (STATE.md, SUMMARY.md Reconciled Tension 1). Rapier is the documented fallback, triggered ONLY if (a) contact handling exceeds ~2–3 days of work, or (b) measured settle-test jitter with the GPU path is worse than the Rapier path. **Do not install Rapier unless the trigger fires.** This research's job is to resolve the decision concretely — see Pattern 1.
- **Grid is the sole coupling bus** (ARCHITECTURE.md): bodies impose their motion on grid nodes going in; force/torque accumulates atomically going out. No direct particle↔body force path.
- **Analytic SDF bodies only** — parametric primitives (sphere/box/capsule/cylinder), no mesh import (PROJECT.md out-of-scope table).
- **Phase 1/2 stability invariants must not be altered:** CFL clamp (cflFactor 0.4), FIXED_POINT_MULTIPLIER 1e6, wall band [2,62], restDensity ∝ count, fixed dt 1/60 with ≤2 catch-up steps, normalized T ∈ [0,1] with the [0,1.05] particle clamp (STATE.md decisions).
- **Budget:** worst measured sim step 10.29 ms vs the 13.33 ms 20%-headroom bound (02-04-SUMMARY); 75 fps held through the worst case with zero tuning-ladder steps consumed. Phase 3's additions must fit the remaining ~3 ms of sim headroom or be explicitly justified.
- **Aim-and-throw input is modifier-key drag; plain drag orbits the camera** (REQUIREMENTS OBJ-01 — the UX conflict research flagged is resolved by requirement).
- **Stack pinned:** three@0.185.1 (three/webgpu + TSL), Vite 8.1.5, TypeScript **5.9.3** (TS7 hangs on TSL chains — Phase 1 locked), lil-gui, stats-gl. No new packages anticipated.
- **Verification = live UAT:** burst screenshots ~1s apart proving animation, throw exercised at multiple speeds/angles, float/sink/settle demonstrated, console clean (PROJECT.md); Safari smoke in the DoD (STATE.md).

### Claude's Discretion
- Exact drag→velocity mapping feel, preview-arc visual design, test-object visual materials, GUI layout for object controls, all coupling tuning constants (they land as live GUI knobs per the parameter-manifest discipline).

### Deferred (OUT OF SCOPE for Phase 3)
- Preset object library with moisture (OBJ-03) and custom parametric builder (OBJ-04) — Phase 4. This phase needs only enough shape/property plumbing to prove coupling (sphere + box, relDensity + temperature properties).
- Bubbles, incl. moisture eruption (BUBL-*) — Phase 4. Body moisture property may be stubbed but nothing reads it.
- Utensil stirring (INT-01) — v2.

## Summary

Phase 3 is the project's genuinely novel work: no browser WebGPU fluid anywhere implements two-way rigid coupling. Verified this session: the official three.js r185 fluid example and holtsetio/flow both have only a **one-way mouse force field in g2p** (a radial force around a pointer ray — no solid, no reaction force), and Splash/WebGPU-Ocean have no interaction at all. So unlike Phases 1–2, there is nothing to port. What there IS: (1) a codebase whose every needed primitive — struct storage buffers, fixed-point i32 atomics, B-spline scatter/gather, per-particle SDF wall handling, deterministic init kernels, tiny-readback diagnostics — is already built and soak-proven; and (2) a clear literature recipe (Hu et al. SIGGRAPH 2018 CPIC / taichi_mpm two-way rigid coupling; Robinson-Mosher-style mass-weighted momentum exchange) that maps 1:1 onto that machinery.

**The load-bearing design decision this research resolves:** how the body's motion enters the grid. The naive reading of ARCHITECTURE.md — hard velocity-BC override of grid nodes inside the SDF — is exactly the formulation that jitters for light floaters: overriding many heavy fluid nodes to a light body's velocity generates reaction impulses far larger than the body's own momentum, and the explicit feedback loop oscillates (the perpetual-bob failure mode PITFALLS #8 warns about, at the exact moment OBJ-06 is judged). The stable formulation is the same architecture with a mass-weighted transfer discipline: **sample the body volume with GPU-generated "solid samples," scatter their mass + momentum (+ temperature) into the existing grid atomics exactly like fluid particles, let updateGrid's mass normalization do the momentum mixing, then gather the mixed velocity back at each sample and accumulate the per-sample impulse into per-body atomic bins; a 1-workgroup integrate kernel applies the rigidified impulse, gravity, and contacts.** Mass-weighted averaging at nodes is momentum-conserving by construction, unconditionally stable across density ratios, gives no-slip viscous drag, displacement pressure, splash, buoyancy, and bobbing all emergently — and it reuses `bsplineWeights`/`encodeFixedPoint`/`cellPtrOf` verbatim. Buoyancy needs **no explicit term**: body samples raise local density → p2g2's EOS pressure pushes fluid away (displacement) and the reaction, gathered through the shared cells, pushes the body up by the displaced mass (Archimedes emerges; float/sink decided by relDensity ⋛ 1).

Everything is expressible in plain TSL — quaternion integration is vec4 arithmetic plus `cross`, all verified available; `wgslFn` remains an unused escape hatch. HEAT-04 falls out of the same scatter (a cold body scatters cold temperature-mass into the shared temp channel → cool halo → reduced Boussinesq lift → descending cold plume, carried by the existing convection). The GPU integrator is confirmed over Rapier: contact needs are a rounded-box basin SDF plus rare bounding-sphere body-body pushout (~50 lines, far under the 2–3-day trigger), while a Rapier bridge would add a mapAsync round-trip into a frame that has ~3 ms of headroom, at exactly the splash/settle/bob moments the phase is judged on.

**Primary recommendation:** Build coupling as three new compute passes (solidScatter → solidGather → rigidIntegrate) threaded into the existing 6-kernel chain, a per-particle body-SDF pushout in g2p mirroring the wall handling, a spawn kernel (never CPU buffer uploads), Shift-drag aim UI with a CPU-side parabola preview, and gate the phase on objective settle evidence: body speed decays to a recorded floor, submerged-mass/body-mass ≈ relDensity at rest, kinetic energy monotonically decays after each splash.

## Architectural Responsibility Map

All tiers client-side (static page). New capabilities in bold.

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| MLS-MPM sim + thermal | GPU compute (TSL) | — | Unchanged Phase 1/2 chain |
| **Solid sample scatter/gather (coupling bus)** | GPU compute (2 new kernels) | — | Same transfer machinery as p2g/g2p; grid stays the sole coupling bus |
| **6-DOF body integration + contacts** | GPU compute (1-workgroup kernel) | — | ≤8 bodies; GPU-resident = coupling latency of exactly 1 substep, zero readback |
| **Body spawn** | GPU (1-thread kernel) | CPU (uniforms per throw) | CPU writeBuffer of the body attribute would clobber GPU-evolved state |
| **Particle-vs-body pushout** | GPU compute (g2p addition) | — | Mirrors the existing rounded-box wall handling exactly |
| **Cold-zone thermal coupling (HEAT-04)** | GPU compute (scatter + gather heat bin) | — | Rides the existing temp channel; no thermalKernel change required |
| **Aim-and-throw input + preview arc** | CPU (pointer events, THREE.Line) | GPU (spawn kernel on release) | Preview is deterministic projectile math — pure CPU, ~30 line segments |
| **Body rendering** | GPU render (TSL positionNode from body buffer) | — | Same zero-readback buffer-consumer pattern as particleView; must render into sceneRT for SSF refraction/occlusion |
| **Settle diagnostics (body speed, submerged fraction)** | GPU (atomic bins) + CPU (async readback, throttled) | — | Extends the Phase 1 diag pattern; the phase's objective exit evidence |

## Standard Stack

### Core — NO new packages

Phase 3 installs **nothing**. Rapier is explicitly NOT installed (locked decision + Pattern 1 resolution). Everything runs on the pinned Phase 1/2 stack: three@0.185.1, vite@8.1.5, typescript@5.9.3, lil-gui@0.21.0, stats-gl@4.2.3, @types/three@0.185.1, @webgpu/types@0.1.71. [VERIFIED: package.json in repo, audited Phase 1]

TSL surface needed beyond what Phases 1–2 already use — all standard exports already imported in `mlsMpmSimulator.ts` or trivially available from `three/tsl`: `cross`, `normalize`, `dot`, `abs`, `sign`, `length`, `atomicMax`, `vec2`. Quaternion math is composed from these (Code Examples). [VERIFIED: cross/normalize/dot in use by flow's calcLookAtMatrix port in velocityView.ts; remainder are core TSL ops in Three.TSL.js]

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| GPU-resident integrator (recommended, locked default) | `@dimforge/rapier3d-compat` + async force readback | Trigger-gated fallback only. Costs: WASM init, unit-conversion layer, ring-buffer readback bridge, ≥1 full-frame coupling latency at the settle/bob moments, and mapAsync pressure on a frame with ~3 ms headroom. Its value (broadphase, stacks, joints) is irrelevant at ≤8 convex bodies separated by fluid. See Pattern 1 for the concrete trigger protocol. |
| Sampled-solid mass-weighted scatter (recommended) | Hard grid-node velocity-BC override where sdf < 0 | The override is the "infinitely heavy body" limit of the sampled scheme: unstable for light floaters (reaction impulse ≫ body momentum → bob oscillation), and nodes flip in/out discretely as the body moves (force flicker). The sampled scheme is the same grid-bus architecture with the stability built in. Keep the override documented as a stiffening fallback if fast bodies visibly leak fluid through themselves (Pitfall 4). |
| Plain TSL for all rigid kernels | `wgslFn` raw WGSL | No demonstrated need — quaternion/inertia math is vec4/mat3 arithmetic TSL covers. Escape hatch stays available, consistent with Phases 1–2 (never used). |
| GPU-generated lattice samples (recommended) | CPU-precomputed sample point cloud uploaded per shape | GPU lattice + SDF test is deterministic, needs zero upload, and adapts to runtime shape params for the Phase 4 builder for free. CPU precompute saves a few µs — not worth the upload path. |

## Package Legitimacy Audit

**No new packages are installed in this phase.** Rapier explicitly deferred behind its trigger. Nothing to run slopcheck against.

## Architecture Patterns

### Pattern 1: Integrator decision — GPU-resident 6-DOF, resolved concretely (the phase's locked open question)

**Resolution: confirm the GPU-resident integrator. Do not install Rapier.** The evidence, per the trigger's own terms:

1. **Contact handling fits well under the 2–3-day trigger.** The full contact inventory for this phase: (a) body vs basin — the rounded-box SDF already exists in g2p (`clampToRoundedBox`); the body version is the same function evaluated at the body's bounding-sphere center with a radius offset, plus a velocity reflection with restitution ~0.1–0.2 (≈20 lines); (b) body vs body — pairwise bounding-sphere pushout across ≤8 bodies (≤28 pairs) in the single-workgroup integrate kernel (≈30 lines), reading start-of-kernel poses (1-step-stale contacts are fine at food-in-oil speeds; the fluid separates bodies most of the time). No stacks, no joints, no broadphase.
2. **The readback alternative is strictly worse on this codebase's own measurements.** The frame already runs 10.29 ms worst-case sim + SSF at the 13.33 ms/75 Hz cadence (02-04-SUMMARY). A Rapier loop adds a GPU→CPU→GPU round trip whose latency lands on splash/settle/bob — the three behaviors OBJ-05/OBJ-06 are graded on — and PITFALLS #10's mapAsync-stall risk lands on a frame with no slack.
3. **The integrator is small on this stack.** Body state is one struct buffer + one bins buffer; integration is ~100–150 lines of TSL vec4/mat3 arithmetic (Code Examples give the load-bearing pieces). The Rapier bridge (WASM init, unit conversion, spawn mirroring, readback ring, damping retune) is more code than the integrator it replaces — ARCHITECTURE.md's original argument, now confirmed against the actual codebase.

**Trigger protocol going forward (plan must encode this):** the settle test is the tripwire. If, after implementing mass-weighted coupling + the drag knob (Pattern 3) + contact damping, a gently dropped floater still shows non-decaying bob amplitude or body-speed floor above ~2× the fluid's rest noise floor, STOP tuning after ~1 day and escalate: that is trigger condition (b), and the fallback is Rapier with fixed 1-frame latency + explicit coupling damping per PITFALLS #8. The async-readback machinery it would need (ring of staging buffers) already exists in embryo as the diag pattern. [Confidence: HIGH on the decision logic; MEDIUM on "settle will pass first try" — that is the phase's real risk, mitigated by the escalation path.]

### Pattern 2: Body state + bins buffers, spawn kernel (never CPU uploads)

**Body struct** (`instancedArray(MAX_BODIES, bodyStruct)`, MAX_BODIES = 8):

| Field | Type | Notes |
|---|---|---|
| position | vec3 | normalized [0,1] world, center of mass |
| quaternion | vec4 | body→world rotation, (x,y,z,w) |
| velocity | vec3 | **grid-units/s** — same convention as particles (unit discipline, Pitfall 2) |
| omega | vec3 | rad/s, world frame, against grid-unit lever arms |
| invMass | float | 1/mass in fluid-particle-mass units; 0 while inactive |
| invInertiaLocal | vec3 | diagonal local-frame inverse inertia (all four primitives are symmetric) |
| shapeType | int | 0 sphere, 1 box, 2 capsule, 3 cylinder |
| shapeParams | vec4 | half-extents / radius / half-height, normalized units |
| relDensity | float | ρ_body/ρ_oil — the float/sink dial |
| temperature | float | normalized [0,1], same scale as fluid T |
| active | int | 0 = free slot |

**Bins struct** (separate `instancedArray(MAX_BODIES, binsStruct)`, all `{ type: 'int', atomic: true }`): impulseX/Y/Z, angImpX/Y/Z, heat, submergedMass — 8 atomic i32 channels, fixed-point encoded with their own scales (Pitfall 3). `submergedMass` (Σ of sample masses that landed in fluid-occupied cells) is free and gives the objective float-depth check: at rest, submergedMass/bodyMass ≈ relDensity for a floater.

**Mass/inertia computed CPU-side at spawn** from analytic formulas (sphere I = ⅖mr², box I_x = m(b²+c²)/12, etc.) with mass = relDensity · restDensityUniform · V_shape (V in grid-cell units) — deterministic, no GPU reduction needed. Passed via spawn uniforms.

**Spawn is a 1-thread compute kernel** reading ~10 spawn uniforms (slot, pos, vel, quat, shape, relDensity, temperature, invMass, invInertia) and writing exactly that slot. **Never `writeBuffer`/needsUpdate the body attribute from CPU** — the CPU-side array is stale the moment the GPU integrates, and uploading it clobbers every other body's state (Pitfall 6). Slot policy: first inactive slot, else recycle the oldest (ring counter on CPU). `activeBodyCount` (CPU-known high-water mark) is a uniform AND a CPU flag: when 0, main.ts skips all three coupling dispatches entirely — idle cost is exactly zero and Phase 2's measured budget is untouched (Pitfall 7).

### Pattern 3: Sampled-solid coupling — the concrete two-way mechanism

**Per substep, three new passes threaded into the existing chain:**

```
clearGrid → p2g1 → solidScatter → p2g2 → updateGrid → thermalKernel
          → solidGather → g2p (+ body pushout) → rigidIntegrate
```

Ordering rationale: solidScatter must precede p2g2 so the EOS density read sees body mass (that is the displacement-pressure mechanism); solidGather must follow updateGrid (it reads the post-BC mixed velocities and post-thermal temps, so it sits after thermalKernel, before or parallel to g2p); rigidIntegrate consumes the bins last and clears them.

**solidScatter** (dispatch MAX_BODIES × SAMPLES_PER_BODY = 8 × 4096 = 32k threads; early-Return for inactive bodies and out-of-shape samples):
- Thread → (body b, sample i). Sample i indexes a fixed 16³ lattice over the body's local AABB (derived from shapeType/shapeParams). Local point p_l; if `sdfLocal(p_l) ≥ 0` → Return (sphere keeps ~52% of lattice ≈ 2100 live samples).
- Sample mass `m_s = relDensity · restDensity · V_aabb_cells / 4096` (V in grid-cell units) — so Σm_s ≈ relDensity·restDensity·V_body: density-consistent with the fluid (fluid mass per cell at rest = restDensity).
- World point x = pos + rotate(q, p_l); sample velocity in grid units: `v_s = v_body + ω × ((x − pos)·GRID_SIZE)`.
- Scatter into the existing cellBuffer atomics with the existing `bsplineWeights`/`encodeFixedPoint`: `mass += w·m_s`, `x/y/z += w·m_s·v_s`, **`temp += w·m_s·T_body`**. The temp scatter is NOT optional: once body mass is in the mass channel, updateGrid's `tCell = tempSum/mass` would read spuriously cold near any body unless the body contributes its own temperature-mass (this is also the HEAT-04 mechanism — Pattern 5).

**updateGrid: zero changes.** Its mass normalization IS the coupling: node velocity becomes the mass-weighted average of fluid and body momentum — the momentum-conserving, density-ratio-stable exchange (Robinson-Mosher-style solid-fluid mixing; the real-time simplification of CPIC's grid-side compatibility). Wall BCs apply to mixed nodes too, which is correct: a body pressed against the wall transfers momentum to the wall.

**solidGather** (same 32k dispatch): per live sample, gather the mixed grid velocity ṽ and post-thermal temperature T̃ with the 3×3×3 B-spline stencil (same code as g2p's gather), then accumulate into body b's bins:
- `impulse += m_s·(ṽ − v_s)` (fixed-point atomicAdd)
- `angImp += ((x − pos)·GRID_SIZE) × m_s·(ṽ − v_s)`
- `heat += m_s·(T̃ − T_body)`
- `submergedMass += m_s` if the sample's cell had fluid mass before scatter — approximated well by gathered total mass exceeding ~1.5× the body's own contribution; simplest correct-enough test: gathered mass at the sample > m_s·1.5 (knob).

This is the exact reaction to what scatter deposited: total momentum is conserved through the shared node, same substep, by construction — PITFALLS #8's first commandment. Emergent behaviors, none hand-coded: **splash** (body momentum floods cells, fluid gathers it), **drag/no-slip** (mixing pulls both toward the average — physically justified in viscous oil), **displacement** (body mass ↑ density → EOS pressure pushes fluid out), **buoyancy/float/sink** (hydrostatic pressure gradient of the resting fluid delivers net upward momentum to submerged samples ∝ displaced volume; gravity on the body ∝ relDensity·V; the sign of the difference is Archimedes), **bobbing** (inertia + restoring buoyancy + emergent drag).

**rigidIntegrate** (1 workgroup, MAX_BODIES threads): per active body — decode bins; `v += impulse·invMass`; `v += gravity·dt` (GRAVITY = −96 grid-units/s², same constant as particles); optional reserve drag `v ·= 1 − kBodyDrag·dt` (default 0 — the mixing already is drag; the knob is the PITFALLS #8-sanctioned stability reserve); `ω += (R·diag(invI_l)·Rᵀ)·angImp` (gyroscopic term deliberately dropped — standard real-time simplification, removes an energy-injection vector); integrate `pos += (v/GRID_SIZE)·dt`; quaternion `q = normalize(q + 0.5·dt·qMul(vec4(ω,0), q))`; **body speed clamp** at throwSpeedClamp (Pitfall 5); basin contact (rounded-box SDF at bounding-sphere, project + reflect with restitution ~0.15); body-body bounding-sphere pushout from start-of-kernel poses; `T_body += heat·kBodyHeatRate·invMass·dt`... then `atomicStore` all bins to 0. Also `atomicMax` the body speed into the diag buffer (settle evidence).

**g2p addition — particle-vs-body pushout** (the penetration guard): after the existing wall handling, loop active bodies (bounding-sphere early-out on `distance(particlePos, bodyPos) < boundRadius + margin`), and apply the same predictive velocity-correction pattern as `clampToRoundedBox`: if the predicted position lands at `sdf < 0`, add `(projected − predicted)` to the velocity (projection along the analytic SDF gradient). **Velocity correction, never position teleport** — teleporting creates energy (PITFALLS #9). This runs before the CFL clamp, so pushout velocities are bounded like everything else.

### Pattern 4: Analytic SDFs — shared TSL helpers (this phase: sphere + box)

One new module (`src/sim/sdf.ts`) exporting TSL `Fn` helpers used by solidScatter (sample rejection), g2p (pushout), and later phases (Phase 4 builder): the canonical Quilez formulas in the body's local frame —

- sphere: `length(p) − r`
- box: `q = abs(p) − b; length(max(q,0)) + min(max(q.x,max(q.y,q.z)), 0)`
- capsule (y-axis): `length(p − vec3(0, clamp(p.y,−h,h), 0)) − r` — documented now, needed Phase 4
- cylinder: `d = vec2(length(p.xz) − r, abs(p.y) − h); min(max(d.x,d.y),0) + length(max(d,0))` — documented now, needed Phase 4

Gradients for pushout: analytic for sphere (`normalize(p)`) and box (component-wise sign of the dominant q); capsule/cylinder analogous. World→local: `p_l = rotateInv(q, x_world − pos)`; rotateInv = rotate by conjugate.

**Minimum viable roster to prove coupling (Q2 answer): sphere first, box second.** The sphere exercises the full mechanism (splash, float/sink, drag, cool zone) with the cheapest SDF and rotation-invariant settling; the box is required in-phase because torque/tumbling is invisible on a sphere and OBJ-05's "angle" scaling reads best on a non-round body. Capsule/cylinder are Phase 4 (builder) — the mechanism is shape-agnostic once two shapes work.

### Pattern 5: HEAT-04 — cold body → cool zone → convected away (rides existing machinery)

No thermalKernel changes required. The chain: body scatters `m_s·T_body` into the temp channel (Pattern 3) → cells sharing body mass read a mass-weighted mixed temperature → a frozen body (T_body = 0) drags nearby tCell toward 0 → (a) the existing FLIP temperature gather cools nearby fluid particles, (b) the existing Boussinesq term gives those cells less lift than their hot surroundings → relative downwelling = **descending cold plume**, carried and mixed by the existing convection — exactly the "cold ingot test" PITFALLS #14 prescribed. The body warms via the heat bin (Pattern 3) at rate kBodyHeatRate (GUI knob); a frozen preset uses low kBodyHeatRate (thermal mass) so the cool zone persists visibly.

Temperature stays in normalized [0,1]; ambient = 0 = 20 °C. "Frozen" = T_body = 0 in a hot basin — a strong relative cold zone without touching the [0,1.05] particle clamp or making buoyancy signs weird (a T=0 zone in a T≈0.87 basin already sinks relatively; no negative temperatures needed).

Evidence path for UAT: temp slice view (HEAT-05, exists) shows the cool halo + descending plume around an inserted frozen sphere; diag meanT dips on insertion; particle-T color mode shows the cold wake being advected.

### Pattern 6: Aim-and-throw UI (OBJ-01) + trajectory preview (OBJ-02)

**Mode split:** `keydown`/`keyup` listeners on Shift toggle `controls.enabled = false/true` (OrbitControls binds its own pointer handlers on the same domElement; disabling it while Shift is held is the clean, verified-simple arbitration — no event-capture tricks). Pointer events for aiming attach permanently and no-op unless Shift was down at pointerdown; a pointer capture (`setPointerCapture`) keeps the drag alive if Shift is released mid-drag.

**Aiming model (deterministic drag→velocity, NOT flick-fit):** OBJ-02 requires a preview arc *while aiming*, which forces velocity to be a pure function of the current drag state (a release-time flick-velocity fit — PITFALLS' suggestion for a different UX — cannot be previewed; the requirements chose aim+preview). Recommended mapping (discretion on feel, structure is load-bearing):
- Launch origin: fixed height above the basin on the camera's side — `origin = basinCenter + normalize(cameraXZ − basinCenterXZ)·0.55` with y ≈ 0.75 (above the rim, inside the frustum at all orbit angles).
- Slingshot drag: screen-space drag vector (down/back = pull) maps to velocity `v = k·(−dx·camRight + −dy·(camUp·cosθ + camForward·sinθ))` with elevation blend θ ≈ 45° and k tuned so a full-screen drag ≈ throwSpeedClamp. Drag length = speed, drag direction = azimuth/elevation — "velocity and angle" both controlled by one gesture.
- All CPU-side; on pointermove update the preview; on pointerup fire the spawn kernel with (origin, v).

**Preview arc:** pure projectile math in world units — `p(t) = p0 + (v/GRID_SIZE)·t + ½·g_w·t²` with `g_w = GRAVITY/GRID_SIZE = −1.5` normalized-units/s². ~32 samples into a `THREE.Line` (or fat-line if taste demands), terminated at the oil plane (y ≈ 0.30, the settled comHeight ≈ 0.042·... use the known rest surface ≈ 0.30 basin-interior height — read from a constant, not a readback) or basin walls. Preview must use the SAME gravity constant and unit conversion the integrate kernel uses, or the arc will lie (Pitfall 2). In-air body flight is pure `v += g·dt` in rigidIntegrate — matching the parabola by construction until oil contact.

**Bodies and pause:** rigidIntegrate only runs inside granted fixed steps, so pause freezes bodies and mid-air throws exactly like the fluid (SIM-04/05 hold for free); aiming/preview still works while paused (CPU-side), and the throw lands when time resumes — correct behavior, note it in UAT.

### Pattern 7: Body rendering — GPU transform, sceneRT inclusion

Body meshes never read back their transforms. One instanced mesh per shape type (`InstancedBufferGeometry`, instanceCount = MAX_BODIES) with a `MeshStandardNodeMaterial` whose `positionNode = rotateByQuat(positionGeometry · shapeScale, q) + bodyPos·worldScale` reading the body buffer at `instanceIndex` — the exact particleView pattern, plus quaternion rotation (Code Examples). Inactive bodies scale to 0 (same hide trick as the velocity arrows' mass gating). `frustumCulled = false` (Phase 1 Pitfall 5 carries over).

**Critical placement:** body meshes join the main scene, which `fluidSurface.render` already draws into **sceneRT** (color + DepthTexture) — so submerged bodies are automatically refracted through the oil, and surface-piercing bodies correctly occlude the fluid via the existing scene-depth composite test. Zero SSF pipeline changes. (Carry-forward note from 02-04: the basin interior is dark; body materials should be light/saturated so refraction reads well.)

### Anti-Patterns to Avoid

- **Hard velocity-BC override as the primary coupling** — the light-floater oscillator; see Pattern 3 rationale. (Documented stiffening fallback only.)
- **Explicit buoyancy force on the body** (Archimedes hand-coded from submerged fraction) — double-counts what the pressure gradient already delivers, and binary/multi-sample submerged-fraction buoyancy is the PITFALLS #8 jitter machine. Buoyancy is emergent here; if float depth looks wrong, tune relDensity/EOS, don't add forces.
- **CPU mirror of body state** ("just keep positions in JS for the UI") — forces per-frame readback or divergence; every consumer (rendering, preview? no — preview precedes spawn; UI shows counts only) reads the GPU buffer or CPU-known spawn params.
- **Position teleports for penetration resolution** (particles out of bodies or bodies out of walls) — energy injection; velocity-projected corrections only.
- **Restitution on the fluid coupling** — bounce belongs to rigid contacts (basin, body-body) only; the fluid exchange is inelastic mixing.
- **Tuning coupling knobs against an unsettled fluid** — every settle/energy measurement starts from a rest-soaked fluid state (PITFALLS #15 phase-gate discipline).

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Scatter/gather stencils | New neighborhood code for solids | Existing `bsplineWeights` + `cellPtrOf` + `encodeFixedPoint` verbatim | Soak-proven, overflow-audited machinery; solids are just more particles to it |
| Basin contact for bodies | New wall collision solver | Existing `clampToRoundedBox` math at the body bounding sphere | Same geometry, same invariants (wall band [2,62]), ~20 lines |
| SDF formulas | Derived-from-scratch distance functions | Quilez canonical primitives (sphere/box/capsule/cylinder) | Industry-standard, exact, cheap; gradient formulas standard too |
| Quaternion/inertia math | A math library or wgslFn port | ~30 lines of TSL Fn helpers (Code Examples) | vec4 arithmetic + cross; TSL proven on heavier code in Phases 1–2 |
| Rigid-body engine | Rapier (this phase) | GPU integrate kernel per Pattern 1 | Trigger-gated; bridge > integrator in code and adds latency at the judged moments |
| Deterministic spawn/reset | CPU buffer re-uploads | Spawn kernel + initKernel pattern | Phase 1's established GPU-resident state discipline |
| Settle evidence | Eyeball judgment | Diag extension (maxBodyV, submergedMass ratio) + existing [diag] stream | Phase 1 Pattern 7 made SIM-03 objective; same trick makes OBJ-06 objective |

**Key insight:** the coupling that has no reference implementation is, on this codebase, a recombination of five already-verified mechanisms (struct atomics scatter, B-spline gather, SDF wall handling, deterministic spawn kernels, tiny diag readback) plus ~150 lines of standard rigid-body math. The genuinely new risk is tuning, not machinery — so every constant lands as a GUI knob and the exit gate is behavioral.

## Common Pitfalls

### Pitfall 1: Energy injection / perpetual bob (the exit-gate killer)
**What goes wrong:** The floater never settles — bob amplitude holds or grows; or the fluid around an immersed body churns forever.
**Why it happens:** Asymmetric exchange (impulse applied to one side without the equal-opposite), delayed feedback, binary submerged flags, or teleport corrections.
**How to avoid:** All four mitigations are structural in Pattern 3: same-substep equal-opposite exchange through shared nodes; 1-substep max coupling latency (GPU-resident); ~2000-sample continuous coverage (no binary anything); velocity-projected corrections only. Plus the kBodyDrag reserve knob at 0 default.
**Warning signs:** maxBodyV floor above ~2× the fluid rest noise floor (12.94 gu/s at 262k); bob amplitude not decaying over 30 s; [diag] maxV elevated at "rest" with a body floating.
**Escalation:** Pattern 1's trigger protocol — 1 day of tuning, then Rapier fallback decision.

### Pitfall 2: Unit mixing across body/fluid conventions (the classic bug source)
**What goes wrong:** Body velocities in normalized units meet particle velocities in grid units; ω against normalized lever arms; preview gravity ≠ integrator gravity — throws land off the arc, buoyancy magnitudes are 64× off, drag is invisible or explosive.
**How to avoid:** One convention, stated in code comments at every interface: **positions normalized [0,1]; ALL velocities grid-units/s; lever arms in grid units (r = (x−pos)·GRID_SIZE); ω in rad/s against grid-unit arms; gravity −96 grid-units/s² everywhere; divide by GRID_SIZE exactly once, at position advection** — identical to the particle convention. The preview arc uses the same constants divided the same way.
**Warning signs:** arc and actual flight diverge; splash absurdly small/large for the visible speed.

### Pitfall 3: Fixed-point overflow in the body bins (Phase 1's bug, coupling edition)
**What goes wrong:** ~2000 samples × worst per-sample impulse overflow an i32 bin during a hard splash → body impulse flips sign → violent kick, exactly like the plan 01-04 CFL-pinned rest state.
**How to avoid:** Do the arithmetic in a named-constant comment, Phase 1 style. Worst per-sample impulse ≈ m_s·Δv ≈ 1.6·48 ≈ 77; Σ over 2100 samples ≈ 1.6e5. `BODY_IMPULSE_SCALE = 1e3` → 1.6e8, 13× headroom. Torque adds lever arms ≤ ~8 grid units → `BODY_TORQUE_SCALE = 1e2` → 1.3e8, similar headroom. Heat and submergedMass are smaller. Verify with the determinism spot-check (integer atomics keep runs bit-identical; divergence = overflow).
**Warning signs:** run-to-run divergence after throws; single-frame body velocity spikes during the biggest splashes.

### Pitfall 4: Fast body outruns the coupling (tunneling / no-splash flick)
**What goes wrong:** At high throw speed the body crosses cells faster than the exchange can respond — weak splash on the hardest flick (inverted scaling!), fluid left inside the body's path, or the body reaches the floor unslowed.
**How to avoid:** `throwSpeedClamp` default ≈ 90 grid-units/s (1.5 cells/substep — the body still overlaps its previous footprint each substep at sphere radius ≥ 2.5 cells), exposed as a knob and derived-from-geometry in a comment, not vibes (PITFALLS #9). Note: fluid velocities imparted saturate at the CFL cap (24 gu/s) regardless — splash speed physically saturates; splash MASS keeps scaling with body speed/mass via the momentum budget. If UAT wants more violence, raising cflFactor is a deliberate, soak-re-verified decision — never a casual knob turn.
**Warning signs:** hard flick splashes smaller than medium throw; particles visible inside a body; body "skips" through the oil.

### Pitfall 5: Spawn/reset clobbering GPU state
**What goes wrong:** CPU `writeBuffer` of the whole body attribute on spawn resets every in-flight body; or Reset leaves stale bodies floating in fresh oil.
**How to avoid:** Spawn kernel writes one slot (Pattern 2). Reset: a clearBodies kernel (or the spawn kernel with active=0 for all slots) runs alongside initKernel in `timeControl.reset`; bins cleared too.
**Warning signs:** thrown object teleports when a second object spawns.

### Pitfall 6: Idle regression of the Phase 2 budget
**What goes wrong:** Coupling passes dispatch every substep with zero bodies; g2p pays 8 SDF tests per particle forever — Phase 2's 10.29 ms worst step quietly becomes 11.5 ms with nothing in the oil.
**How to avoid:** `activeBodyCount === 0` → main.ts skips solidScatter/solidGather/rigidIntegrate dispatches entirely (CPU branch — main.ts is already the sole compute caller); g2p's pushout loop iterates `activeBodyCount` (uniform-bounded loop), and each body check starts with a bounding-sphere early-out. Verify: idle sim-ms with the phase's build == Phase 2 baseline (regression check in the plan).
**Warning signs:** [diag]/HUD sim-ms up vs 02-04 numbers with an empty basin.

### Pitfall 7: Body invisible or wrong under the SSF surface
**What goes wrong:** Bodies render only in particle mode, or float above the visual oil (added to the screen pass, not the scene) — refraction/occlusion never sees them.
**How to avoid:** Body meshes live in the main scene → sceneRT (Pattern 7). Verify with a paused half-submerged body: the submerged half must appear refracted/tinted through the oil, the emerged half sharp, at multiple orbit angles.
**Warning signs:** body pops when crossing the surface; body looks pasted on top of the oil.

### Pitfall 8: Aim mode fighting OrbitControls
**What goes wrong:** Shift-drag both aims and orbits (double-handling), or releasing Shift mid-drag drops the throw and jerks the camera.
**How to avoid:** Pattern 6's arbitration: Shift keydown disables controls; pointer capture holds the aim drag to pointerup regardless of Shift state; keyup with no active drag just re-enables. Test the four combinations (plain drag, shift drag, shift-release-mid-drag, shift-press-mid-orbit) explicitly in UAT.

### Pitfall 9: Boussinesq lift leaking into body-laden cells (watch item, not a blocker)
**What goes wrong:** The updateGrid buoyancy term `vy += buoyancy·tCell·dt` applies to mixed cells too, so a warm body's samples gather a small spurious thermal lift.
**Why it's tolerable:** magnitude ≤ buoyancy(40)·T ≤ ~0.4 gu/s per substep vs gravity 96 — second-order next to real buoyancy/drag, and a cold body (the HEAT-04 case) has tCell ≈ 0.
**If it ever matters:** scatter body mass into a 6th atomic channel (solidMass) and gate the lift by fluid fraction — a known, bounded fix; do not pre-build it.

## Code Examples

All TSL sketches compose APIs already used in the verified Phase 1/2 kernels (`cross`/`normalize` proven in velocityView's calcLookAtMatrix port; struct atomics/Loop/toVar throughout mlsMpmSimulator.ts).

### Quaternion helpers (plain TSL, ~20 lines — Q1 answer: no wgslFn needed)
```typescript
// rotate vector v by unit quaternion q (xyzw): v + 2·cross(q.xyz, cross(q.xyz, v) + q.w·v)
const rotateByQuat = /*@__PURE__*/ (q: TslNode, v: TslNode) =>
  v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));
const quatConjugate = (q: TslNode) => vec4(q.xyz.negate(), q.w);
// Hamilton product a·b
const qMul = (a: TslNode, b: TslNode) =>
  vec4(
    a.xyz.mul(b.w).add(b.xyz.mul(a.w)).add(cross(a.xyz, b.xyz)),
    a.w.mul(b.w).sub(a.xyz.dot(b.xyz)),
  );
// integrate: q' = normalize(q + 0.5·dt·(ω,0)·q)   [ω world-frame]
const qNew = normalize(q.add(qMul(vec4(omega, 0), q).mul(dt).mul(0.5)));
// world inverse inertia: I_w⁻¹ = R·diag(invI_l)·Rᵀ, R built from q (standard 9-term mat3)
```

### solidScatter core (reuses the existing scatter verbatim)
```typescript
// thread → (body, sample): bodyIdx = instanceIndex / 4096, s = instanceIndex % 4096
// lattice: 16×16×16 over the local AABB from shapeParams
If(body.get('active').equal(int(0)), () => Return());
const pLocal = aabbMin.add(vec3(si, sj, sk).add(0.5).mul(aabbSize.div(16)));
If(sdfLocal(shapeType, shapeParams, pLocal).greaterThanEqual(0), () => Return());
const xWorld = body.get('position').add(rotateByQuat(body.get('quaternion'), pLocal));
const rGrid = xWorld.sub(body.get('position')).mul(GRID_SIZE);
const vSample = body.get('velocity').add(cross(body.get('omega'), rGrid)); // grid-units/s
// then EXACTLY p2g1's 3×3×3 loop, scattering:
//   mass += w·mS   x/y/z += w·mS·vSample   temp += w·mS·bodyT
```

### solidGather + bins (the reaction, same stencil)
```typescript
// same thread mapping and 3×3×3 gather as g2p (reads cellBufferFloat + gridTempNew):
const dv = gatheredV.sub(vSample);                       // mixed minus body-at-point
atomicAdd(bins.get('impulseX'), int(dv.x.mul(mS).mul(BODY_IMPULSE_SCALE)));  // ·Y·Z
const ang = cross(rGrid, dv.mul(mS));
atomicAdd(bins.get('angImpX'), int(ang.x.mul(BODY_TORQUE_SCALE)));           // ·Y·Z
atomicAdd(bins.get('heat'), int(gatheredT.sub(bodyT).mul(mS).mul(BODY_HEAT_SCALE)));
```

### g2p body pushout (mirrors the wall handling — velocity projection, never teleport)
```typescript
// after wall spring, before the CFL clamp; loop i < activeBodyCountUniform
const toBody = particlePosition.sub(body.get('position'));
If(toBody.length().lessThan(boundRadius.add(margin)), () => {       // early-out
  const pLocal = rotateByQuat(quatConjugate(body.get('quaternion')), toBody);
  const d = sdfLocal(shapeType, shapeParams, pLocal);
  If(d.lessThan(0), () => {
    const nWorld = rotateByQuat(body.get('quaternion'), sdfGradLocal(...));
    particleVelocity.addAssign(nWorld.mul(d.negate()).mul(GRID_SIZE).mul(pushStiffness));
  });
});
```

### Spawn kernel (1 thread, uniforms in — never CPU uploads)
```typescript
this.spawnKernel = Fn(() => {
  If(instanceIndex.greaterThanEqual(uint(1)), () => Return());
  const b = bodyBuffer.element(this.spawnSlotUniform);
  b.get('position').assign(this.spawnPosUniform);
  b.get('velocity').assign(this.spawnVelUniform);      // grid-units/s
  b.get('quaternion').assign(vec4(0, 0, 0, 1));
  b.get('omega').assign(this.spawnOmegaUniform);
  b.get('invMass').assign(this.spawnInvMassUniform);   // CPU: 1/(relDensity·restDensity·V)
  // ... shapeType/shapeParams/relDensity/temperature/active=1, zero this slot's bins
})().compute(1, [1, 1, 1]).setName('spawnKernel');
```

### Trajectory preview (CPU, must match integrator constants)
```typescript
const G_WORLD = GRAVITY / GRID_SIZE;                    // −1.5 normalized-units/s²
for (let i = 0; i < 32; i++) {
  const t = i * 0.06;
  pts[i].copy(origin).addScaledVector(vWorld, t);       // vWorld = vGrid / GRID_SIZE
  pts[i].y += 0.5 * G_WORLD * t * t;
  if (pts[i].y < OIL_SURFACE_Y) { trimTo(i); break; }
}
line.geometry.setFromPoints(pts);
```

## Performance Budget Analysis (Q7 — against 02-04's measured numbers)

Baseline (02-04-SUMMARY): worst single sim step **10.29 ms** vs the 13.33 ms bound → ~3.0 ms sim headroom; 75 fps (13.33 ms cadence) held through hot worst-case slosh in surface mode; perf gates use rAF frame-delta ground truth (pass-sum timestamps overcount on Apple TBDR — carry that discipline forward).

| Addition | Basis | Worst estimate (8 bodies) | Typical (1–2 bodies) |
|---|---|---|---|
| solidScatter (32k threads, 27-cell scatter, 5 atomics) | ≈ p2g1 at 32k particles (Phase 1: full chain ≈ 1.4 ms/32k; p2g1 ≈ ⅓) | +0.5 ms | +0.1 ms |
| solidGather (32k threads, 27-cell gather + 8 atomics) | ≈ g2p-class at 32k | +0.5 ms | +0.1 ms |
| rigidIntegrate (8 threads) | negligible | +0.02 ms | +0.02 ms |
| g2p pushout (262k × activeBodies SDF, sphere early-out) | branch + few ops; early-out rejects ~95% | +0.3–0.6 ms | +0.1–0.2 ms |
| Spawn kernel (on throw only) | 1 thread | ~0 | ~0 |
| **Sim total** | | **≈ 11.6–11.9 ms ≤ 13.33 bound** | **≈ 10.6–10.7 ms** |

Render additions: body instanced meshes (few hundred tris) + preview Line ≈ noise; sceneRT already renders the basin scene every surface frame.

**Idle (zero bodies) must be exactly the Phase 2 baseline** — enforced by the CPU dispatch skip (Pitfall 6) and verified as a regression check.

**Tuning ladder if measurement busts the bound** (in order, before ever touching particle count): (1) SAMPLES_PER_BODY 4096 → 2048 (12³=1728-class lattice), (2) MAX_BODIES 8 → 4, (3) pushout margin/early-out tightening, (4) gather stencil for solids 3×3×3 → trilinear 2×2×2 (samples are sub-cell; quality loss minor). Count reduction requires explicit justification against BUDGET.md, as in Phase 2.

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| One-way mouse force fields (official r185 example, flow — verified this session) | Two-way sampled-solid momentum exchange through the MPM grid | This phase (no browser precedent) | The genuinely novel deliverable; splash/float/sink/bob become emergent |
| CPU physics engine + per-frame readback for coupling | GPU-resident 6-DOF integrate kernel in the substep loop | Locked at roadmap, resolved concretely here | Zero readback, 1-substep coupling latency, ~150 lines |
| Hard grid velocity BCs for solids (classic MPM demos) | Mass-weighted mixing via solid samples (CPIC-lineage, Robinson-Mosher-style exchange) | Hu et al. 2018 → taichi_mpm practice | Density-ratio-stable floaters; no node in/out flicker |
| Binary submerged-flag buoyancy | Emergent buoyancy from EOS pressure + displaced sample mass | — | No hand-coded Archimedes; float depth is physics, and submergedMass/bodyMass ≈ relDensity is checkable |

**Deprecated/outdated for this phase:** installing `@dimforge/rapier3d-compat` up front (trigger-gated fallback only); flick-velocity-fit throw input (incompatible with the locked preview-arc requirement).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Mass-weighted sampled coupling settles floaters without residual jitter at the phase's density range (0.3–3×) | Pattern 3 / Pitfall 1 | The phase's core risk. Mitigations: kBodyDrag reserve knob, contact damping; escalation: Pattern 1 trigger protocol → Rapier fallback |
| A2 | 4096-lattice sampling (~2100 live samples for a sphere) resolves coupling smoothly at 3–6-cell body radii | Pattern 3 | Bump lattice to 20³ for one body A/B; costs scale linearly and budget shows slack at low body counts |
| A3 | Per-pass cost estimates (+1.3–1.6 ms worst) hold on M3 Max | Perf analysis | Measured in-phase with existing CPT machinery; ladder steps 1–4 recover without touching the fluid |
| A4 | Emergent buoyancy magnitude (EOS hydrostatic gradient) produces visually correct float depths without an explicit term | Pattern 3 | submergedMass/bodyMass diag makes it measurable; EOS stiffness is NOT retunable (stability-locked), so if depth is off, relDensity presets absorb it |
| A5 | Spurious Boussinesq lift on body-laden cells is negligible | Pitfall 9 | Bounded fix documented (solidMass channel + fluid-fraction gate); not pre-built |
| A6 | Shift-key + controls.enabled arbitration is glitch-free across browsers | Pattern 6 | Fallback: dedicated throw-mode GUI toggle (requirement says modifier key; toggle is the degraded option requiring sign-off) |
| A7 | quaternion/inertia math in plain TSL compiles and runs on both Dawn and WebKit WGSL | Code Examples | wgslFn escape hatch pre-authorized; math is branch-free vec4 ops, lower-risk than the Loop-heavy filter TSL that already passed Safari |
| A8 | 1-step-stale body-body contacts (reads at kernel start) don't visibly misbehave at ≤8 slow bodies | Pattern 1 | Upgrade path: two-pass contact (compute pushouts into bins, apply next kernel) — ~half a day |

## Open Questions (RESOLVED — each carries a Recommendation implemented by a plan task; see plan cross-refs below)

1. **Coupling stiffness at hard entry: is mixing alone crisp enough for the biggest splashes?**
   - What we know: mixing transfers the full momentum budget; imparted fluid speed saturates at the CFL cap; Splash-class visuals come from mass, not speed.
   - What's unclear: whether a fast box entry reads as "slappy" enough without a hard-BC stiffening term.
   - Recommendation: ship mixing-only; if UAT wants sharper entry, A/B the documented hard-BC fallback on entry frames only (body speed > threshold) — a bounded experiment, not a redesign.
2. **Aim-mapping feel constants (k, elevation blend, origin height)** — pure UAT tuning; expose all three as Debug knobs, tune live, record in the parameter manifest.
3. **kBodyHeatRate defaults for the frozen preset** — how long should the cool zone persist? Behavioral gate ("cool halo + descending plume visible in slice view, then mixed away") not a constant; knob + UAT.
4. **Exact settle pass thresholds** — mirror Phase 1's method: record the body-speed noise floor empirically on day one of settle testing (gently placed floater, 30 s), gate at ≤2× floor, log alongside the existing [diag] stream.

## Environment Availability

No new external dependencies. Phase 1/2 verified and still required: Node 22, npm, Chrome (CDP-drivable for live UAT), Safari 26.5 (safaridriver / pumped-frame fallback from 02-04), M3 Max, Vite dev server. No installs this phase.

## Security Domain

Same posture as Phases 1–2 (static local page — ASVS auth/session/input categories N/A; the domain is long-running-GPU-page robustness):

| Concern | STRIDE | Mitigation |
|---------|--------|-----------|
| Unbounded body spawning (throw spam) | DoS (memory/perf) | MAX_BODIES = 8 hard cap with slot recycling; buffers pre-allocated; spawn is O(1) |
| Body-bin fixed-point overflow → sign-flip kick | Integrity | Documented scale arithmetic (Pitfall 3) + determinism spot-check + diag maxBodyV |
| NaN from quaternion drift (zero-length normalize) | Integrity | q initialized unit; normalize each step; degenerate-ω guard (`normalize(q + …)` of a finite sum); diag NaN checksum extended to body buffer |
| New kernels vs Metal watchdog | DoS | All dispatches bounded (32k × 27-cell loops — smaller than existing p2g passes) |
| Coupling passes when idle | Perf regression | activeBodyCount CPU skip; idle == Phase 2 baseline as a tracked check |

## Sources

### Primary (HIGH confidence — fetched/read this session)
- Phase 1/2 codebase read in full: `src/sim/mlsMpmSimulator.ts` (all integration points: kernel chain, bsplineWeights, encode/decode, cellPtrOf, clampToRoundedBox, diag machinery, thermal channels), `src/main.ts` (frame loop, sceneRT flow, dispatch ownership, UAT probes), `src/controls/timeControl.ts` (fixed-step grants)
- three.js r185 `examples/webgpu_compute_particles_fluid.html` (fetched) — confirms interaction is a **one-way mouse-ray force in g2p** (`cross(rayDir, p−rayOrigin)` falloff force), no solid, no reaction; gravity and rounded-box handling as ported
- holtsetio/flow `src/mls-mpm/mlsMpmSimulator.js` (fetched) — same finding: one-way pointer force field in g2p; no rigid coupling exists in the reference lineage
- `.planning/phases/01-fluid-foundation/BUDGET.md` + `.planning/phases/02-oil-surface-thermal/02-04-SUMMARY.md` — measured budgets, noise floors, overflow post-mortem, rAF-ground-truth perf discipline

### Secondary (MEDIUM confidence — existence verified via search this session; details from training)
- [Hu et al., "A Moving Least Squares MPM with Displacement Discontinuity and Two-Way Rigid Body Coupling," SIGGRAPH 2018](https://dl.acm.org/doi/10.1145/3197517.3201293) + [taichi_mpm](https://github.com/yuanming-hu/taichi_mpm) — canonical MLS-MPM two-way rigid coupling (CPIC); the sampled-solid scheme here is its established real-time simplification
- [Robinson-Mosher et al., "Two-way coupling of fluids to rigid and deformable solids and shells" (SIGGRAPH 2008)](https://www.researchgate.net/publication/220183699_Two-way_coupling_of_fluids_to_rigid_and_deformable_solids_and_shells) — mass-weighted solid-fluid momentum mixing at grid nodes: the stability argument for Pattern 3
- Project research docs (ARCHITECTURE.md Pattern 3 + p2gSolid staging, PITFALLS.md #8/#9/#10, SUMMARY.md Reconciled Tension 1) — the locked coupling bus and trigger

### Tertiary (LOW confidence — flagged as knobs or standard math)
- Quilez SDF primitive formulas, rigid-body inertia tensors, quaternion integration — canonical math [ASSUMED: standard, verifiable against any reference]; restitution/drag/heat-rate defaults — pure tunables landing as GUI knobs verified in UAT

## Metadata

**Confidence breakdown:**
- Integrator decision (GPU vs Rapier): HIGH — resolved on the trigger's own terms with codebase-measured evidence; escalation path preserved
- Coupling mechanism design + TSL expressibility: HIGH — recombination of five soak-proven mechanisms; all ops verified available
- Coupling stability at floater densities: MEDIUM — no reference exists anywhere; made safe by structural mitigations, objective settle gates, and the Rapier escalation valve
- Perf fit: MEDIUM-HIGH — estimates scale from Phase 1's measured per-pass costs; measured in-phase with existing machinery
- Aim UI: HIGH structure / discretionary feel

**Research date:** 2026-07-20
**Valid until:** ~2026-08-20 (three pinned; references static; re-verify only if the stack moves)

---

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| OBJ-01 | Modifier-key drag aims a throw (velocity + angle); plain drag orbits camera | Pattern 6: Shift keydown ↔ controls.enabled arbitration + pointer capture; slingshot drag→velocity mapping in camera basis; spawn kernel fires on release with (origin, v) in grid-units/s (Pitfall 8 covers the four interaction combinations) |
| OBJ-02 | Trajectory preview arc while aiming | Pattern 6 + Code Example: deterministic drag→velocity makes the arc previewable; CPU parabola with the SAME gravity/unit constants as rigidIntegrate (Pitfall 2); THREE.Line, ~32 segments, trimmed at the oil plane |
| OBJ-05 | Splash/waves scale with entry velocity, angle, mass (two-way) | Pattern 3: body momentum (m_s·v per sample) floods shared grid cells — splash mass scales with speed × relDensity by construction; angle changes the momentum direction and footprint; throwSpeedClamp + CFL saturation caveat (Pitfall 4); UAT A/B: gentle-lower vs hard-flick, relDensity 0.5 vs 3 |
| OBJ-06 | Float/sink by density; continuous displacement/drag/bob; stable settle, no energy injection | Pattern 3: emergent buoyancy (EOS pressure on displaced sample mass), emergent drag (mass-weighted mixing), bob from inertia+restoring force; Pitfall 1's four structural anti-injection mitigations + kBodyDrag reserve; objective gates: maxBodyV decay to recorded floor, submergedMass/bodyMass ≈ relDensity at rest, KE decay after splash; Pattern 1 escalation if settle fails |
| HEAT-04 | Cold/frozen object creates a local cool zone that convection carries and mixes away | Pattern 5: body scatters m_s·T_body into the existing temp channel (mandatory for mass-normalization consistency) → cool halo → reduced Boussinesq lift → descending cold plume via existing convection; body warms through the heat bin (kBodyHeatRate knob); evidence via existing slice view + meanT diag (the PITFALLS #14 cold-ingot test) |
</phase_requirements>
