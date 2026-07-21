# webgpu-fryer

**A real-time 3D deep fryer where the oil is a true GPU particle fluid — every splash, ripple, bubble, and float/sink behavior emerges from physics, never from scripted animation.**

Runs entirely in the browser on WebGPU compute. Heat the oil, throw food in, and watch it react: convection currents rise, waves propagate, dense objects sink while light ones bob, and moist food erupts into vapor bubbles. Nothing is canned — it all falls out of a real fluid simulation.

> Codename: **Fritadeira** (Portuguese for "fryer").

![Hot golden oil shimmering with faint micro-bubbles](docs/screenshots/01-hot-oil.jpg)

| Food coupled to the oil | The temperature field driving it |
|---|---|
| ![An object floating in the agitated golden oil](docs/screenshots/02-food-in-oil.jpg) | ![Cross-section heatmap showing hot oil and rising convection plumes](docs/screenshots/03-temperature-slice.jpg) |
| Objects splash, float, sink, and bob — all from two-way coupling. | A debug slice of the live temperature field: warm plumes rise from the heater, convection emerges on its own. |

*Real-time captures from the running simulation.*

---

## The idea

The goal was **not** a pretty animation of a fryer. It was a physically driven simulation where the oil's behavior *emerges* from real physics:

- **Dynamic heating** — a spatial temperature field carried by the fluid, so convection currents and hot/cold zones form on their own.
- **Physically true bubbling** — clean cooking oil at frying temperature *doesn't* boil; it shimmers. The dramatic bubbling is water vapor escaping from moist food. This sim models that (moisture-driven vapor nucleation), not a stylized rolling boil.
- **Two-way fluid–rigid coupling** — thrown objects splash, displace oil, float or sink by density, bob, and tumble. The fluid pushes back on them and they push back on the fluid, through the shared simulation grid.
- **Everything runtime-adjustable** — temperature, objects, and simulation parameters all change live, no restart.

A small, telling example of the "emergent, not scripted" philosophy: **a frozen fry dropped into hot oil doesn't spatter immediately.** It locally cools the surrounding oil below boiling, so it sits quietly — then, once it warms up, the surface oil re-crosses 100 °C and it erupts. Nobody coded that sequence; it emerges from the temperature field meeting the moisture-nucleation rule.

## What's inside (the tech)

| Layer | Approach |
|---|---|
| **Fluid** | **MLS-MPM** (Moving Least Squares Material Point Method) — a hybrid particle/grid method, ~262K particles, running as **WebGPU compute** kernels. Chosen over SPH/PBF/FLIP for interactive throughput and native variable-viscosity + grid-hosted temperature. |
| **Compute host & rendering** | **Three.js** (`three/webgpu`) with **TSL** (Three Shading Language) compute nodes — no raw WGSL needed for the hot path. |
| **Oil surface** | **Screen-space fluid rendering** — sphere-impostor depth pass → narrow-range filter → thickness pass → refraction + Beer–Lambert golden absorption + Fresnel composite. The oil reads as continuous liquid, not particles. |
| **Thermal** | Grid-advected temperature field with Boussinesq buoyancy, temperature-dependent viscosity, and sustained Rayleigh–Bénard-style convection (heater + free-surface cooling). |
| **Rigid bodies** | A **GPU-resident 6-DOF integrator** — bodies live on the GPU and couple to the fluid through the simulation grid via mass-weighted momentum exchange (no CPU↔GPU readback in the hot loop; no external physics engine). |
| **Bubbles** | A capped **secondary-particle** system (not a two-phase solver) — moisture nucleates vapor at the food surface; bubbles rise on the real velocity field and pop at the surface. Split pools make "clean oil never becomes a rolling boil" a structural guarantee. |
| **Resilience** | Self-healing lifecycle: survives viewport resize/collapse and GPU device loss with automatic recovery — no reload. |

**Stack:** TypeScript · Three.js `r185` (`three/webgpu` + TSL) · WebGPU compute (WGSL/TSL) · Vite · lil-gui · stats-gl. **No backend, no network, no build-time secrets** — it's a single static page.

## Features

- Real-time 3D fryer basin filled with GPU-simulated oil at ~60 fps
- Live oil-temperature dial with immediate, emergent consequences (viscosity, shimmer, convection)
- **Aim-and-throw** insertion: drag to control entry velocity and angle, with a live trajectory preview arc — splash scales with velocity and mass
- **Preset food library** (floaters, dense sinkers, a moist/frozen eruptor) plus a **custom object builder** (shape, size, density, moisture, temperature)
- Physically true bubbling: faint clean-oil shimmer vs. vigorous vapor eruption from moist food, fading as moisture depletes
- Screen-space golden oil rendering, with debug views (raw particles, velocity field, temperature heatmap slice)
- Full time controls: pause / resume / reset / slow-motion / single-step
- A two-tier control panel — fryer controls up front, solver internals tucked into a collapsed debug section

## Requirements

A **WebGPU-capable browser** — recent Chrome / Edge, or Safari 26+. Tuned for an Apple Silicon Mac at ~60 fps (the simulation resolution is budgeted to one machine, not to broad hardware). Without WebGPU, the app shows a clear "requires WebGPU" message instead of a blank canvas.

## Running it

```bash
npm install
npm run dev      # Vite dev server; open the printed localhost URL in a WebGPU browser
```

Build a static bundle:

```bash
npm run build    # tsc typecheck + vite build → dist/
npm run preview  # serve the production build
```

## Project structure

```
src/
  main.ts                  # boot, frame loop, resilience lifecycle, wiring
  sim/mlsMpmSimulator.ts   # the MLS-MPM compute core: fluid + thermal + coupling + bubbles
  sim/sdf.ts               # analytic SDFs + quaternion helpers for rigid bodies
  controls/timeControl.ts  # fixed-timestep loop, pause/reset/slow-mo/step
  controls/throwControl.ts # aim-and-throw + trajectory preview arc
  render/                  # fluidSurface (screen-space), bodyView, bubbleView, basin, debug views
  ui/panel.ts              # lil-gui two-tier panel + stats HUD
  objects/presets.ts       # food preset library + object schema
.planning/                 # the full build journal — research, phase plans, and live-UAT reports
```

The `.planning/` directory is worth a look if you're curious how this was built: it holds the domain research, per-phase plans, verification reports, performance measurements, and honest notes on trade-offs and known deviations.

## Status

**v1.0 — complete.** All planned v1 capabilities are implemented and verified live in-browser (screenshot-burst UAT confirming genuine animation, not just a compiling build). Performance holds within budget: worst-case simulation step ~9–10 ms against a 13.33 ms (75 Hz) frame budget, with headroom to spare.

A couple of honest caveats (see [`.planning/KNOWN-DEVIATIONS.md`](.planning/KNOWN-DEVIATIONS.md)):

- Light bodies float slightly higher than ideal Archimedes (~0.6 vs 0.5 submerged fraction) as a side effect of the light-body coupling parameter. Float/sink behavior is correct; only the exact equilibrium depth is off.
- Safari support is compile/smoke-verified; the primary verified target is Chrome.

Potential v2 directions: cooking visuals (browning/crisping), stirring/utensil interaction, physically-synthesized sizzle audio, and more object primitives.

## Acknowledgements

Built on the shoulders of the browser WebGPU fluid community — in particular matsuoka-601's **[Splash](https://github.com/matsuoka-601/Splash)** and **[WebGPU-Ocean](https://github.com/matsuoka-601/WebGPU-Ocean)** (MLS-MPM + screen-space rendering references), holtsetio's **[flow](https://github.com/holtsetio/flow)** (MLS-MPM in Three.js TSL), and the official Three.js `webgpu_compute_particles_fluid` example.

---

*A personal project, built for the joy of watching real physics cook.*
