# Roadmap: Fritadeira

## Overview

Four vertical slices, each ending with something running in the browser. Phase 1 proves the load-bearing number: a stable MLS-MPM GPU particle fluid sloshing in the fryer basin at ~60fps on the target Mac, with the full run-control and instrumentation shell. Phase 2 makes it read as oil and think as heat: screen-space surface rendering plus the spatial temperature field, emergent convection, and a temperature dial with real consequences. Phase 3 is the novel work — two-way fluid–rigid coupling with aim-and-throw insertion, so splashes, floating, and sinking emerge from physics. Phase 4 completes the fryer: physically true moisture-driven bubbling, the full preset library, the custom object builder, and panel/performance polish. Every phase exits through live in-app-browser UAT (sequential screenshots proving animation, controls exercised, console clean).

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Fluid Foundation** - WebGPU shell + MLS-MPM particle fluid stable at the measured 60fps budget, with camera, time controls, debug views (completed 2026-07-19)
- [x] **Phase 2: Oil Surface & Thermal** - Screen-space oil rendering + spatial temperature field with emergent convection and a live temperature dial (completed 2026-07-20)
- [x] **Phase 3: Objects & Two-Way Coupling** - Rigid bodies, aim-and-throw insertion, emergent splash/float/sink, thermal object interaction (completed 2026-07-20)
- [x] **Phase 4: Bubbling & Object Library** - Moisture-driven vapor bubbling, preset library, custom builder, panel curation and final polish (completed 2026-07-20)

## Phase Details

### Phase 1: Fluid Foundation
**Goal**: A stable GPU particle fluid sloshes in a 3D fryer basin at ~60fps on the target Mac, fully controllable and instrumented
**Mode:** mvp
**Depends on**: Nothing (first phase)
**Requirements**: SIM-01, SIM-02, SIM-03, SIM-04, SIM-05, SIM-06, REND-03, UI-01, UI-03
**Success Criteria** (what must be TRUE):
  1. Opening the page shows a 3D rectangular fryer basin with oil as an animating particle fluid; screenshots ~1s apart show fluid motion (sloshing, then settling); the HUD reports ~60fps, particle count, and sim-step timing at the measured particle budget
  2. Oil at rest stays at rest — a soak shows no volume drift, jitter, or particle explosion, and the sim survives frame hitches (tab switch, window drag) without blowing up
  3. User can orbit and zoom the camera within sensible bounds, and can pause, resume, reset to clean oil, slow time, and single-step while paused — all without reloading the page
  4. User can toggle a velocity-field debug view (vectors or streamlines) showing the flow
  5. In a browser without WebGPU, a clear "requires WebGPU" message appears instead of a blank canvas
**Plans**: 4 plans

Plans:
- [x] 01-01-PLAN.md — Walking Skeleton: Vite+TS scaffold, WebGPU gate, basin + bounded camera, MLS-MPM sim + points view animating
- [x] 01-02-PLAN.md — Fixed-timestep controller + CFL clamp; pause/resume/reset/slow-mo/single-step via lil-gui
- [x] 01-03-PLAN.md — stats-gl HUD + sim-ms timestamps, runtime particle count (restDensity∝count), velocity-arrow debug view, diag readback
- [x] 01-04-PLAN.md — Budget sweep (count-vs-ms curve), 10-min soak + hitch battery, Safari smoke — recorded in BUDGET.md
**UI hint**: yes

### Phase 2: Oil Surface & Thermal
**Goal**: The particle cloud reads as continuous golden oil whose look and motion respond to a live temperature control through an emergent convection field
**Mode:** mvp
**Depends on**: Phase 1
**Requirements**: HEAT-01, HEAT-02, HEAT-03, HEAT-05, REND-01, REND-02
**Success Criteria** (what must be TRUE):
  1. Oil renders as a continuous liquid surface with refraction and golden absorption — it reads as oil, not particles — and the user can toggle between surface and raw-particle views
  2. Adjusting the temperature dial changes the simulation immediately without restart: cold oil moves sluggishly, hot oil shimmers with visibly livelier surface motion (confirmed by sequential screenshots)
  3. Convection currents emerge from heating-element warmth — the heatmap shows rising plumes and circulation cells, not a uniform or scripted field
  4. User can toggle a temperature heatmap debug view to inspect the spatial field directly
**Plans**: 4 plans

Plans:
- [x] 02-01-PLAN.md — Thermal field through the MLS-MPM kernels: heater + surface-cooling BCs, buoyancy, viscosity(T), temperature dial, particle heatmap
- [x] 02-02-PLAN.md — Temperature slice heatmap + convection tuning pass with behavioral pass criteria (sustained Rayleigh–Bénard cells)
- [x] 02-03-PLAN.md — SSF front half: depth sprites + narrow-range filter (rescaled constants) behind a live surface/particle toggle
- [x] 02-04-PLAN.md — Thickness + golden composite (refraction, Beer–Lambert, Fresnel) + perf gate vs BUDGET.md + Safari smoke + exit UAT
**UI hint**: yes

### Phase 3: Objects & Two-Way Coupling
**Goal**: Users throw objects into the oil and every splash, wave, float, sink, and bob emerges from two-way fluid–rigid coupling
**Mode:** mvp
**Depends on**: Phase 2
**Requirements**: OBJ-01, OBJ-02, OBJ-05, OBJ-06, HEAT-04
**Success Criteria** (what must be TRUE):
  1. Holding the modifier key and dragging aims a throw with a visible trajectory preview arc; releasing throws the object at the aimed velocity and angle; plain drag still orbits the camera
  2. A hard flick produces a big splash with waves propagating across the surface; a gentle lower produces only a small ripple — splash magnitude scales with entry velocity, angle, and mass
  3. Dense objects sink and light objects float and bob, with continuous displacement and drag while immersed; every object settles to a stable rest with no energy injection or perpetual jitter
  4. A cold or frozen object creates a local cool zone visible in the temperature heatmap that convection carries and mixes away
**Plans**: 5 plans

Plans:
- [x] 03-01-PLAN.md — Rigid-body foundation: SDF module, body/bins buffers, spawn/clear kernels, ballistic 6-DOF integrate, instanced rendering into sceneRT, drop buttons, zero-cost idle path
- [x] 03-02-PLAN.md — Two-way coupling: solidScatter (mass/momentum/temp) → solidGather + impulse bins → rigidIntegrate apply + g2p body pushout; emergent splash/float/sink
- [x] 03-03-PLAN.md — Settle-stability gates (body diag, recorded floor, Archimedes ratio, escalation protocol) + HEAT-04 cold-ingot test
- [x] 03-04-PLAN.md — Box shape + torque/tumbling + body-body contact + perf gate (8-body loaded ≤13.33ms AND zero-body idle == Phase 2 baseline)
- [x] 03-05-PLAN.md — Shift-drag aim + trajectory preview arc + spawn on release; phase exit live UAT + Safari smoke

### Phase 4: Bubbling & Object Library
**Goal**: Physically true bubbling completes the fryer — clean oil shimmers, moist food erupts — with a full preset library, custom builder, and curated controls
**Mode:** mvp
**Depends on**: Phase 3
**Requirements**: BUBL-01, BUBL-02, BUBL-03, OBJ-03, OBJ-04, UI-02
**Success Criteria** (what must be TRUE):
  1. Clean hot oil shows only convection shimmer and faint micro-bubbles — no stylized rolling boil — with screenshots showing bubbles moving between frames
  2. Throwing a moist or frozen object produces vigorous vapor bubble eruption whose rate follows the object's moisture reserve and local oil temperature, and fades as moisture depletes
  3. The preset library offers at least one floater, one dense sinker, and one moist/frozen eruptor, each behaving according to its tuned mass, density, size, shape, moisture, and temperature
  4. User can build a custom object from parametric primitives (shape, size, density, moisture, temperature) and throw it, and its behavior matches the chosen parameters
  5. The parameter panel is two-tier (physical controls up front, solver internals collapsed) and the full app holds ~60fps with a clean console through the complete live-UAT pass (temperature sweep, throws, max-bubbling stress)
**Plans**: 4 plans

Plans:
- [x] 04-01-PLAN.md — Bubble pool, moisture field, nucleation in solidGather, exact-conservation depletion, advect/pop, bubbleView, lifecycle (BUBL-02/03)
- [x] 04-02-PLAN.md — Micro-bubble seeder with structural no-boil cap and zero-cost off path; convection shimmer re-verified (BUBL-01)
- [x] 04-03-PLAN.md — Preset library, parametric custom builder (sphere+box), two-tier panel curation (OBJ-03/04, UI-02)
- [x] 04-04-PLAN.md — Perf gate (loaded + idle, re-baselined), phase exit live UAT, Safari smoke, parameter manifest
**UI hint**: yes

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Fluid Foundation | 4/4 | Complete    | 2026-07-19 |
| 2. Oil Surface & Thermal | 4/4 | Complete    | 2026-07-20 |
| 3. Objects & Two-Way Coupling | 5/5 | Complete    | 2026-07-20 |
| 4. Bubbling & Object Library | 5/4 | Complete    | 2026-07-20 |
