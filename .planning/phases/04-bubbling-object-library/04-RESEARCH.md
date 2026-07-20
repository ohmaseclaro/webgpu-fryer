# Phase 4: Bubbling & Object Library - Research

**Researched:** 2026-07-20
**Domain:** GPU secondary-particle systems (vapor bubbles) in an MLS-MPM WebGPU fluid; object property schema + parametric builder; GUI tier curation
**Confidence:** HIGH on the codebase-integration design (every mechanism reuses a proven, in-repo primitive); MEDIUM on tuning constants (emission rate, rise speed, pool cap — no reference implementation exists at this scale/unit system; these are live-UAT knobs by design); HIGH on the physical framing (verified against primary sources).

> **No CONTEXT.md exists for this phase.** No `/gsd-discuss-phase` was run. The locked decisions honored below come from `.planning/PROJECT.md`, `.planning/research/PITFALLS.md` #13, and the orchestrator's phase brief — all treated as locked. The `## Assumptions Log` at the end lists what still needs user confirmation.

## Summary

Phase 4 is the cheapest phase in the project by implementation cost and the most exposed by *design* risk. Every mechanism it needs already exists in the codebase and is soak-proven: fixed-point i32 atomics for pool allocation, `instancedArray` struct buffers, B-spline scatter/gather over 4096 solid samples per body, a free-surface test (`massAbove <= 0`), a zero-cost CPU-side idle path, and an instanced-mesh-reading-a-GPU-buffer render pattern (`bodyView`) that composites through the golden SSF surface with **zero SSF pipeline changes**. The bubble system is not new machinery — it is four small additions threaded into machinery that already runs.

The design risk is the opposite of the usual one: the temptation to build a bubble *subsystem* (emit pass + advect pass + sort + compact + a dedicated render pipeline) when the causal chain the project actually cares about (moisture → temperature-dependent vapor rate → bubbling location and vigor → fade as moisture depletes) fits inside kernels that are already dispatched. **Object bubbling needs zero new dispatches on the emission side**: `solidGather` already visits every solid sample of every live body, already computes the mixed local fluid temperature `tMixed` at that sample, and is already CPU-skipped when no bodies exist. Emission is a hash-gated branch inside it. Only one genuinely new compute pass is required — bubble advection over the pool — plus one tiny, conditionally-dispatched micro-bubble seeder.

The physical framing is verified, not assumed: cooking oil does not boil at frying temperature (fats break down at their smoke point, ~200–230 °C, far below their boiling point; you will essentially never see oil boil). The bubbling in a fryer is water in the food flashing to steam [CITED: thermoworks.com/blogs/thermoblog/oil-smoke-point-temps, cookistry.com]. This makes BUBL-01's "no stylized rolling boil" not an aesthetic preference to be honored grudgingly but *the physically correct behavior* — and it means the dominant BUBL-01 signal (convection shimmer) is **already shipped and evidenced** in the Phase 2 exit UAT (item (c): hot surface relief visibly reorganizing between frames, cold surface static). Micro-bubbles are a faint garnish on top of that, not the mechanism.

**Primary recommendation:** Add one `bubbleBuffer` (ring-allocated, capped pool, ~32 B/slot), emit object bubbles as a hash-gated branch inside the existing `solidGather` (deducting a per-body `bubblesEmitted` bin that `rigidIntegrate` converts into moisture depletion — making BUBL-03's fade *causally exact*, not a parallel decay), advect in one new small kernel that reads `cellBufferFloat` and pops where grid mass is zero (the same free-surface test `thermalKernel` uses), and render as an instanced icosahedron mesh added to the **main scene** — the `bodyView` pattern, which gets refraction and Beer-Lambert golden absorption through the existing composite for free. Split the pool into a small micro-bubble region and a large object region so shimmer can *structurally* never become a boil and eruption can never be starved by shimmer.

## Architectural Responsibility Map

Tiers here are the project's own layers (from `.planning/research/ARCHITECTURE.md`), not web tiers.

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Bubble pool storage + lifetime | Sim core (`mlsMpmSimulator.ts`) | — | Same buffer-ownership discipline as particles/bodies; ARCHITECTURE Anti-Pattern 4 (single allocation owner) |
| Object bubble nucleation (BUBL-02) | Sim core — inside existing `solidGather` | — | The pass already has world position, local `tMixed`, body moisture, and is already skipped at zero bodies |
| Moisture reserve + depletion (BUBL-03) | Sim core — `bodyBuffer` field + `rigidIntegrate` | — | Moisture is a per-body physical property; depletion is a bin decode, identical in shape to the existing `heat` bin |
| Micro-bubble shimmer (BUBL-01) | Sim core — new small conditional kernel | Render (the *dominant* signal is Phase 2's convection shimmer, already shipped) | Cell-sampling seeder is cheaper and more zero-cost-able than a branch in the 262k-cell `thermalKernel` |
| Bubble advection / rise / pop | Sim core — one new kernel | — | Reads `cellBufferFloat` + grid mass; one-way (writes nothing back) per PITFALLS #13 |
| Bubble rendering | Render — instanced mesh in the **main scene** | — | `bodyView` pattern: main-scene meshes are drawn into `sceneRT`, so the composite refracts + absorbs them for free (fluidSurface.ts L690-692, bodyView.ts L14-18) |
| Preset library + custom builder (OBJ-03/04) | UI (`panel.ts`) | Sim core (`spawnBody` already takes the full property set) | CPU-side data; `BodySpawnOptions` needs only `+moisture` |
| Two-tier panel curation (UI-02) | UI (`panel.ts`) | — | Pure GUI restructuring; zero sim impact |
| Reset / device-loss lifecycle | Orchestrator (`main.ts`) | Sim core (`clearBubbles`) | `resetAll` and the boot/dispose supervisor are the single owners |

## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| BUBL-01 | Clean hot oil shows convection shimmer and faint micro-bubbles only — no stylized rolling boil | Pattern 4 (micro-bubble seeder) + State of the Art (convection shimmer already evidenced in 02-04 UAT (c)); Pitfall 1 (the boil temptation); Pattern 6 (split pool = structural cap on shimmer) |
| BUBL-02 | Moist objects erupt vapor bubbles at a rate driven by moisture reserve and local oil temperature | Pattern 2 (emission inside `solidGather`, rate = f(moisture, local `tMixed`)); Code Example 2 |
| BUBL-03 | Bubbling from an object fades as moisture depletes | Pattern 3 (`bubblesEmitted` bin → exact conservation: depletion == emission); Pitfall 4 |
| OBJ-03 | Preset object library with tuned mass/density/size/shape/moisture/temperature, incl. floater, dense sinker, moist eruptor | Pattern 7 (preset schema table); `spawnBody` already computes mass/inertia analytically from shape+relDensity |
| OBJ-04 | Custom object from parametric primitives | Pattern 7 (builder is the same schema behind sliders); sphere+box already work end-to-end; capsule/cylinder pre-documented in `sdf.ts` L37-43 |
| UI-02 | Two-tier panel: physical controls up front, solver internals collapsed | Pattern 8 (concrete tier assignment for all ~30 existing knobs) |

## Standard Stack

**No new packages.** Every mechanism uses `three/webgpu` + `three/tsl` primitives already imported by `src/sim/mlsMpmSimulator.ts` and `src/render/bodyView.ts`.

| Primitive | Already used at | Reused for |
|-----------|-----------------|------------|
| `instancedArray(N, struct({...}))` | particleBuffer, bodyBuffer, binsBuffer, cellBuffer | `bubbleBuffer`, `bubbleCounterBuffer` |
| `atomicAdd` on an i32 channel | p2g1 scatter, coupling bins | Ring-pool slot allocation, `bubblesEmitted` count |
| `hash(instanceIndex)` | `initKernel` jitter (L478-484) | Stochastic nucleation gate |
| `uniform(x, 'int')` live knob | ~30 existing knobs | Frame seed, rate/lifetime/rise knobs |
| Instanced mesh with `positionNode` reading a GPU buffer | `bodyView.ts`, `particleView.ts` | `bubbleView.ts` |
| `select(alive.equal(1), size, 0)` hide-trick | `bodyView.ts` L39-43 | Dead-slot hiding |
| Free-surface test `massAbove <= 0` | `thermalKernel` L751-754 | Bubble pop at surface |
| CPU-side dispatch skip (`activeBodyCount > 0`) | `sim.step` L1589/1593, `main.ts` L551 | Bubble zero-cost idle path (with a grace timer — see Pattern 5) |

**Alternatives considered:**

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Secondary particles (LOCKED) | Two-phase oil/vapor solver | ~700:1 density ratio destroys pressure-solve conditioning; open research problem in real time. PITFALLS #13 — locked, do not revisit. |
| Ring allocator | Free-list with a compaction pass | Free-list adds a pass and a second counter to recycle exact dead slots. The ring's failure mode (overwriting a still-live bubble when the pool saturates) is *exactly* the documented cap behavior PITFALLS demands ("nucleation rate scales down as pool fills") and costs one `mod`. Take the ring. |
| Instanced icosahedron mesh in the main scene | Sprites injected into the SSF thickness pass as negative thickness | Physically appealing (a bubble shortens the optical path) but requires a second thickness pass with signed accumulation and risks the tuned 02-04 composite (`sigmaGold`, in-scatter term, `refractionStrength`). Rejected — the free path already gives correct depth-dependent golden absorption. |
| Stateless rise `v = v_fluid + rise(r)·ŷ` | Stored bubble velocity + drag relaxation | A bubble reaches terminal velocity essentially instantly at these scales (drag-dominated); storing velocity adds 12 B/slot and a `kBubbleDrag` knob for no visible difference. Drop the state. |
| Micro-bubble seeder as its own conditional kernel | A branch inside `thermalKernel` | `thermalKernel` runs over all 262144 cells every step; a branch there is never zero-cost. A 1024-thread seeder that hashes to random cells is both cheaper and skippable at rate 0. |
| One-way coupling (LOCKED) | Bubble volume as a divergence source for surface heave | ARCHITECTURE.md L171 names this an explicit stretch goal. It writes into a solver whose constants were tuned over two phases. Do not do it in v1. |

## Package Legitimacy Audit

**Not applicable — this phase installs no external packages.** Nothing to run `slopcheck` against.

## Architecture Patterns

### System Architecture Diagram

```
 UI (panel.ts)                     throwControl.ts (03-05)
 preset dropdown ──┐                     │ shift-drag → (origin, v)
 custom builder ───┤                     │
 (shape,size,ρ,    │                     ▼
  moisture,T)      └────────────▶ spawnBody(renderer, opts + moisture)
                                         │ CPU: mass, inertia (analytic)
                                         ▼
                                  spawnKernel (1 thread) ──▶ bodyBuffer[slot]
                                                              .moisture = M0

 ── per granted fixed step (main.ts → sim.step) ───────────────────────────

 clearGrid → p2g1 → [solidScatter] → p2g2 → updateGrid → thermalKernel
                                                            │
                                       ┌────────────────────┘
                                       ▼
                              [solidGather]  (skipped at 0 bodies)
                              per solid sample:
                                gathers vMixed, tMixed, massMixed
                                ├─▶ impulse/torque/heat bins   (Phase 3)
                                └─▶ IF surface sample AND in oil
                                     AND hash(s, frameSeed) < P(moisture, tMixed)
                                        ├─▶ atomicAdd(bubbleCounter.object) → slot
                                        ├─▶ bubbleBuffer[slot] = {pos, r, life}
                                        └─▶ atomicAdd(bin.bubblesEmitted, 1)
                                       ▼
                                     g2p
                                       ▼
                              [rigidIntegrate]  (skipped at 0 bodies)
                                moisture -= bubblesEmitted · moisturePerBubble
                                       ▼
                       [microBubbleSeed]  (skipped when rate == 0)
                         1024 threads → random hot cell near heater floor
                         → bubbleBuffer[micro region]
                                       ▼
                          [bubbleAdvect]  (skipped when pool provably empty)
                          per slot, life > 0:
                            read cellBufferFloat[nearest cell]
                            IF mass == 0  → POP (life = 0)      ← free surface
                            pos += (vFluid + rise(r)·ŷ)·dt/GRID_SIZE
                            life -= dt
                            (writes NOTHING back to the fluid — one-way)

 ── render ────────────────────────────────────────────────────────────────

  main scene { basin, bodyView, bubbleView, particleView, debug views }
        │
        ├── particle mode ──▶ renderer.render(scene) to screen
        └── surface mode  ──▶ sceneRT  ──┐
                                          ├─▶ composite: refract into sceneRT,
             depth sprites → narrow-range │   Beer-Lambert σ_gold × thickness
             filter → thickness → blur ───┘   ⇒ bubbles are absorbed by depth
                                              for free, zero SSF changes
```

### Recommended Project Structure

Two new files, four modified. No new folder.

```
src/
├── sim/
│   ├── mlsMpmSimulator.ts   # MODIFIED: bubbleBuffer + counter, moisture field,
│   │                        #   emission branch in solidGather, depletion in
│   │                        #   rigidIntegrate, bubbleAdvect + microSeed +
│   │                        #   clearBubbles kernels, ~8 new uniforms
│   └── sdf.ts               # UNCHANGED unless capsule/cylinder are in scope
├── render/
│   └── bubbleView.ts        # NEW (~50 lines): bodyView.ts, verbatim pattern
├── objects/
│   └── presets.ts           # NEW (~60 lines): preset table + ObjectSpec type
├── ui/
│   └── panel.ts             # MODIFIED: two-tier restructure, preset dropdown,
│                            #   custom-builder folder, bubble knobs → Debug
└── main.ts                  # MODIFIED: bubbleView into scene, clearBubbles in
                             #   resetAll, bubble dispatch gating in simStep
```

**Structure rationale:** `presets.ts` is separated from `panel.ts` because `throwControl.ts` (03-05) also needs the selected spec — a shared data module avoids a UI→controls import. Everything else follows the established "no new subsystem folders; sim state lives in the simulator" discipline (ARCHITECTURE.md L87: *"Thermal has no folder"* — same argument applies to bubbles, with the one exception of the render view, which matches `bodyView`/`particleView`).

---

### Pattern 1: The bubble pool — ring-allocated, split-region, capped

**What:** One `instancedArray(MAX_BUBBLES, bubbleStruct)` plus a 2-element atomic counter buffer. A bubble is alive iff `life > 0`. Allocation is `slot = atomicAdd(counter, 1) mod REGION_SIZE + REGION_BASE`.

**Struct (32 B/slot with std430 padding):**
```
position: vec3   @0     normalized [0,1] world — same convention as everything
radius:   float  @12    normalized units (a 1-cell bubble = 1/64 ≈ 0.0156)
life:     float  @16    seconds remaining; <= 0 == free slot
                        (pad to 32)
```
No stored velocity — see Alternatives. At `MAX_BUBBLES = 4096` this is 128 KB; at 16384, 512 KB. Both are noise next to the 21 MB particle buffer.

**Two regions, two counters (this is the load-bearing bit for BUBL-01's acceptance):**

| Region | Slots | Fed by | Why separate |
|--------|-------|--------|--------------|
| Micro | `[0, MICRO_POOL)` — suggest 256 | `microBubbleSeed` | A hard structural ceiling: clean-oil shimmer **cannot** grow into a rolling boil no matter how the rate knob is set. Turns a tuning promise into an invariant. |
| Object | `[MICRO_POOL, MAX_BUBBLES)` | `solidGather` | Eruption can never be starved of slots by shimmer. |

**Counter overflow:** the monotonic counter reaches i32 max after ~2.1e9 allocations (≈248 days at 100 bubbles/s). One line in `bubbleAdvect` thread 0 — `atomicStore(c, atomicLoad(c) % REGION_SIZE)` — removes the concern entirely. Cheaper to write than to reason about. [ASSUMED: rate estimate; the overflow fix is unconditional regardless]

**Confidence:** HIGH — every primitive is in use in this repo today.

---

### Pattern 2: Object nucleation rides `solidGather` — zero new dispatches (BUBL-02)

**What:** `solidGather` (mlsMpmSimulator.ts L1227-1284) already dispatches `MAX_BODIES × 4096 = 32768` threads, each of which:
- early-returns unless its body is alive and its lattice sample is inside the shape SDF,
- computes `xWorld` (sample world position),
- gathers `vMixed` and `tMixed` (post-thermal local fluid temperature) over a 3×3×3 B-spline neighborhood.

Everything nucleation needs is already in registers. Three small additions:

1. **Return `d` (the SDF value) from the shared `solidSample()` emitter** so the gather can identify *surface* samples: `d > -surfaceBand`, where `surfaceBand ≈ 1.5 × lattice spacing`. Bubbles nucleate on the food's surface, not inside it. (`solidSample` currently discards `d` at L1129-1131 — a one-line change to return it alongside the existing tuple.)
2. **Accumulate grid mass** in the existing gather loop (`massMixed += cellData.w · weight`, one line beside the existing `vMixed`/`tMixed` accumulation). A sample with `massMixed ≈ 0` is in air, not oil — no vapor there.
3. **The gate:**

```
P_emit = emissionRate · moisture · max(0, tMixed − tBoil) · dt
if massMixed > 0 and d > −surfaceBand and hash(s ⊕ frameSeed) < P_emit:
    slot = MICRO_POOL + atomicAdd(objectCounter, 1) mod OBJECT_POOL
    bubbleBuffer[slot] = { position: xWorld, radius: bubbleRadius, life: bubbleLife }
    atomicAdd(bin.bubblesEmitted, 1)
```

**Why the rate formula is the physically honest one:** vapor generation requires the local oil to be above water's boiling point *and* requires water to be there. `tBoil` in normalized units: T ∈ [0,1] ≡ 20–200 °C, so 100 °C ⇒ `(100−20)/180 ≈ 0.444`. At the Phase 2 tuned hot plateau (`meanT ≈ 0.87` ≡ ~177 °C) the driving term is `0.87 − 0.444 ≈ 0.43`; at dial 20 °C it is exactly zero — **a cold-oil object cannot bubble, for free, by construction**. That is a real physical acceptance test the planner should gate on. [VERIFIED: normalized-T mapping from panel.ts L137 and simulator L207-211] [CITED: water boiling point / frying physics — thermoworks.com, cookistry.com]

**The frame seed is mandatory, not optional.** `hash(instanceIndex)` is deterministic per thread: without a per-step-varying `frameSeedUniform` (an int incremented CPU-side in `sim.step`), the *same* lattice samples emit every step forever — a set of fixed bubble streams instead of stochastic nucleation. This is the single most likely "looks wrong and nobody knows why" bug in the phase. Reset must also reset the seed, or the 01-04 determinism spot-check regresses.

**`MAX_BODIES × 4096` threads = 32768** is smaller than any p2g pass; adding a hash + two compares to it is unmeasurable. And it inherits the existing zero-cost path for free: `solidGather` is already CPU-skipped when `activeBodyCount === 0` (L1593).

**Confidence:** HIGH on structure; MEDIUM on the rate constant (a live knob by design — see Open Question 1).

---

### Pattern 3: Moisture as a body field, depletion as an exact bin (BUBL-03)

**What:** `moisture: float` appended to `bodyStruct`, `bubblesEmitted: int (atomic)` appended to `binsStruct`. `rigidIntegrate` (which already decodes the `heat` bin at L1343) decodes the count and depletes:

```
moisture = max(0, moisture − bubblesEmitted · moisturePerBubble)
```

**Why this and not a decay timer:** depletion is *exactly* the emission. Every bubble that leaves the object removes a fixed quantum of its water. The fade in BUBL-03 is then not a tuned parallel curve that can drift out of sync with the visible bubbling — it *is* the bubbling, integrated. Hotter oil ⇒ faster emission ⇒ faster fade, with no extra term. Cold oil ⇒ no emission ⇒ no fade. That is the causal chain PITFALLS #13 says must survive.

**Critical layout finding (verified by hand against the current struct):** the body struct today is 112 B / 28 floats — `position@0, quaternion@16, velocity@32, omega@48, invMass@60, invInertiaLocal@64, shapeType@76, shapeParams@80, relDensity@96, temperature@100, alive@104` = 108 B, padded to 112. **Appending `moisture` at @108 lands inside the existing padding: the struct stays 112 B and every existing offset is unchanged.** This matters because `main.ts` L491-504 (`__uatBodyState`) hard-codes `base = slot * 28` and `alive` at `base + 26`. Append `moisture` **last** and that dev probe keeps working untouched (moisture reads at `base + 27`). Insert it anywhere else and you silently break the UAT probe — which is the phase's own evidence tool. [VERIFIED: std430 layout computed against mlsMpmSimulator.ts L394-408 and main.ts L491-504]

`binsStruct` has no CPU reader, so appending there is free. The **diag** buffer does cross to the CPU (`decodeDiagnostics` L1508-1522 reads `ints[0..6]`) — if a bubble-count diagnostic is added (recommended, see Pattern 9), append it at index 7 and extend the decoder; never reorder.

**Confidence:** HIGH.

---

### Pattern 4: Micro-bubble shimmer — the honest minimum (BUBL-01)

**The physics first.** Clean cooking oil at frying temperature does not boil: fats break down chemically at their smoke point (~200–230 °C for common frying oils) long before reaching a boiling point, so oil boiling is essentially never observed [CITED: thermoworks.com/blogs/thermoblog/oil-smoke-point-temps]. Fryer bubbling is water in the food flashing to steam [CITED: cookistry.com]. Therefore:

**Recommendation — two mechanisms, correctly weighted:**

1. **Convection shimmer (the dominant, already-shipped signal).** BUBL-01's first clause is *complete*. The Phase 2 exit UAT item (c) recorded, in surface mode at a fixed camera: hot oil's "surface relief visibly reorganizes between frames seconds apart (different undulation layout, moving specular bands — convection reaching the surface)" vs cold oil's "static fine-grained relief". That is convection shimmer, emergent, verified. **The planner should not build anything for it — it should re-verify it and cite 02-04's evidence.** [VERIFIED: .planning/phases/02-oil-surface-thermal/02-04-SUMMARY.md exit UAT (c)]
   - Carry forward 02-04's honest measurement caveat verbatim: *global pixel-diff percentages cannot separate this state from the cold one (~5–8% both, AA/specular sparkle dominates); the difference is structural and must be evidenced by frame sequences.* The Phase 4 UAT should not repeat that metric mistake.

2. **Faint micro-bubbles (the garnish).** The honest source is trace dissolved gas and residual moisture coming out of solution in the hottest region — i.e. near the heater floor, sparse, small, short-lived. A new `microBubbleSeed` kernel of ~1024 threads (**not** a branch in the 262144-cell `thermalKernel`):

```
cell = hash(instanceIndex ⊕ frameSeed) → a random index within the bottom heaterBand cells
if gridMass[cell] > 0 and gridTempNew[cell] > microTempThreshold
   and hash(...) < microRate · dt:
       allocate in the MICRO region → tiny radius, short life
```

   Dispatched only when `microRate > 0` (CPU branch, matching the `activeBodyCount` idiom) — genuinely zero-cost when off.

**Why bubbles at all rather than a pure shading effect:** a shading-only shimmer would be exactly ARCHITECTURE.md Anti-Pattern 3's failure mode in miniature (fake the observable, skip the cause), and the requirement text explicitly says "micro-bubbles". Real particles that rise on the real convection field and pop at the real free surface cost ~0 given the pool already exists for BUBL-02. Take the physical one.

**Defaults must make "no rolling boil" true by default, not by tuning discipline:** `MICRO_POOL = 256` caps the visible count structurally; radius ~0.3 cell so they read as sparkle; life ~1–2 s; `microTempThreshold` set so nothing emits below the boiling-analogue temperature. Ship a conservative default and let the Debug knob go up, never the reverse.

**Confidence:** HIGH on framing (primary sources); MEDIUM on constants.

---

### Pattern 5: Advection, rise, and the pop — one kernel, one-way only

```
per slot in [0, MAX_BUBBLES):
    if life <= 0: return                            # free slot, ~0 cost
    cell = cellPtrOf(ivec3(position · GRID_SIZE))
    cellData = cellBufferFloat[cell]                # vec4: xyz = velocity, w = mass
    if cellData.w <= 0: life = 0; return            # POP — free-surface test,
                                                    #   identical to thermalKernel L751-754
    v = cellData.xyz + vec3(0, riseSpeed(radius), 0)
    position += v · dt / GRID_SIZE
    position = clamp(position, WALL_CELLS/64, (64−WALL_CELLS)/64)
    life -= dt
```

Five buffer ops over ≤16384 threads. Nearest-cell read (not a 27-tap B-spline gather) — a bubble is a marker particle, not an MPM particle; there is no momentum to conserve because **the pass writes nothing back to the fluid** (PITFALLS #13 / ARCHITECTURE.md L171: one-way, locked).

**Rise speed calibration — do not use SI.** The sim is not at physical scale: gravity is −96 grid-units/s² = −1.5 normalized/s²; if the basin is ~30 cm across then 1 cell ≈ 5 mm and effective gravity is ~0.45 m/s², roughly 22× weaker than reality. Deriving rise speed from Stokes' law in SI and converting will give a wrong-looking answer. **Calibrate against the sim's own measured speeds instead:** Phase 2 recorded convection plumes cruising at 6–11 grid-units/s against a CFL cap of 24. A bubble must visibly outrun the convection that carries it, so **start at 12–20 gu/s** and tune live. Keeping it under ~24 gu/s (= 0.4 cell/step at dt=1/60) also guarantees a bubble cannot tunnel past the one-cell-thick free-surface band and escape the pop test. That bound is load-bearing — record it as a knob constraint, not a suggestion. [VERIFIED: plume speeds and CFL cap from mlsMpmSimulator.ts L213-218; gravity from L92]

Radius-dependent rise (`riseSpeed = base · (radius/refRadius)`) gives big eruption bubbles that outpace micro-bubbles for one multiply — worth it, it is the visual signature of vigor.

**Confidence:** HIGH on structure; MEDIUM on the rise constant (live knob).

---

### Pattern 6: The zero-cost idle path without any readback

The rigid-body precedent is a CPU-known flag (`activeBodyCount`). Bubbles have no such flag — the CPU cannot know whether the GPU pool is empty without a readback, and readback in the frame loop is forbidden (ARCHITECTURE Pattern 2).

**Solution — a CPU grace timer. No readback, no new state on the GPU:**

```ts
// Emission is possible only if a body could be emitting, or micro-bubbles are on.
const emissionPossible = sim.activeBodyCount > 0 || sim.microBubbleRateUniform.value > 0;
if (emissionPossible) bubblesLiveUntil = now + MAX_BUBBLE_LIFE;
if (now < bubblesLiveUntil) renderer.compute(sim.bubbleAdvectKernel);
```

`MAX_BUBBLE_LIFE` is the largest lifetime any bubble can be spawned with (a known constant/uniform), so the advect pass is guaranteed to run for at least as long as the last-possible bubble can live. Conservative in the safe direction, exact in cost, and it needs nothing from the GPU.

`bubbleView`'s draw call can be gated by the same flag (`mesh.visible = now < bubblesLiveUntil`) — a hidden mesh costs ~0, as panel.ts L67-69 already notes for `tempSliceView`.

**Confidence:** HIGH.

---

### Pattern 7: Object schema, presets, and the parametric builder (OBJ-03/04)

The schema is what `spawnBody` already accepts plus one field:

```ts
export interface ObjectSpec {
  label: string;
  shapeType: 0 | 1;          // 0 sphere, 1 box (capsule/cylinder: see Open Question 2)
  /** Sphere: radius in grid cells. Box: half-extents in grid cells. */
  size: THREE.Vector3;
  relDensity: number;        // ρ_body/ρ_oil — the float/sink dial
  moisture: number;          // [0,1] water reserve
  temperature: number;       // normalized [0,1] ≡ 20–200 °C; 0 = frozen/ambient
}
```

`spawnBody` (L1450-1495) already derives mass and analytic inertia from `shapeType`, `shapeParams`, and `relDensity` on the CPU. Adding moisture is one uniform + one line in `spawnKernel`. **No new spawn machinery.**

**Suggested preset table** (values are starting points for live tuning, not measurements):

| Preset | shape | size (cells) | relDensity | moisture | T | Covers |
|--------|-------|--------------|-----------|----------|---|--------|
| Bread cube | box | 2.5³ half-ext | 0.5 | 0.2 | ambient | **floater** (OBJ-03) — proven at ρ0.5 in Phase 3 |
| Frozen fry | box | (1.2, 1.2, 4) | 1.05 | **1.0** | **0** | **moist/frozen eruptor** (OBJ-03, BUBL-02) — slow sinker, long visible eruption |
| Metal weight | sphere | r=3 | 3.0 | 0 | ambient | **dense sinker** (OBJ-03) — proven at ρ3.0 in Phase 3 |
| Potato chunk | box | 2² half-ext | 1.1 | 0.6 | ambient | mid case, moderate eruption |
| Battered nugget | sphere | r=3 | 0.95 | 0.8 | ambient | near-neutral bobbing + vigorous eruption |

Only ρ0.5 and ρ3.0 spheres/boxes are Phase-3-proven; the rest ride the same shape-agnostic mechanism. Set `kBodyHeatRate` low on the frozen preset (main.ts L299 already uses 0.05 for exactly this) so the cool halo — and therefore the *slow ramp-up* of eruption as the frozen fry warms past the boiling threshold — is visible. That ramp-up is a free, physically correct, and genuinely impressive emergent behavior worth calling out in the UAT script.

**Custom builder** = the same struct behind five lil-gui controls (shape select, size, density, moisture, temperature) plus a "Throw custom" action. `throwControl.ts` (03-05) already carries a selected-object concept; this phase replaces its ad-hoc selector with `presets.ts` + a `{ ...spec }` custom entry. No new interaction code.

**Confidence:** HIGH on structure; the preset numbers are [ASSUMED] tuning starting points.

---

### Pattern 8: UI-02 two-tier curation — concrete assignment

The panel currently has ~30 controls in a flat top level + one `Debug` folder. The rule from REQUIREMENTS.md Out of Scope is explicit: *"Exposing every solver constant to users — breaks the 'this is real' claim; debug folder holds internals."* A control belongs in the physical tier iff **a person operating a real fryer could recognize what it does.**

| Tier | Controls |
|------|----------|
| **Physical (top level)** | Oil temperature (°C) · Pause / Time scale / Step / Reset · Render mode (surface/particles) · **Objects** folder: preset dropdown, Throw/Drop, **Custom object** subfolder (shape, size, density, moisture, temperature) · FPS/particles/sim-ms readouts |
| **Debug (collapsed)** | Everything else: particle count, cflFactor · all thermal knobs (buoyancy, kHeat, kCool, alpha, tempPicBlend, muHot, viscosityColdRatio, muMax) · all rigid knobs (throwSpeedClamp, restitution, kBodyDrag, kBodyHeatRate, oilSurfaceY, pushStiffness, couplingDensityFloor) · all SSF knobs (spriteRadius, depthThreshold, mu, blurFilterSize, ssfScale, absorptionDensity, refractionStrength) · **all bubble knobs** (emissionRate, tBoil, bubbleRadius, bubbleLife, riseSpeed, microRate, microTempThreshold, moisturePerBubble) · debug views (velocity field, temperature slice, particle colors, thickness) · diagnostics readouts |

**Two judgment calls worth flagging to the planner:**
- **Particle count is currently top-level and should move to Debug.** It is a solver budget, not a fryer control, and moving it directly serves UI-02's intent. It is, however, the primary lever the perf ladder pulls — keep it prominent *within* Debug (first item).
- **Bubble intensity must NOT be a physical-tier knob.** A user-facing "bubbling" slider would be exactly the "stylized rolling boil" BUBL-01 forbids, dressed as a feature. Bubbling is an *output* of temperature + object moisture. The user's controls over it are the temperature dial and the object's moisture in the builder — both already physical-tier. This is a design invariant, not a layout preference.

Sub-foldering the Debug tier (Thermal / Rigid / Surface / Bubbles / Diagnostics) costs five `addFolder` calls and makes the collapsed tier navigable at ~35 knobs. Recommended.

**Confidence:** HIGH.

---

### Pattern 9: Lifecycle integration — reset, dispose, diagnostics

Three integration points, each with an existing owner:

1. **Reset** (`main.ts` L266-269 `resetAll`): add `await sim.clearBubbles(renderer)` alongside `clearBodies`. Without it, a Reset leaves bubbles hanging in fresh cold oil. `clearBubbles` mirrors `clearBodies` exactly (zero `life`, zero both counters, **zero the frame seed** so determinism holds).
2. **Device-loss / dispose** (`main.ts` L643-669): `bubbleView` must be added to `scene`. The existing `scene.traverse` disposal then frees its geometry and material with no new dispose call. The `bubbleBuffer` is an `instancedArray` owned by the renderer, freed by `renderer.dispose()` — same as every existing buffer. The CPU grace-timer variable lives inside the `boot()` closure and is therefore fresh on every re-boot for free. **Net new dispose code: zero — provided `bubbleView` goes into `scene` and not into a private scene.** (Contrast `fluidSurface`, which owns render targets and *does* need explicit `dispose()`.)
3. **Diagnostics:** add a `bubbleCount` channel to the diag struct (**appended at index 7**, decoder extended — never reorder, `decodeDiagnostics` reads fixed indices). `diagReduce` already runs over enough threads; `atomicAdd(d.bubbleCount, select(life > 0, 1, 0))` for `instanceIndex < MAX_BUBBLES`, mirroring how body reduction piggybacks at L1008-1034. This gives the live-UAT operator an objective number for "bubbling is happening / has faded" instead of eyeballing screenshots — directly serving BUBL-03's acceptance.

**Confidence:** HIGH.

### Anti-Patterns to Avoid

- **A user-facing "bubble intensity" slider** — bubbling is an output of temperature and moisture. A direct dial is the stylized boil BUBL-01 forbids, laundered through the GUI.
- **Any bubble→fluid write** (divergence source, upward momentum injection, surface heave) — one-way is locked; the solver's constants took two phases to tune.
- **A decay timer for moisture running parallel to emission** — the two drift apart and BUBL-03's causality becomes a coincidence. Deplete by exactly what was emitted.
- **`hash(instanceIndex)` without a frame seed** — fixed bubble streams from the same lattice points forever.
- **Emission branch inside `thermalKernel`** — 262144 cells every step, never zero-cost.
- **A field inserted mid-`bodyStruct`** — silently breaks `__uatBodyState` and any offset-based readback. Append only.
- **Deriving rise speed from SI Stokes' law** — the sim's gravity is ~22× weaker than physical; calibrate against measured plume speeds instead.
- **Sorting or compacting the bubble pool** — the ring plus a `life > 0` early-out is already O(1) per slot and the pool is ≤16k.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Bubble→surface compositing | A dedicated bubble render pass with its own depth/refraction handling | Instanced mesh in the **main scene** (`bodyView` pattern) | `fluidSurface.render` draws the main scene into `sceneRT` (L690-692); the composite then refracts it and applies `exp(−σ_gold · thickness)` — deep bubbles dim golden, near-surface bubbles stay bright, correctly, for zero new code. Already proven for submerged bodies. |
| Free-surface detection for popping | A surface tracker / level set / height field | `cellBufferFloat[cellAbove].w <= 0` | `thermalKernel` L751-754 already uses exactly this test for free-surface cooling. One buffer read. |
| Slot recycling | Free list + compaction pass | `atomicAdd` ring + `life > 0` | Ring saturation *is* the required "rate scales down as pool fills" behavior (PITFALLS Integration Gotchas). |
| Local oil temperature at the object | A new gather pass or a readback | `tMixed`, already computed per-sample in `solidGather` L1250 | Free, and per-sample local rather than a body average — more physical than the requirement demands. |
| Stochastic nucleation RNG | A PCG/xorshift generator in TSL | `hash(instanceIndex ⊕ frameSeed)` from `three/tsl` | Already used for the spawn lattice jitter (L478-484). |
| Analytic mass/inertia for new presets | Per-preset hand-computed constants | `spawnBody` L1466-1482 | Already derives both from shape + relDensity; presets supply geometry, not physics. |
| Bubble buoyancy | A force integrator with drag | `v = v_fluid + rise(r)·ŷ` | Terminal velocity is reached instantly at this scale; the stateful version adds a knob and 12 B/slot for no visible difference. |

**Key insight:** this phase's whole surface area is *placement*, not construction. Nearly every "component" of a bubble system already exists in this codebase serving another purpose. The plan should read as a list of small insertions into named existing kernels, and any task that proposes a new subsystem is a signal that the placement was missed.

## Common Pitfalls

### Pitfall 1: Tuning toward a rolling boil because it looks better
**What goes wrong:** the eruption looks thin, the emission-rate knob goes up, the pool saturates, and clean hot oil ends up looking like a pot of boiling water. The phase then *fails its own primary acceptance criterion* while looking more impressive.
**Why it happens:** "more bubbles" is the obvious response to "underwhelming", and the person tuning is looking at the object, not at the clean-oil case.
**How to avoid:** the split pool (Pattern 1) makes the clean-oil case structurally incapable of boiling regardless of knob values. Additionally, gate every tuning session on an A/B: clean oil at dial 200 **and** the same frame with an eruptor in it, in the same UAT pass. Never tune eruption without re-checking clean oil.
**Warning signs:** micro-bubble count in clean oil above ~50; the word "boil" appearing anywhere in a tuning note.

### Pitfall 2: Emission rate that is per-step instead of per-second
**What goes wrong:** `TimeControl` grants up to 2 catch-up steps per frame (timeControl.ts, `MAX_STEPS_PER_FRAME = 2`), and slow-mo multiplies dt by `timeScale`. A per-step rate makes bubbling double on hitch frames and *not* slow down in slow-motion — the exact opposite of correct.
**Why it happens:** `hash(...) < rate` is the natural way to write it and silently means per-step.
**How to avoid:** the probability must always be `rate · dt` with `rate` in bubbles/second. Then catch-up frames emit exactly twice as much because twice as much simulated time passed (correct), and slow-mo emits proportionally less (correct).
**Warning signs:** bubbling rate visibly changing when the time-scale slider moves; bursts during reset-slosh catch-up frames.

### Pitfall 3: Bubbles tunneling past the free surface
**What goes wrong:** a fast bubble moves more than one cell per step, steps over the one-cell-thick empty band above the fluid, never sees `mass == 0`, and either escapes into the air above the basin or lives until its lifetime expires mid-air.
**Why it happens:** the pop test samples a single cell at the bubble's new position.
**How to avoid:** bound `riseSpeed + |v_fluid|` under ~24 grid-units/s (= 0.4 cell/step at dt=1/60) — conveniently the same CFL cap the fluid already respects, so `v_fluid` is bounded by construction and only `riseSpeed` needs the knob limit. Optionally test the cell above the bubble as well as its own (one extra read).
**Warning signs:** bubbles visible above the oil line; bubble count not dropping after eruption ends.

### Pitfall 4: Moisture depletion that doesn't match visible bubbling
**What goes wrong:** BUBL-03's fade happens on a schedule while bubbles keep pouring out, or bubbling stops while the moisture readout says 0.6.
**Why it happens:** a decay term added "so it fades" rather than deriving the fade from the emission.
**How to avoid:** Pattern 3 — deplete by exactly `bubblesEmitted · moisturePerBubble`, decoded from the atomic bin in `rigidIntegrate`. Pick `moisturePerBubble` so that a moisture-1.0 object at hot-oil temperature erupts for a visible 10–30 s (roughly `moisturePerBubble ≈ 1 / (rate_hot · duration)`).
**Warning signs:** any code path where moisture changes without a corresponding emitted bubble.

### Pitfall 5: Struct offset drift breaking the UAT probes
**What goes wrong:** a field is inserted into `bodyStruct` or a channel reordered in the diag struct; `tsc` and `npm run build` both pass; `__uatBodyState` and the `[diag]` console stream silently return garbage — and those are the phase's evidence instruments.
**Why it happens:** WGSL struct layout is implicit; the CPU-side decoders hard-code byte/index offsets (`main.ts` L491-504, `decodeDiagnostics` L1508-1522).
**How to avoid:** append-only, always last. `moisture` at @108 fits in existing padding (Pattern 3). Grep for `base +` and `ints[` before touching any struct.
**Warning signs:** `alive` reading a nonsense value; `comHeight` or `meanT` suddenly off-trend after a struct change.

### Pitfall 6: A WGSL reserved word in a new struct field
**What goes wrong:** shader-module creation fails at runtime only. `tsc --noEmit` and `npm run build` both stay green; only the live browser surfaces it.
**Why it happens:** already happened in this project — `active` is reserved, forcing the `alive` rename (STATE.md, Phase 03-01, found in live UAT).
**How to avoid:** avoid WGSL reserved/keyword-adjacent names for new fields. `life`, `radius`, `moisture` are safe; be wary of anything resembling a type, address space, or attribute name (`sample` is a WGSL keyword — do **not** name a bubble field or variable `sample`).
**Warning signs:** black canvas / recovery banner with a `CreateShaderModule` error, while CI-style checks pass.
**This is the single strongest reason the phase's plans must not be considered done on `tsc`/build alone** — which is also the project's standing Definition of Done.

### Pitfall 7: Micro-bubble seeder that is not actually zero-cost
**What goes wrong:** the shimmer emission is placed in `thermalKernel` (or `updateGrid`) "since it already visits every cell", and the clean-oil-with-no-bubbles case now permanently costs more than the Phase 2 baseline.
**Why it happens:** it genuinely is the fewest lines.
**How to avoid:** separate 1024-thread kernel, CPU-skipped when `microRate === 0`, mirroring the `activeBodyCount` idiom. It is also *cheaper when on* (1024 threads vs 262144).
**Warning signs:** the zero-body / zero-bubble sim-ms regressing against the Phase 2/3 baseline.

### Pitfall 8: Bubbles rendered but invisible through the golden oil
**What goes wrong:** bubbles are added correctly, but at depth the Beer-Lambert absorption (`σ_gold = (0.12, 0.55, 1.6) × density`) swallows them, and the phase looks broken.
**Why it happens:** the absorption is doing its job; the bubble material is too dark to survive it. `bodyView.ts` L30-35 already recorded this exact lesson: *"the basin interior is dark, so a bright body is what makes the submerged-half refraction read."*
**How to avoid:** near-white, low-roughness, slightly emissive bubble material from the start; verify at multiple depths in UAT. If still weak, the 02-04 carry-forward note applies: brightening the basin interior amplifies every refracted read for free.
**Warning signs:** bubbles visible only in particle mode or only in the top 2 cells of the pool.

## Code Examples

All examples follow this repo's established TSL idioms (`Fn`/`If`/`Return`/`Loop` object form, `instanceIndex` guards, `.setName()`), matching `mlsMpmSimulator.ts`.

### 1. Bubble pool buffers + ring allocation

```typescript
// Source: pattern from mlsMpmSimulator.ts L358-435 (buffer/struct/atomic idioms)
const MAX_BUBBLES = 4096;
const MICRO_POOL = 256;                       // shimmer region [0, 256)
const OBJECT_POOL = MAX_BUBBLES - MICRO_POOL; // eruption region [256, 4096)

const bubbleStruct = struct({
  position: { type: 'vec3' }, // normalized [0,1] — same convention as everywhere
  radius: { type: 'float' },  // normalized units; 1 cell = 1/64
  life: { type: 'float' },    // seconds remaining; <= 0 == free slot
});
const bubbleBuffer = instancedArray(MAX_BUBBLES, bubbleStruct);

// count 2, NOT 1 — r185 declares a 1-element struct buffer as a bare
// (unindexable) struct and .element(0) fails WGSL compilation.
// (Verbatim the constraint documented at mlsMpmSimulator.ts L954-957.)
const bubbleCounters = instancedArray(2, struct({
  next: { type: 'int', atomic: true },
}));
// element(0) = micro region counter, element(1) = object region counter

/** Ring allocation: never fails, saturating overwrite is the documented cap. */
const allocBubble = (counterIdx: number, base: number, size: number): TslNode =>
  int(atomicAdd(bubbleCounters.element(counterIdx).get('next'), int(1)))
    .mod(int(size))
    .add(int(base));
```

### 2. Emission inside the existing `solidGather` (BUBL-02)

```typescript
// Source: insertion into mlsMpmSimulator.ts solidGather (L1227-1284).
// solidSample() is extended to also return `d` (the SDF value it already
// computes at L1129 before its early-return).
const { b, bodyIdx, mS, mSTrue, xWorld, rGrid, vSample, bodyT, d } = solidSample();

// ... existing 3x3x3 gather loop, with ONE added accumulation:
//     massMixed.addAssign(cellData.w.mul(weight));

// --- vapor nucleation (BUBL-02) -----------------------------------------
// Surface samples only (bubbles nucleate on the food's surface, not inside),
// and only where there is actually oil around the sample.
const surfaceBand = float(1.5).div(BODY_LATTICE).mul(b.get('shapeParams').x);
If(d.greaterThan(surfaceBand.negate()).and(massMixed.greaterThan(0)), () => {
  // Rate in bubbles/second/sample; x dt so catch-up steps and slow-mo are
  // both automatically correct (Pitfall 2).
  const drive = max(0, tMixed.sub(this.tBoilUniform)).toConst('drive');
  const p = this.emissionRateUniform
    .mul(b.get('moisture'))
    .mul(drive)
    .mul(this.dtUniform)
    .toConst('p');
  // frameSeedUniform is MANDATORY: hash(instanceIndex) alone is fixed per
  // thread and would emit from the same lattice points forever (Anti-Patterns).
  If(hash(uint(instanceIndex).add(uint(this.frameSeedUniform))).lessThan(p), () => {
    const slot = allocBubble(1, MICRO_POOL, OBJECT_POOL);
    const bub = bubbleBuffer.element(slot);
    bub.get('position').assign(xWorld);
    bub.get('radius').assign(this.bubbleRadiusUniform);
    bub.get('life').assign(this.bubbleLifeUniform);
    // Depletion is EXACTLY emission — BUBL-03 causality (Pattern 3).
    atomicAdd(bin.get('bubblesEmitted'), int(1));
  });
});
```

### 3. Moisture depletion in `rigidIntegrate` (BUBL-03)

```typescript
// Source: insertion into mlsMpmSimulator.ts rigidIntegrate, beside the
// existing heat-bin decode (L1343-1352).
const emitted = float(atomicLoad(bin.get('bubblesEmitted'))).toConst('emitted');
b.get('moisture').assign(
  max(0, b.get('moisture').sub(emitted.mul(this.moisturePerBubbleUniform))),
);
// bins are already zeroed at the end of this kernel (zeroBins, L1427) —
// extend zeroBins with the new channel and nothing else changes.
```

### 4. Advect + pop

```typescript
// Source: new kernel; free-surface test identical to thermalKernel L751-754.
this.bubbleAdvectKernel = Fn(() => {
  If(instanceIndex.greaterThanEqual(uint(MAX_BUBBLES)), () => { Return(); });
  const bub = bubbleBuffer.element(instanceIndex);
  const life = bub.get('life').toVar('life');
  If(life.lessThanEqual(0), () => { Return(); });   // free slot — ~0 cost

  const pos = bub.get('position').toVar('pos');
  const cell = cellPtrOf(ivec3(pos.mul(GRID_SIZE))).toConst('cell');
  const cellData = cellBufferFloat.element(cell).toConst('cellData');

  // POP: no fluid mass here means the bubble broke the free surface.
  If(cellData.w.lessThanEqual(0), () => {
    bub.get('life').assign(0);
    Return();
  });

  // Terminal velocity is instantaneous at this scale: fluid velocity plus a
  // radius-scaled rise. Calibrated against MEASURED plume speeds (6-11 gu/s),
  // NOT SI Stokes' law — sim gravity is ~22x weaker than physical (Pattern 5).
  const rise = this.bubbleRiseUniform.mul(bub.get('radius').div(this.bubbleRadiusUniform));
  const v = cellData.xyz.add(vec3(0, rise, 0)).toConst('v');
  pos.addAssign(v.mul(this.dtUniform).div(GRID_SIZE));
  bub.get('position').assign(
    clamp(pos, vec3(WALL_CELLS / GRID_SIZE), vec3((GRID_SIZE - WALL_CELLS) / GRID_SIZE)),
  );
  bub.get('life').assign(life.sub(this.dtUniform));

  // Counter hygiene: keep the monotonic ring counters bounded (thread 0 only).
  If(instanceIndex.equal(uint(0)), () => {
    const c0 = bubbleCounters.element(0).get('next');
    atomicStore(c0, int(atomicLoad(c0)).mod(int(MICRO_POOL)));
    const c1 = bubbleCounters.element(1).get('next');
    atomicStore(c1, int(atomicLoad(c1)).mod(int(OBJECT_POOL)));
  });
})().compute(MAX_BUBBLES, [WORKGROUP_SIZE, 1, 1]).setName('bubbleAdvectKernel');
```

### 5. Bubble view — the `bodyView` pattern verbatim

```typescript
// Source: src/render/bodyView.ts L20-54, adapted. CRITICAL: the caller adds
// this to the MAIN scene, which fluidSurface renders into sceneRT — so the
// composite refracts and Beer-Lambert-absorbs bubbles for free, with ZERO
// SSF pipeline changes (fluidSurface.ts L690-692).
export function createBubbleView(sim: MlsMpmSimulator): THREE.Mesh {
  const proto = new THREE.IcosahedronGeometry(1, 1); // 80 tris; plenty at this size
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = proto.index;
  geometry.setAttribute('position', proto.getAttribute('position'));
  geometry.setAttribute('normal', proto.getAttribute('normal'));
  geometry.instanceCount = MAX_BUBBLES;

  // Bright + slightly emissive: the golden absorption is strong at depth and
  // will swallow a dark bubble (Pitfall 8 / bodyView.ts L30-35 lesson).
  const material = new THREE.MeshStandardNodeMaterial({
    color: 0xffffff, roughness: 0.05, metalness: 0,
    emissive: 0x223344, emissiveIntensity: 0.4,
  });

  const bub = sim.bubbleBuffer.element(instanceIndex);
  const scale = select(bub.get('life').greaterThan(0), bub.get('radius'), float(0));
  material.positionNode = (positionGeometry as TslNode).mul(scale).add(bub.get('position'));

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven meshes (Pitfall 5)
  return mesh;
}
```

## Runtime State Inventory

Not a rename/refactor/migration phase — but the phase *does* extend GPU-resident structs and CPU-side decoders, so the equivalent inventory is worth stating explicitly:

| Category | Items | Action Required |
|----------|-------|-----------------|
| GPU struct layout | `bodyStruct` (+moisture), `binsStruct` (+bubblesEmitted), `diagStruct` (+bubbleCount) | Append-only. `moisture` at @108 fits existing padding — struct stays 112 B, no offset shifts (Pattern 3). |
| CPU-side offset decoders | `main.ts` `__uatBodyState` (`base = slot*28`, `alive` at `base+26`); `decodeDiagnostics` (`ints[0..6]`) | `__uatBodyState`: no change needed if moisture is appended last (optionally expose it at `base+27`). `decodeDiagnostics`: extend for `ints[7]`. |
| Reset path | `main.ts` `resetAll` (L266-269) | Add `sim.clearBubbles(renderer)`; zero both counters **and the frame seed** (determinism). |
| Dispose path | `main.ts` `dispose` scene traverse (L658-666) | None **if** `bubbleView` is added to `scene`. Verify it is, don't assume. |
| Persisted / external state | None — no localStorage, no files, no services | None. Everything is in-memory and rebuilt on boot. |

## Performance Budget

**Known baselines:**

| Source | Number |
|--------|--------|
| 60fps frame budget | 16.67 ms |
| 20%-headroom sim-step bound (BUDGET.md) | **13.33 ms** |
| Phase 1 worst sim step @262144 | 9.37 ms |
| Phase 2 worst sim step (hot steady, surface mode) | **10.29 ms** |
| Phase 3 coupling addition | ~+1.5 ms (estimate from the phase brief — **not yet measured**; 03-04's perf gate has not executed) |
| Implied remaining headroom | ~1.5 ms — **unverified** |

**Estimated bubble-system cost:**

| Addition | Threads | Est. cost |
|----------|---------|-----------|
| Emission branch in `solidGather` | 0 new (rides 32768 existing) | < 0.05 ms |
| Depletion in `rigidIntegrate` | 0 new (rides 8 existing) | ~0 |
| `microBubbleSeed` (when on) | 1024 | < 0.05 ms |
| `bubbleAdvect` | 4096, ~5 buffer ops each | < 0.1 ms |
| `bubbleView` draw | 4096 × 80 tris | < 0.2 ms render (not sim) |
| **Total sim-side** | | **< 0.2 ms** |

For scale: `p2g1` runs 262144 threads with 27 fixed-point atomics each. The bubble system is ~1.5% of that thread count with ~5 non-atomic ops. ARCHITECTURE.md L189 already classifies bubble passes as non-bottlenecks (*"1-10 bodies and ~10k bubbles are noise next to the fluid core. Don't optimize them"*). [ASSUMED: the < 0.2 ms figure — arithmetic scaling from measured passes, not a measurement]

**Recommended pool cap: `MAX_BUBBLES = 4096`** (256 micro + 3840 object). Rationale: at a vigorous 200 bubbles/s with 3 s lifetimes, steady-state live count is ~600 — 4096 leaves 6× headroom for multiple simultaneous eruptors while keeping the buffer at 128 KB. If eruption looks sparse after tuning, raising to 16384 costs 512 KB and ~0.1 ms; treat that as the ladder step, not the starting point.

**Two budget notes the planner must carry:**
1. **The Phase 3 perf gate (plan 03-04) has not run.** The true remaining headroom is unknown. Phase 4's plan should re-baseline against Phase 3's actual exit numbers before adding anything, and the phase gate must re-measure the **zero-bubble / zero-body idle case** against the Phase 3 baseline to prove the zero-cost paths hold.
2. **Use rAF frame-delta as ground truth, not `renderer.info.render.timestamp`.** Phase 2 established that pass-sum timestamps overlap on Apple TBDR and overcount multi-pass frames 3–4×. This is a repeat-mistake trap for anyone measuring the new bubble draw. [VERIFIED: 02-04-SUMMARY perf table footnote]

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| `three/webgpu` + `three/tsl` | everything | ✓ | 0.185.1 (in use) | — |
| WebGPU compute | everything | ✓ | Chrome + Safari 26.5 both verified in Phases 1–2 | — |
| TypeScript | build | ✓ | pinned 5.9.3 (TS7 hangs on deep TSL generics — Phase 01-01) | — |
| lil-gui | UI-02 | ✓ | in use | — |
| CDP / in-app browser | live UAT | ✓ | method established Phases 1–3 | `safaridriver` + `__uatFrame` pump (02-04) |

**No new dependencies. No missing dependencies.**

## Security Domain

Domain-adapted per `.planning/research/PITFALLS.md` (robustness of a long-running GPU page, not classic web security).

| Risk | Vector in this phase | Mitigation |
|------|---------------------|------------|
| Unbounded GPU memory from a runtime tunable | A GUI-exposed bubble cap could OOM the device | `MAX_BUBBLES` is a **compile-time constant with a pre-allocated buffer** — same discipline as `MAX_PARTICLES`/`MAX_BODIES`. Never expose pool size as a runtime knob. |
| Unbounded loops / long kernels (Metal watchdog) | None — `bubbleAdvect` is straight-line, no loops | Keep it loop-free; no `Loop` in the advect kernel. |
| i32 atomic overflow (this project's recurring bug — twice: 01-04 and the 03-02 body-bin arithmetic) | Ring counters are monotonic; `bubblesEmitted` accumulates per substep | Counters `mod`-reduced each step (Code Example 4). `bubblesEmitted` is zeroed every substep by the existing `zeroBins` and is bounded by the sample count (≤4096) — no scaling factor, no overflow path. |
| NaN propagation | A bubble at a NaN position indexes a garbage cell | `position` is `clamp`ed every step (Code Example 4); optionally extend the diag NaN checksum to bubbles, mirroring the body checksum at L1018-1032. |
| Runtime-only WGSL failures | Reserved-word field names (already bit this project once) | Pitfall 6 — and the project's Definition of Done already requires live in-browser UAT, which is the only thing that catches it. |

## State of the Art

| Old Approach | Current Approach | Source | Impact |
|--------------|------------------|--------|--------|
| Two-phase oil/vapor solve with interface tracking | Secondary "diffuse" particles: generated by physically motivated rules, advected, dissipated — as a **post-processing step**, with interparticle forces and the influence of diffuse material back onto the fluid **neglected**, enabling large numbers to be processed efficiently | Ihmsen et al., *Unified Spray, Foam and Bubbles for Particle-Based Fluids*, The Visual Computer 2012 [CITED: cg.informatik.uni-freiburg.de/publications/2012_CGI_sprayFoamBubbles.pdf] | This is the exact design PITFALLS #13 mandates, and it independently confirms the one-way locked decision — the reference approach explicitly neglects the back-influence. Still the standard (shipped in SPlisHSPlasH's `FoamGenerator` [CITED: splishsplash.readthedocs.io/en/latest/FoamGenerator.html]). |
| "Hot oil boils" | Fats break down at their smoke point (~200–230 °C) long before their boiling point; oil boiling is essentially never observed. Fryer bubbling is water in the food flashing to steam | [CITED: thermoworks.com/blogs/thermoblog/oil-smoke-point-temps], [CITED: cookistry.com] | BUBL-01 is physically correct, not a stylistic constraint. Also gives the `tBoil` threshold a real value: 100 °C ⇒ normalized 0.444. |

**Deprecated / not applicable here:** SPH-based trapped-air potentials (Ihmsen's generation rule uses SPH neighbor quantities — velocity difference, curvature, kinetic energy). This project has no neighbor lists (that is *why* MLS-MPM was chosen). Our generation rule is simpler and more directly causal: moisture on a solid surface × local grid temperature. Do not port Ihmsen's *generation* criteria; port his *architecture* (secondary particles, one-way, post-process).

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `MAX_BUBBLES = 4096`, `MICRO_POOL = 256` | Pattern 1 / Perf Budget | Low — pool size is a constant, trivially raised; 6× estimated headroom |
| A2 | Rise speed 12–20 grid-units/s | Pattern 5 | Low — live knob; the *bound* (< ~24 gu/s, from the tunneling argument) is derived, not assumed |
| A3 | Bubble lifetime ~1–3 s; radius ~0.3 cell (micro) / ~0.5–1 cell (eruption) | Patterns 1/4 | Low — live knobs |
| A4 | Emission rate / `moisturePerBubble` giving a 10–30 s eruption at moisture 1.0 | Pitfall 4 | Medium — sets the *feel* of BUBL-02/03; must be tuned in live UAT, and the phase gate should require the fade to be visible within one UAT session |
| A5 | Preset table values (densities, sizes, moisture) | Pattern 7 | Medium — only ρ0.5 and ρ3.0 are Phase-3-proven; the rest are starting points |
| A6 | Bubble system total < 0.2 ms sim-side | Perf Budget | Medium — arithmetic scaling from measured passes, not measured. Mitigated by re-measuring at the phase gate. |
| A7 | Phase 3 leaves ~1.5 ms of headroom | Perf Budget | **High** — 03-04's perf gate has not executed. The planner must re-baseline against Phase 3's actual exit numbers, not this estimate. |
| A8 | Capsule/cylinder are out of scope for OBJ-04 | Open Question 2 | Medium — a scope call the user may want to make |
| A9 | Particle count moves from the physical tier to Debug | Pattern 8 | Low — reversible GUI change, but it *is* a user-visible decision |

## Open Questions

1. **What emission rate makes an eruption read as "vigorous" without becoming a boil?**
   - What we know: the rate formula, its dt scaling, the structural pool split that bounds the clean-oil case, and that depletion is exactly emission.
   - What's unclear: the absolute constant. There is no reference implementation at this unit system and grid scale.
   - Recommendation: ship a conservative default and tune live in UAT with the clean-oil A/B mandated by Pitfall 1. Record the final value in the phase summary the way Phases 2 and 3 recorded their tuned constants. Do **not** attempt to derive it analytically.

2. **Are capsule/cylinder in scope for OBJ-04's "parametric primitives"?**
   - What we know: sphere + box work end-to-end (spawn → scatter → gather → pushout → bodyView) and are the Phase 3 proven roster. `sdf.ts` L37-43 pre-documents the capsule and cylinder formulas; the coupling mechanism is shape-agnostic once the SDF answers (Phase 3 Research Pattern 4).
   - What's unclear: whether two primitives satisfy the requirement's intent. Adding a shape touches ~5 call sites (`sdfLocal`, `sdfGradLocal`, `spawnBody` mass/inertia, the lattice AABB in `solidSample`, and a `bodyView` mesh variant).
   - Recommendation: **ship sphere + box for v1** and treat capsule as a stretch task at the end of the phase. Two primitives with continuous size/density/moisture/temperature already give a large, genuinely parametric space, and a capsule adds analytic-inertia work for one more silhouette. Flag this to the user before planning — it is a scope decision, not a technical one.

3. **Should vapor formation cool the oil locally (latent heat)?**
   - What we know: it is physically real (evaporation absorbs latent heat, which is why food surfaces stay near 100 °C while frying), and it is cheap here — the `heat` bin already exists, so subtracting a latent quantum per emitted bubble is ~1 line.
   - What's unclear: it is a *write back into the fluid*, which brushes against the locked one-way constraint (though it writes temperature, not momentum — a much softer coupling than the forbidden divergence source, and the body↔fluid temperature channel is already two-way from HEAT-04).
   - Recommendation: **defer**. Get BUBL-01/02/03 verified first. If time remains, add it behind a knob defaulting to 0 and A/B it. Do not let it into the critical path.

4. **Does the frozen-preset warm-up ramp read as intended?**
   - What we know: a frozen eruptor starts below `tBoil`, so emission starts at zero and ramps as the body's neighborhood warms — physically correct and, if visible, a strong demo of emergence.
   - What's unclear: whether `kBodyHeatRate = 0.05` (the current frozen default, tuned for a *persistent* cool halo in HEAT-04) makes the ramp too slow to be watchable within a UAT window.
   - Recommendation: note the tension; expect to need a preset-specific `kBodyHeatRate` between the 0.05 halo value and the 0.5 default. This is one number, discovered in UAT.

## Execution & Verification Split

Implementation is dispatched to an external agent with **no browser tooling**; live UAT is performed by the orchestrator. Plans must keep these separable.

**CLI-verifiable by the implementer** (`npx tsc --noEmit && npm run build`, plus `grep`):
- All buffer/struct/kernel additions compile and the bundle builds
- `grep` presence checks: `bubbleBuffer`, `moisture`, `bubblesEmitted`, `bubbleAdvectKernel`, `clearBubbles`, `createBubbleView`
- `bubbleView` is added to `scene` in `main.ts` (grep `scene.add(bubbleView)`)
- `clearBubbles` is called inside `resetAll` (grep within the function body)
- Bubble knobs are inside `debugFolder`, not top-level (grep-able by line position relative to `addFolder('Debug')`)
- The preset table exists with ≥3 entries covering floater / dense sinker / moist eruptor (grep `relDensity` values in `presets.ts`)
- No `Loop` inside `bubbleAdvectKernel` (watchdog discipline)

**Orchestrator-only (live in-app browser):**
- Any claim that bubbles *move* (screenshot burst ~1 s apart)
- Clean-oil-shows-no-boil A/B (BUBL-01)
- Eruption rate responding to temperature and moisture (BUBL-02)
- Fade as moisture depletes (BUBL-03) — use the new `bubbleCount` diag channel for an objective curve, not just screenshots
- Preset behaviors (float / sink / erupt) and custom-builder parameter matching
- ~60fps with clean console through a full pass; the zero-bubble idle regression check
- **Runtime-only WGSL failures** (Pitfall 6) — structurally invisible to `tsc`/build

**Load-bearing consequence for the planner:** no task may declare a BUBL-* requirement complete on CLI verification. Each implementation task should end with CLI checks plus an explicit handoff note listing precisely what the orchestrator must observe. This mirrors the project's Definition of Done and the pattern Phases 1–3 already used.

## Sources

### Primary (HIGH confidence)
- **This codebase, read in full this session:** `src/sim/mlsMpmSimulator.ts` (1597 L), `src/render/fluidSurface.ts` (731 L), `src/render/bodyView.ts`, `src/render/particleView.ts`, `src/sim/sdf.ts`, `src/controls/timeControl.ts`, `src/ui/panel.ts`, `src/main.ts` — every integration point, struct layout, unit convention, and existing-pattern claim above is verified against source, with line references.
- `.planning/research/PITFALLS.md` #13 (secondary particles, locked), #14 (thermal), #15 (tuning discipline), Integration Gotchas (bubble pool cap), Security Mistakes
- `.planning/research/ARCHITECTURE.md` — bubble system responsibility (L38-40, L58), one-way data flow (L171), non-bottleneck classification (L189), Anti-Pattern 3/4
- `.planning/phases/01-fluid-foundation/BUDGET.md` — 13.33 ms bound, 262144 budget, noise floors, determinism/soak method
- `.planning/phases/02-oil-surface-thermal/02-04-SUMMARY.md` — perf table, convection-shimmer evidence (exit UAT (c)) and its metric caveat, TBDR timestamp artifact
- `.planning/phases/03-objects-two-way-coupling/03-RESEARCH.md` — Pattern 4 (SDF roster, capsule/cylinder deferred to Phase 4), explicit Phase-4 deferral of moisture/bubbles (L23-24)
- Ihmsen et al., *Unified Spray, Foam and Bubbles for Particle-Based Fluids*, The Visual Computer 2012 — https://cg.informatik.uni-freiburg.de/publications/2012_CGI_sprayFoamBubbles.pdf
- SPlisHSPlasH `FoamGenerator` documentation (the approach still shipping today) — https://splishsplash.readthedocs.io/en/latest/FoamGenerator.html
- ThermoWorks, *Oil Smoke Points: Thermal Principles and Temp Chart* — https://www.thermoworks.com/blogs/thermoblog/oil-smoke-point-temps

### Secondary (MEDIUM confidence)
- Cookistry, *All about cooking oil, smoke points* (frying bubbles are the food's water boiling, not the oil) — https://www.cookistry.com/2013/05/cooking-oil-whats-that-smoke.html — corroborates the ThermoWorks framing
- Springer, *Unified spray, foam and air bubbles for particle-based fluids* (abstract; classification into spray/foam/bubbles, post-process framing) — https://link.springer.com/article/10.1007/s00371-012-0697-9

### Tertiary (LOW confidence — flagged, not relied upon)
- All specific tuning constants (emission rate, rise speed, lifetimes, preset densities) — no external source exists at this unit system and scale. Listed in the Assumptions Log; resolved by live UAT.

## Metadata

**Confidence breakdown:**
- Integration design (where each mechanism goes): **HIGH** — every insertion point read in source this session, with line references; no new primitives required
- Physical framing (no-boil, moisture-driven, tBoil value): **HIGH** — primary sources plus the project's own normalized-T mapping
- Architecture (secondary particles, one-way): **HIGH** — locked by PITFALLS #13 and independently confirmed by the standard reference
- Rendering path: **HIGH** — the exact pattern is already shipping for `bodyView` through the same composite
- Perf estimate: **MEDIUM** — arithmetic scaling from measured passes; and the Phase 3 baseline it sits on top of has not been measured yet (A7)
- Tuning constants: **LOW→MEDIUM** — deliberately deferred to live UAT per the project's parameter-manifest discipline

**Research date:** 2026-07-20
**Valid until:** ~30 days — the findings are dominated by this codebase's own structure, which changes only through this project's own commits. Re-verify against Phase 3's final state (plans 03-03/04/05) before planning, since `bodyStruct`, `panel.ts`, and `throwControl.ts` are all still in flight.
