# Requirements: Fritadeira

**Defined:** 2026-07-19
**Core Value:** The oil's behavior emerges naturally from real physical simulation — heating, convection, bubbling, splashing, buoyancy, and wave propagation are all simulated, never canned.

## v1 Requirements

### Simulation Core

- [x] **SIM-01**: User sees a real-time 3D rectangular fryer basin filled with oil, running at ~60fps on the target Apple Silicon Mac
- [x] **SIM-02**: Oil is a GPU particle fluid (MLS-MPM-class) computed on WebGPU at the empirically measured particle budget
- [x] **SIM-03**: Oil at rest stays at rest — no visible volume drift, energy injection, or particle explosion over a 10-minute soak
- [x] **SIM-04**: User can pause, resume, and reset to clean oil without reloading the page
- [x] **SIM-05**: User can slow time (slow-motion) and single-step the simulation while paused
- [x] **SIM-06**: User without WebGPU sees a clear "requires WebGPU" message instead of a blank canvas

### Thermal

- [x] **HEAT-01**: User can adjust oil temperature with a control and the simulation responds immediately, without restart
- [x] **HEAT-02**: Temperature is a spatial field carried by the fluid — convection currents emerge from heating-element warmth, not scripted motion
- [x] **HEAT-03**: Oil viscosity and surface motion visibly change with temperature (cold oil is sluggish, hot oil shimmers)
- [x] **HEAT-04**: Cold or frozen objects create local cool zones that the fluid carries and mixes away
- [x] **HEAT-05**: User can toggle a temperature heatmap debug view to see the field directly

### Objects & Coupling

- [x] **OBJ-01**: User can aim and throw objects by dragging (modifier key), controlling entry velocity and angle; plain drag orbits the camera
- [x] **OBJ-02**: User sees a trajectory preview arc while aiming a throw
- [x] **OBJ-03**: User can pick from a preset object library with tuned mass, density, size, shape, moisture, and initial temperature — including at least one floater, one dense sinker, and one moist/frozen eruptor
- [x] **OBJ-04**: User can build a custom object from parametric primitives (shape, size, density, moisture, temperature)
- [x] **OBJ-05**: Object entry produces splash and waves that scale with entry velocity, angle, and mass (two-way coupling)
- [x] **OBJ-06**: Objects float or sink according to density and interact continuously with the oil while immersed (bobbing, displacement, drag)

### Bubbling

- [x] **BUBL-01**: Clean hot oil shows convection shimmer and faint micro-bubbles only — no stylized rolling boil
- [x] **BUBL-02**: Moist objects erupt vapor bubbles at a rate driven by their moisture reserve and local oil temperature
- [x] **BUBL-03**: Bubbling from an object fades as its moisture depletes

### Rendering

- [x] **REND-01**: Oil surface is rendered screen-space as a continuous liquid with refraction/absorption — it reads as oil, not particles
- [x] **REND-02**: User can toggle between surface rendering and raw particle view
- [x] **REND-03**: User can toggle a velocity-field debug view (vectors or streamlines)

### Shell & UI

- [x] **UI-01**: User can orbit and zoom the camera, constrained to sensible bounds (no clipping under the floor or into the basin)
- [x] **UI-02**: User has a two-tier parameter panel: physical controls (temperature, objects, time scale) up front; solver internals in a collapsed debug section
- [x] **UI-03**: User sees FPS, particle count, and sim-step timing stats

## v2 Requirements

### Interaction

- **INT-01**: User can stir the oil or grab immersed objects with a utensil (moving-boundary coupling)
- **INT-02**: Physically-synthesized sizzle audio driven by bubble events

### Visuals

- **VIS-01**: Cooking visuals — objects brown/crisp as they fry
- **VIS-02**: Bubble-nucleation debug view for tuning moisture physics

## Out of Scope

| Feature | Reason |
|---------|--------|
| Save/share/gallery backend | Single-user local sim; macOS screen recording covers sharing |
| Broad hardware/mobile support, quality ladder | Tuned for one Apple Silicon Mac; capping to weak GPUs caps realism |
| Arbitrary mesh import | Generalized mesh–fluid coupling is a research project; parametric primitives cover the intent |
| Multiphase oil+water fluid | 700:1 density-ratio two-phase solve is research-grade; moisture-in-food delivers the drama physically correctly |
| Exposing every solver constant to users | Breaks the "this is real" claim; debug folder holds internals |
| WebGL2 fallback renderer | WebGPU is a hard constraint; detection message suffices |

## Definition of Done

No requirement is Complete on build success alone. Final acceptance requires live in-app-browser UAT by the agent: app running, sequential screenshots ~1s apart confirming the simulation genuinely animates, interactive controls exercised, console clean. See PROJECT.md Constraints → Verification.

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| SIM-01 | Phase 1 | Complete |
| SIM-02 | Phase 1 | Complete |
| SIM-03 | Phase 1 | Complete |
| SIM-04 | Phase 1 | Complete |
| SIM-05 | Phase 1 | Complete |
| SIM-06 | Phase 1 | Complete |
| REND-03 | Phase 1 | Complete |
| UI-01 | Phase 1 | Complete |
| UI-03 | Phase 1 | Complete |
| HEAT-01 | Phase 2 | Complete |
| HEAT-02 | Phase 2 | Complete |
| HEAT-03 | Phase 2 | Complete |
| HEAT-05 | Phase 2 | Complete |
| REND-01 | Phase 2 | Complete |
| REND-02 | Phase 2 | Complete |
| OBJ-01 | Phase 3 | Complete |
| OBJ-02 | Phase 3 | Complete |
| OBJ-05 | Phase 3 | Complete |
| OBJ-06 | Phase 3 | Complete |
| HEAT-04 | Phase 3 | Complete |
| BUBL-01 | Phase 4 | Complete |
| BUBL-02 | Phase 4 | Complete |
| BUBL-03 | Phase 4 | Complete |
| OBJ-03 | Phase 4 | Complete |
| OBJ-04 | Phase 4 | Complete |
| UI-02 | Phase 4 | Complete |

**Coverage:**
- v1 requirements: 26 total
- Mapped to phases: 26
- Unmapped: 0 ✓

---
*Requirements defined: 2026-07-19*
*Last updated: 2026-07-19 after roadmap creation (traceability populated)*
