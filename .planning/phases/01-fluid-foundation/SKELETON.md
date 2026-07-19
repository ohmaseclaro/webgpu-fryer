# Walking Skeleton — Fritadeira

**Phase:** 1
**Generated:** 2026-07-19

## Capability Proven End-to-End

Opening the local dev-server page in a WebGPU browser shows a 3D fryer basin in which oil — a real MLS-MPM GPU particle fluid — sloshes and settles, viewed through a bounded orbit camera.

This exercises the full stack: Vite+TS build → three/webgpu renderer init → TSL compute kernels writing GPU storage buffers → buffer-driven rendering → user interaction (camera), with the WebGPU-detection gate as the failure path.

## Architectural Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Framework | Three.js 0.185.1 via `three/webgpu` + TSL compute (no raw WGSL) | r185 ships a working MLS-MPM TSL example; scene/camera/lighting free; `wgslFn` remains the escape hatch (research: not needed in Phase 1) |
| Simulation | MLS-MPM, official-example unit system (normalized [0,1] positions, 64³ grid, stiffness 50, restDensity 1.5 @ 32768 ref count, viscosity 0.1, fixed-point 1e7, workgroup 64) | Constants proven in the pinned release; never mix with flow's grid-unit constants |
| Data layer | GPU storage buffers only (particle struct + atomic grid + decoded float grid), pre-allocated at MAX_PARTICLES = 262144; CPU sees only a ~32-byte diag readback | Readback is the classic fluid-perf killer; everything mutable stays GPU-resident |
| Frame loop | Fixed dt = 1/60, accumulator capped at 2 steps/frame, backlog dropped, `Timer.connect(document)`; CFL clamp in g2p | References tie dt to rAF and explode on hitches; refresh-rate independence for ProMotion |
| Time controls | Pause gate + dt-scaling slow-mo + single-step + GPU init-kernel reset (deterministic) | No CPU re-upload; reset and determinism come free from the init kernel |
| Build/tooling | Vite 8.1.5 + TypeScript 7.0.2, `tsc --noEmit` as typecheck gate | Ecosystem standard for this stack; Vite doesn't typecheck |
| UI shell | lil-gui (single owner: `src/ui/panel.ts`) + stats-gl (trackGPU/trackCPT) | Locked by stack research; stats-gl gives compute-pass ms without custom plumbing |
| Deployment target | Local `npm run dev` only (single-user toy, no backend, no hosting) | Project scope excludes any server |
| Directory layout | Flat: `src/main.ts`, `src/sim/`, `src/render/`, `src/controls/`, `src/ui/` — one simulator class, one file per view | Research-prescribed; later phases add files (surface renderer, thermal, coupling) without restructuring |

## Stack Touched in Phase 1

- [ ] Project scaffold (Vite vanilla-ts, pinned deps, tsconfig types)
- [ ] Failure path — WebGPU detection gate with clear message
- [ ] Compute — 5 MLS-MPM kernels + init kernel + diag reduction on real GPU buffers
- [ ] Rendering — buffer-driven points view + basin mesh + velocity arrows
- [ ] UI — orbit camera, lil-gui time controls, stats HUD, count slider
- [ ] Local full-stack run command: `npm run dev` (documented in package.json scripts)

## Out of Scope (Deferred to Later Slices)

- Screen-space oil surface rendering, temperature field, viscosity(T) (Phase 2)
- Rigid bodies, throwing, two-way coupling — **no Rapier install until the Phase 3 trigger fires** (STATE.md locked decision)
- Vapor bubbles (secondary particles, Phase 4), preset library, custom builder, two-tier panel curation (Phase 4)
- Device-loss pipeline rebuild (log-and-message skeleton only this phase; hardened in Phase 4)
- f16/shader optimizations, non-cubic grid (tuning options, not skeleton decisions)

## Subsequent Slice Plan

Each later phase adds a vertical slice on top of this skeleton without altering its architectural decisions:

- Phase 2: temperature on particles + Boussinesq convection + screen-space oil surface (viscosity(T) is one line in p2g2's stress term)
- Phase 3: analytic-SDF rigid bodies coupled at grid nodes + aim-and-throw (diag readback pattern from Phase 1 becomes the coupling readback)
- Phase 4: secondary-particle bubbles + object library/builder + panel curation + device-loss hardening
