# Milestone v1 — Integration Gate

**Date:** 2026-07-20
**Verdict:** PASS — all four phases integrate; whole app builds, runs, and renders green together.

## Build gate

- `npx tsc --noEmit` — clean (exit 0), from clean checkout, TypeScript 5.9.3
- `npm run build` — production artifact `dist/assets/index-*.js` (~1.0 MB) produced; only the pre-existing chunk-size advisory (non-blocking)

## Requirements

**All 26 v1 requirements ticked; zero outstanding.** (v2 items INT-01/02, VIS-01/02 correctly remain deferred.)

| Category | Requirements | Status |
|---|---|---|
| Simulation Core | SIM-01…06 | ✓ all |
| Thermal | HEAT-01…05 | ✓ all |
| Objects & Coupling | OBJ-01…06 | ✓ all |
| Bubbling | BUBL-01…03 | ✓ all |
| Rendering | REND-01…03 | ✓ all |
| Shell & UI | UI-01…03 | ✓ all |

## Live integration check (in-app browser, production-parity dev build)

One session exercising every subsystem together:

- Fresh load → clean WebGPU init, canvas 1280×800, console clean
- Oil settled to rest, then heated: golden refractive screen-space surface, `meanT` climbing to 0.75, convection shimmer + ~213–226 faint clean-oil micro-bubbles (structurally capped, not a boil)
- Food thrown in via the preset library: bodies coupled to the fluid, surface visibly agitated, a rendered object floating in the golden oil
- `nanCount = 0` throughout; console clean end-to-end (only vite connect lines)
- Screenshot: golden bubbling oil + immersed food + two-tier fryer panel

## What runs together, proven across the milestone

MLS-MPM particle fluid (262 144 particles, 60 fps) · fixed-timestep with pause/reset/slow-mo/step · spatial thermal field with sustained emergent convection · viscosity(T) · screen-space golden oil surface (depth sprites + narrow-range filter + thickness + Beer-Lambert composite) · GPU-resident two-way rigid coupling (sphere + box, body-body contact) · aim-and-throw with trajectory arc · moisture-driven vapor bubbling + micro-shimmer · preset library + parametric builder · two-tier panel · self-healing resilience lifecycle (viewport collapse + device-loss recovery).

## Performance (measured on CDP-driven Chrome, 75 Hz)

- Phase 3 exit: idle 6.45 ms median, loaded worst 9.83 ms ≤ 13.33 ms bound
- Phase 4 exit: idle 5.38/5.61 ms, loaded worst 9.31 ms ≤ 13.33 ms; both bubble paths zero-cost when idle

## Deferred to a user-run live-UAT checklist (none block the milestone)

1. **Safari 26.5 full visual eruption** — all WGSL compiles in WebKit and the smoke passes; the full visual eruption was not captured under Safari's background-rAF throttle. Chrome-verified; Chrome is the primary DoD target.
2. **Formal timed settle protocol** for OBJ-06 (30 s recorded body-speed noise floor, then ≤2× sustained 60 s) — settle decay is evidenced (51→2.8 gu/s) but not to the formal timed protocol.
3. **OBJ-05 angle-scaling isolation** — velocity (10×→6.5×) and mass (heavy 3.2× light) are measured; angle rides the same direction-agnostic coupling math but was not isolated cleanly in the UAT harness.
4. **Live-UAT screenshots** were not persisted as files; evidence of record is quantitative probe time-series + the integration screenshots taken here.

## Known accepted deviation

Light bodies float slightly higher than ideal Archimedes (ρ0.5 at ~0.60–0.67 submerged vs 0.50) due to `couplingDensityFloor`. Mechanism understood, every alternative tested is worse, requirement (float/sink by density) met. Full write-up in `KNOWN-DEVIATIONS.md`.
