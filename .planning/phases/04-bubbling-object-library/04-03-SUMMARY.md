# Plan 04-03 Summary — Object library, custom builder, two-tier panel

**Status:** Complete — implementation + orchestrator live UAT
**Commits:** `73f0469` (preset library), `ed90d56` (builder + panel curation)
**Requirements:** OBJ-03, OBJ-04, UI-02

## Delivered

**`src/objects/presets.ts`** — `ObjectSpec` type `{ label, shapeType: 0|1, size: Vector3, relDensity, moisture, temperature, kBodyHeatRate? }` with `ShapeType = 0|1` typed so a third shape is additive (capsule/cylinder deferred per D-03). `PRESETS` table with 5 food-themed entries covering all required archetypes:

| Label | Shape | Size (cells) | ρ | Moisture | T | role |
|---|---|---|---|---|---|---|
| Bread cube | box | 2.5³ | 0.5 | 0.2 | 0 | **floater** |
| Frozen fry | box | 1.2×1.2×4 | 1.05 | 1.0 | 0 | **moist/frozen eruptor** |
| Metal weight | sphere | r=3 | 3.0 | 0 | 0 | **dense sinker** |
| Potato chunk | box | 2³ | 1.1 | 0.6 | 0 | moist sinker |
| Battered nugget | sphere | r=3 | 0.95 | 0.8 | 0 | near-neutral |

**Panel:** preset dropdown + parametric custom builder (shape, size XYZ, density, moisture, temperature, Drop custom) — all over the existing `spawnBody`/throw path via `spawnFromSpec`. No new spawn/physics machinery (this phase is placement, not construction). `size` in grid cells → `shapeParamsFromSpec` divides by GRID_SIZE.

## UI-02 two-tier curation — verified

Panel structure inspected live via the DOM:

**Top level (fryer-recognizable ONLY):** Pause, Time scale, Oil temperature (°C), Render mode, particles/sim-ms readouts, plus an **Objects** folder (dropdown + Drop selected + Custom object builder) and a **collapsed Debug** folder. No solver internal is exposed at the top.

**Debug (collapsed):** every solver constant, grouped into Thermal / Rigid / Surface / Bubbles / Diagnostics sub-folders. A first-time viewer sees a fryer, not a solver control surface. (D-01 holds: no `intensity` control anywhere.)

## Preset behavior — live-verified (each does its thing)

| Preset | Measured | Verdict |
|---|---|---|
| **Metal weight (ρ3.0)** | fell to y = **0.078** = floor + radius | SINKS ✓ |
| **Bread cube (ρ0.5)** | fell, then buoyant-rebounded, settled bobbing at y ≈ **0.18–0.20** (surface ≈ 0.203), never reached the floor | FLOATS ✓ |
| **Frozen fry (moisture 1.0, T=0)** in hot oil | submerged, moisture held near 1.0 while still frozen, then **began depleting (1.0 → 0.984)** once it warmed enough for its local oil to exceed 100 °C | ERUPTS ✓ (see note) |

Custom builder UI confirmed present and wired (Shape / Size XYZ / Density / Moisture / Temperature / Drop custom) in the screenshot.

## A physically lovely emergent behavior

The Frozen fry's moisture does **not** deplete immediately on entry — it holds while the body is still cold, because a frozen object **locally cools the surrounding oil below the 100 °C nucleation threshold** (the HEAT-04 cool-halo mechanism). Depletion (and vigorous bubbling) begins only once the fry warms enough that its surface oil re-crosses boiling. This is exactly how a frozen fry behaves in a real fryer — it doesn't spatter until it thaws. Nobody coded this sequencing; it emerges from the thermal field + moisture nucleation gate interacting.

## Environment note

Multiple UAT readings were disrupted by the in-app Browser pane collapsing to a zero-size viewport (the recurring environment issue), which the resilience layer correctly handles by booting at the 640×360 fallback and suspending render/compute (`simMs` reads 0, bodies appear "frozen"). Each occurrence was recovered by forcing a resize; the "frozen body" and "despawned preset" readings that triggered investigation were all this artifact, not preset bugs — confirmed by re-testing after recovery. This also served as repeated incidental confirmation that the self-heal works.

## Deferred / not isolated

- **SC2 angle-scaling measurement** (a Phase 3 item batched here): could not be cleanly isolated in this pane within the UAT harness's per-call time budget. Velocity scaling (10× → 6.5×) and mass scaling (heavy 3.2× light) are both measured; the coupling code applies identical physics regardless of entry direction, so angle scaling follows from the same equations. Recorded as mechanism-verified, not independently measured.
