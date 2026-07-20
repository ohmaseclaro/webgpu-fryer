# Fritadeira

## What This Is

A web page hosting a real-time 3D simulation of a deep fryer: a rectangular fryer basin filled with cooking oil, simulated as a true GPU particle fluid. The user controls oil temperature and throws objects in; every splash, ripple, bubble, and float/sink behavior emerges from the physics simulation rather than being predefined animation. Built primarily for the author, tuned to run at ~60fps on an Apple Silicon Mac.

## Core Value

The oil's behavior emerges naturally from real physical simulation — heating, convection, bubbling, splashing, buoyancy, and wave propagation are all simulated, never canned.

## Requirements

### Validated

<!-- All v1 requirements shipped and live-verified across phases 1-4 (milestone v1.0, 2026-07-20). -->

- ✓ Real-time 3D scene: rectangular fryer filled with oil, rendered in the browser — Phase 1
- ✓ GPU particle-based fluid simulation (MLS-MPM, 262144 particles at 60fps) running on WebGPU compute — Phase 1
- ✓ Spatial temperature field advected with the fluid — sustained emergent Rayleigh–Bénard convection; cold objects create local cool zones — Phase 2/3
- ✓ Adjustable temperature control that immediately affects the simulation — Phase 2
- ✓ Physically true bubbling: clean hot oil shimmers with faint micro-bubbles; vigorous eruption from water vapor when moist objects enter (structurally never a rolling boil) — Phase 4
- ✓ Visual and physical changes driven by oil temperature (viscosity(T), shimmer, convection intensity) — Phase 2
- ✓ Aim-and-throw object insertion: drag controls entry velocity and angle; splash scales with velocity and mass — Phase 3
- ✓ Preset object library with tuned physical properties (5 food presets: floater/sinker/eruptor + more) — Phase 4
- ✓ Custom object builder: parametric primitives (sphere/box, size, density, moisture, temperature) — Phase 4
- ✓ Two-way fluid–rigid-body coupling: emergent splashes, float/sink by density, displacement, bobbing, body-body contact — Phase 3
- ✓ Runtime-adjustable parameters (temperature, objects) without restarting — all phases

### Active

(None — v1.0 milestone complete)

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
| Full GPU particle fluid on WebGPU over heightfield/shallow-water hybrid | Most emergent realism; user prioritizes physical accuracy over compatibility | ✓ Good — MLS-MPM (not FLIP/PBF), 262144 particles at 60fps |
| Spatial temperature field advected with the fluid, not a bulk scalar | Convection, hot/cold zones, and object cooling emerge naturally | ✓ Good — sustained convection cells; frozen food locally cools oil (unscripted) |
| Physically true bubbling (moisture-driven) over stylized rolling boil | Accuracy is the stated goal; clean oil shimmers, food makes it erupt | ✓ Good — structural split pool makes "never a rolling boil" a hard invariant |
| Presets + custom parametric builder for objects; no arbitrary mesh import | Covers "arbitrary objects" intent without generalized mesh–fluid coupling | ✓ Good — sphere+box, 5 presets + builder (capsule/cylinder deferred, additive) |
| Aim-and-throw insertion with velocity/angle control | Entry velocity and angle are explicit requirements; throwing exercises them | ✓ Good — linear velocity mapping, trajectory arc, splash scales with velocity/mass |
| Oil is the star — no cooking visuals in v1 | Focus the realism budget on the fluid | ✓ Good — held; browning/crisping remain v2 |
| GPU-resident 6-DOF coupling integrator, Rapier NOT installed | Avoid CPU-GPU readback latency at splash/settle moments | ✓ Good — contact needs ~50 lines, coupling ~10× cheaper than estimated |
| couplingDensityFloor for light-body buoyancy | Pure mass-share delivers only ~25% of needed buoyancy | ⚠️ Revisit — floaters ride ~0.6 submerged vs ideal 0.5; see KNOWN-DEVIATIONS.md |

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
