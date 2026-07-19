# Fritadeira

## What This Is

A web page hosting a real-time 3D simulation of a deep fryer: a rectangular fryer basin filled with cooking oil, simulated as a true GPU particle fluid. The user controls oil temperature and throws objects in; every splash, ripple, bubble, and float/sink behavior emerges from the physics simulation rather than being predefined animation. Built primarily for the author, tuned to run at ~60fps on an Apple Silicon Mac.

## Core Value

The oil's behavior emerges naturally from real physical simulation — heating, convection, bubbling, splashing, buoyancy, and wave propagation are all simulated, never canned.

## Requirements

### Validated

(None yet — ship to validate)

### Active

- [ ] Real-time 3D scene: rectangular fryer filled with oil, rendered in the browser
- [ ] GPU particle-based fluid simulation (FLIP/PBF-class) running on WebGPU compute
- [ ] Spatial temperature field advected with the fluid — heat rises from the heating element, convection currents emerge, cold objects create local cool zones
- [ ] Adjustable temperature control that immediately affects the simulation
- [ ] Physically true bubbling: clean hot oil shimmers with faint micro-bubbles from convection; vigorous bubbling erupts from water vapor when moist objects enter
- [ ] Visual and physical changes driven by oil temperature (viscosity, shimmer, convection intensity)
- [ ] Aim-and-throw object insertion: drag to control entry velocity and angle — hard flick makes a big splash, gentle lower makes a small ripple
- [ ] Preset object library with tuned physical properties (mass, density, size, shape, moisture, initial temperature)
- [ ] Custom object builder: user-adjustable primitives (shape, size, density, moisture, temperature)
- [ ] Two-way fluid–rigid-body coupling: splashes and waves on entry, floating or sinking by density, oil displacement, continuous interaction while immersed
- [ ] Runtime-adjustable parameters (temperature, objects) without restarting the simulation

### Out of Scope

- Cooking visuals (browning, crisping, moisture-depletion appearance) — the oil is the star; all realism budget goes to fluid behavior. Revisit post-v1.
- Broad browser/hardware compatibility — WebGPU required; tuned for one Apple Silicon Mac, not mid-range laptops or mobile.
- Truly arbitrary user-supplied meshes — presets plus parametric primitives cover the need without generalized mesh coupling.
- Multiplayer/sharing/persistence — it's a local interactive simulation page.

## Context

- Greenfield project in an empty repository (`fritadeira` — Portuguese for "fryer").
- The user's phrasing that matters most: "not just a visual animation, but a physically driven real-time simulation where the oil's behavior emerges naturally from the simulation rather than being predefined."
- User suggested Rapier for rigid-body physics but explicitly prefers a dedicated fluid simulation approach if more appropriate — the fluid sim choice leads; the rigid-body engine must couple with it (two-way coupling is the hard problem).
- Physically accurate frying detail adopted after discussion: cooking oil at frying temperature does not boil — dramatic bubbling is water vapor escaping from moist food. The simulation models this (moisture-driven bubble nucleation) rather than a stylized rolling boil.
- Target environment: the author's Apple Silicon Mac, current WebGPU-capable browser (Chrome/Edge/Safari). Particle counts and grid resolution are budgeted against this single machine at ~60fps.

## Constraints

- **Tech**: WebGPU compute required — full GPU particle fluid was chosen over a WebGL2-compatible heightfield hybrid for maximum emergent realism.
- **Performance**: ~60fps on the author's Apple Silicon Mac — simulation resolution is tuned to this budget, not to broad hardware.
- **Realism**: Physical accuracy is the top priority; when fidelity and convenience conflict, fidelity wins within the real-time budget.
- **Verification**: Nothing is "done" on claims alone. Final acceptance requires live UAT by the agent in the in-app browser: launch the app, capture a burst of screenshots ~1s apart to confirm the simulation is actually animating (bubbles moving, waves propagating), exercise the temperature control and object drops, and check the console for errors. Static "it compiles" or a single screenshot is not sufficient.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Full GPU particle fluid (FLIP/PBF-class) on WebGPU over heightfield/shallow-water hybrid | Most emergent realism; user prioritizes physical accuracy over compatibility | — Pending |
| Spatial temperature field advected with the fluid, not a bulk scalar | Convection, hot/cold zones, and object cooling emerge naturally | — Pending |
| Physically true bubbling (moisture-driven) over stylized rolling boil | Accuracy is the stated goal; clean oil shimmers, food makes it erupt | — Pending |
| Presets + custom parametric builder for objects; no arbitrary mesh import | Covers "arbitrary objects" intent without generalized mesh–fluid coupling | — Pending |
| Aim-and-throw insertion with velocity/angle control | Entry velocity and angle are explicit requirements; throwing exercises them | — Pending |
| Oil is the star — no cooking visuals in v1 | Focus the realism budget on the fluid | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-07-19 after initialization (added live-UAT verification constraint)*
