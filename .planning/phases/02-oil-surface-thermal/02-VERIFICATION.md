---
phase: 02-oil-surface-thermal
verified: 2026-07-20T00:40:00Z
status: human_needed
score: 6/6 requirement machineries verified in source (visual/temporal acceptance deferred to live UAT)
overrides_applied: 0
human_verification:
  - test: "Surface mode reads as continuous golden oil (REND-01)"
    expected: "Launch app in surface mode; oil looks like a continuous amber/golden liquid — refraction of the basin through it, deepening amber where thick, bright Fresnel rim at grazing angles, moving specular glints, correct wall occlusion. NOT visible particles."
    why_human: "Beer-Lambert/Fresnel/in-scatter/PMREM machinery is all present and wired, but 'reads as gold, not particles' is a subjective visual judgment only the browser can confirm."
  - test: "Live temperature dial changes surface motion immediately, no restart (HEAT-01 + HEAT-03)"
    expected: "Drag the 'Oil temperature (°C)' dial 20→200 while running: within seconds the surface goes from static/sluggish relief to visibly livelier shimmer with reorganizing undulation and moving specular bands. Dial back to 20: motion calms. No reload."
    why_human: "heaterTempUniform write path is a uniform (immediate, no reload) and mu(T) viscosity is in-kernel, but the SUMMARY itself admits global pixel-diff cannot separate hot vs cold (~5-8% both, AA/sparkle dominated) — the difference is structural (moving vs static relief). Needs a human eye on sequential frames."
  - test: "Emergent convection cells sustained over minutes (HEAT-02) — the phase's make-or-break"
    expected: "Toggle 'Temperature slice' heatmap, set dial 200, let it heat. The slice should show distinct rising warm plume columns alternating with pale cooled troughs (cell structure, NOT a uniform-hot field or flat gradient), with the layout alive/changing frame-to-frame, and it should PERSIST for minutes (SUMMARY claims 6.5 min) rather than washing out to uniform gold."
    why_human: "Both boundary conditions (heater floor + free-surface cooling) and the tuned committed defaults (buoyancy 40 / kHeat 6 / kCool 6 / alpha 1) are verified in source and are structurally correct for Rayleigh-Bénard. Whether cells actually emerge AND stay non-uniform over minutes is a temporal visual observation that cannot be derived from source. This is the single highest-value live check."
  - test: "Both heatmap debug views toggle and show real field (HEAT-05)"
    expected: "'Particle colors' dropdown → temperature shows blue→gold→red-orange ramp on hot fluid; 'Temperature slice' toggle shows the grid field with a hot band at the fluid layer and dark empties. Both driven by the live sim."
    why_human: "Toggles are wired and tempSliceView reads sim.gridTempNew directly (real data flow verified), but the rendered field appearance needs visual confirmation."
  - test: "Console is clean during a full hot/cold/toggle session"
    expected: "Exercise dial, render-mode toggle, both heatmaps, and a reset slosh — DevTools console shows only [diag] lines and vite-dev messages; zero errors/warnings/WebGPU validation messages."
    why_human: "Cannot capture runtime console without the browser. SUMMARYs claim clean across all sessions; spot-check confirms."
  - test: "Safari 26.5 real rAF-driven run of SURFACE mode"
    expected: "On real Safari with the window on the active desktop Space, surface mode renders the golden oil and sustains framerate (Phase 1 established Safari WebGPU at 75fps for particle mode)."
    why_human: "02-04's Safari smoke used a __uatFrame manual frame-pump because rAF was suspended (window not on the displayed Space). That method proves the new pipelines (thickness CustomBlending, blur, golden composite, PMREM) COMPILE and RENDER in WebKit WebGPU and the sim advances — but explicitly does NOT prove Safari's real-time presentation timing for the surface pipeline. This is an honest partial; a real Safari surface run should be spot-checked before milestone close."
---

# Phase 2: Oil Surface & Thermal — Verification Report

**Phase Goal:** The particle cloud reads as continuous golden oil whose look and motion respond to a live temperature control through an emergent convection field
**Verified:** 2026-07-20T00:40:00Z
**Status:** human_needed
**Re-verification:** No — initial verification

## Verdict (goal-backward)

Every piece of machinery the goal requires is present in source, wired end-to-end, and builds clean. I found **no gaps, no stubs, and no fabrication signals** — the tuned constants are genuinely committed as code defaults, both thermal boundary conditions exist, the golden composite implements real Beer-Lambert/Fresnel/refraction physics, and the surface/particle toggle is a true frame-loop branch. The claimed commits all exist and `tsc --noEmit && vite build` passes.

Status is **human_needed** (not `passed`) for one reason: the goal's load-bearing clauses — "reads as continuous golden oil", "look and motion respond" visibly, "emergent convection field" sustained over time — are **subjective/temporal visual outcomes that cannot be confirmed from source**, and CLAUDE.md's project constraint explicitly forbids calling this done on non-visual evidence. I do not have browser access this pass; the orchestrator does and should spot-check the six items in the frontmatter. No item is a code gap — each is a "confirm the machinery actually produces the intended visual result" check.

## Goal Achievement

### Observable Truths (ROADMAP Success Criteria)

| # | Truth | Status | Evidence |
| --- | ----- | ------ | -------- |
| 1 | Oil renders as continuous liquid surface with refraction + golden absorption; toggle surface/raw-particle | ✓ MACHINERY VERIFIED (visual → human) | `fluidSurface.ts` full SSF pipeline: refraction into sceneRT, Beer-Lambert `sigmaGold=(0.12,0.55,1.6)` + golden in-scatter, Fresnel `F0=0.036`, specular, PMREM reflection, wall occlusion; `render()` composites to screen. Toggle: `main.ts:277-280` frame-loop branch (surface→`fluidSurface.render`, particles→`renderer.render`). "Reads as oil" = human. |
| 2 | Dial changes sim immediately without restart; cold sluggish / hot livelier | ✓ MACHINERY VERIFIED (visual → human) | `panel.ts:100-103` dial writes `heaterTempUniform=(v-20)/180` (uniform = immediate, no reload). `mlsMpmSimulator.ts:401-405` per-particle `mu=min(muHot·ratio^(1−T), muMax)` in p2g2. Visible shimmer-vs-sluggish = human (SUMMARY admits pixel-diff can't separate). |
| 3 | Convection currents emerge from heater warmth — heatmap shows rising plumes/cells, not uniform/scripted | ✓ MACHINERY VERIFIED (temporal visual → human) | `thermalKernel` (`mlsMpmSimulator.ts:497-542`): 6-neighbor diffusion + heater-floor BC at `y==WALL_CELLS` (l.528) + free-surface cooling where +y neighbor empty (l.532-537). Buoyancy on grid vy (l.459). Committed tuned defaults buoyancy 40 / kHeat 6 / kCool 6 / alpha 1 (l.152-160). Sustained emergent cells = human. |
| 4 | User can toggle a temperature heatmap debug view | ✓ VERIFIED | `panel.ts:166` `debugFolder.add(tempSliceView,'visible')`; `tempSliceView.ts:46` reads `sim.gridTempNew` (real field, real data flow). Plus particle-color temperature ramp `panel.ts:174-176`. |

**Score:** 6/6 requirement machineries verified in source. 0 code gaps. Visual/temporal confirmation of 4 success criteria deferred to live UAT (mandated by CLAUDE.md).

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
| ----------- | ----------- | ----------- | ------ | -------- |
| HEAT-01 | 02-01 | Adjust oil temp, sim responds immediately without restart | ✓ machinery / human-confirm | Dial → `heaterTempUniform` uniform write; no reload path |
| HEAT-02 | 02-01/02 | Spatial temp field carried by fluid; convection emerges, not scripted | ✓ machinery / human-confirm | Temp on particle struct, P2G scatter (5th channel), thermalKernel with BOTH BCs, Boussinesq buoyancy, FLIP gather |
| HEAT-03 | 02-01/04 | Viscosity + surface motion change with temp | ✓ machinery / human-confirm | `mu(T)` triple in p2g2; DYNAMIC_VISCOSITY removed (single viscosity path) |
| HEAT-05 | 02-01/02 | Toggle temperature heatmap debug view | ✓ VERIFIED | Grid slice (`tempSliceView`) + particle color ramp, both toggles wired to live field |
| REND-01 | 02-04 | Screen-space continuous liquid, refraction/absorption — reads as oil | ✓ machinery / human-confirm | Golden composite: refraction, Beer-Lambert, in-scatter, Fresnel, specular, PMREM, occlusion |
| REND-02 | 02-03 | Toggle surface rendering vs raw particle view | ✓ VERIFIED | Frame-loop branch `main.ts:277-280`; particle mode encodes zero SSF passes |

### Required Artifacts

| Artifact | Expected | Status | Details |
| -------- | -------- | ------ | ------- |
| `src/sim/mlsMpmSimulator.ts` | thermal field, both BCs, buoyancy, mu(T), tuned defaults | ✓ VERIFIED | thermalKernel l.497-542 (both BCs), buoyancy l.459, mu(T) l.401-405, defaults l.152-160 |
| `src/render/fluidSurface.ts` | SSF + golden composite | ✓ VERIFIED | 721 lines; thickness pass, narrow-range filter, composite l.483-623, presents to screen l.717-719 |
| `src/render/tempSliceView.ts` | grid heatmap reading gridTempNew | ✓ VERIFIED | 65 lines; reads `sim.gridTempNew` l.46, temp ramp colorNode |
| `src/render/particleView.ts` | color-mode toggle (velocity/temperature) | ✓ VERIFIED | 53 lines; colorModeUniform-driven select |
| `src/ui/panel.ts` | dial + render-mode + heatmap toggles | ✓ VERIFIED | Oil temp dial l.100-103, Render mode l.124-126, slice toggle l.166, particle colors l.174-176 |
| `src/main.ts` | wiring + render-loop branch | ✓ VERIFIED | mode branch l.277-280, tempSlice added l.95-96, fluidSurface l.113-114, meanT diag l.248-250 |

### Key Link Verification

| From | To | Via | Status |
| ---- | -- | --- | ------ |
| dial | sim heater | `heaterTempUniform=(v-20)/180` (panel→sim uniform) | ✓ WIRED |
| thermalKernel | g2p | gridTempNew/gridTempP2G FLIP gather (l.599-617) | ✓ WIRED |
| render-mode select | render path | `setRenderMode`→branch `main.ts:277-280` | ✓ WIRED |
| tempSliceView | grid field | `sim.gridTempNew` element read | ✓ WIRED (real data) |
| composite | screen | `render()` `setRenderTarget(null)` + `compositeQuad.render` | ✓ WIRED |

### Two Risky Claims — Scrutiny Result

**1. Convection sustained 6.5 min (HEAT-02):** Source backs the machinery fully. Both BCs present (not heater-only) — heater floor l.528-530 AND free-surface cooling l.532-537, exactly the Rayleigh-Bénard requirement. Tuned constants (buoyancy 40, kHeat 6, kCool 6, alpha 1) are genuinely committed `uniform()` defaults in the constructor (l.152-160), NOT unsaved GUI state. SUMMARY numbers are specific and internally consistent (meanT plateau 0.865-0.887 proving cooling actively holds the gradient below uniform-hot; maxV 6.37-11.03 under CFL cap 24), and the tuning iteration log documents a real failure mode (buoyancy 60 washout → reverted). Reads as genuine empirical work, not fabrication. **The 6.5-min sustained-cells visual is the one thing source cannot prove — flagged as the top live-UAT item.**

**2. Perf (60fps @ 262144 surface mode):** Particle count untouched (`DEFAULT_PARTICLE_COUNT = 262144 = MAX_PARTICLES`, l.54/61). Worst sim step 10.29ms ≤ 13.33ms is consistent with Phase 1's 9.37ms + thermal deltas — credible. The "render pass-sum overcounts on Apple TBDR" caveat is a **legitimate technical explanation, not a dodge**: TBDR GPUs pipeline/overlap render passes, so summing `renderer.info.render.timestamp` per-pass spans genuinely overcounts; the particle single-pass reading an honest 1.64-2.82ms (matching Phase-1 baseline) corroborates it. Crucially, the pass is independently supported by the dropped-frame count (3/600 frames >16.67ms = 99.5% on the 13.33ms/75Hz cadence, which is stricter than the 60fps 16.67ms budget) — a signal that does NOT depend on the disputed instrument. Defensible.

**Safari "pumped-frame" workaround — assessment:** This is a genuine partial, honestly disclosed. `__uatFrame` proves the new WebKit-WebGPU pipelines compile+render and the sim advances, but explicitly not real-time presentation timing. Phase 1 already established Safari WebGPU at 75fps (particle mode) via real safaridriver. Not a blocker, but a real Safari surface-mode rAF run should be spot-checked before milestone close — flagged as a human item.

### Anti-Patterns Found

None. No TODO/FIXME/XXX/TBD/HACK/PLACEHOLDER in `src/`. No stub returns in the modified files. One documented dead-code ternary (gradient-env fallback while envTexture non-null) — intentional insurance, not a stub.

### Gate & Dependency Checks

- Post-merge gate: `npx tsc --noEmit && npm run build` → **exit 0** (only a non-blocking chunk-size warning). PASS.
- TypeScript pinned **5.9.3** (package.json). PASS.
- No new direct npm packages this phase (deps: three, lil-gui, stats-gl — unchanged from Phase 1). PASS.
- `@dimforge/rapier3d-compat` present at **0.12.0** but only as a **transitive dev-dependency of `@types/three`** (package-lock l.388, `"dev": true`), **not** a direct dependency and **not imported anywhere in `src/`**. No violation of "no rapier this phase" — Phase 3 owns the rapier-vs-GPU-integrator decision.
- All 9 claimed commit hashes (8ead304, 9018560, 63cc477, 635af9b, aefa379, 85e4095, 6e19b3d, 241d851, 144a3af) present in git log. PASS.

### Gaps Summary

No code gaps. Implementation is complete, correctly structured, wired, and building clean. The phase cannot be marked `passed` only because its own definition of done (CLAUDE.md: live in-app-browser UAT — screenshot-burst confirming animation, exercise controls, clean console) is a visual/temporal acceptance that source verification cannot substitute for, and I have no browser this pass. All six deferred items are "confirm the verified machinery produces the intended on-screen result", led by the make-or-break sustained-convection observation and the Safari surface-mode real-time run.

---

_Verified: 2026-07-20T00:40:00Z_
_Verifier: Claude (gsd-verifier)_
