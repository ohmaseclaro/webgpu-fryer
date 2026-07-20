---
phase: 02-oil-surface-thermal
plan: 04
subsystem: rendering
tags: [ssf, beer-lambert, fresnel, refraction, thickness, pmrem, perf-budget, safari]

# Dependency graph
requires:
  - phase: 02-oil-surface-thermal
    provides: "02-03 SSF front half (smoothed depth in depthRT, sceneRT color+DepthTexture, edge-robust normals); 02-02 tuned thermal defaults"
  - phase: 01-fluid-foundation
    provides: "262144 budget + BUDGET.md bounds, CDP live-UAT method, safaridriver Safari method"
provides:
  - "Complete SSF pipeline: half-res additive thickness (r16float, CustomBlending One/One) + 15-tap separable Gaussian blur"
  - "Golden-oil composite: sceneRT refraction, Beer-Lambert sigmaGold=(0.12,0.55,1.6) + golden in-scatter, Fresnel F0=0.036 (IOR 1.47), specular pow 300, wall-depth occlusion, RoomEnvironment PMREM reflection"
  - "Perf gate evidence at 262144: 75fps display cap held through hot worst-case slosh; sim worst single-step 10.29ms vs 13.33ms bound; no tuning-ladder step consumed"
  - "Instrument finding: renderer.info render timestamp sums OVERLAPPING per-pass GPU spans on Apple TBDR — multi-pass sums are not per-frame wall time (particle single-pass reads honest 1.6-2.8ms)"
  - "__uatFrame manual frame pump (dev-only) — drives the real loop body when rAF is suspended (hidden-window Safari UAT)"
affects: [phase-3 coupling visuals, phase-4 bubbles]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Additive accumulation into r-only float targets uses CustomBlending One/One — THREE.AdditiveBlending's SrcAlpha factor is invalid when the fragment output has no alpha (Dawn validation)"
    - "texture().level(0) for samples inside non-uniform branches (WGSL derivative_uniformity)"
    - "pmremTexture(tex, dir, float(0)) — explicit level is mandatory outside a lighting context (null level crashes PMREMNode.setup)"
    - "Perf gates on multi-pass frames use rAF frame-delta ground truth, not render-timestamp pass sums"

key-files:
  created: []
  modified:
    - src/render/fluidSurface.ts
    - src/main.ts
    - src/ui/panel.ts

key-decisions:
  - "Thickness blending is CustomBlending One/One (Splash's literal src-one/dst-one), not THREE.AdditiveBlending — SrcAlpha factor is rejected by Dawn on r16float"
  - "refractionStrength default 0.05, not the plan's 3 — Splash's 3 lives in its ~64-unit world; 3/64 ≈ 0.05 is the same structural world-rescale as the 02-03 filter constants"
  - "Golden in-scatter term added: refracted = bg*transmittance + gold*(1-exp(-sigma_g*thickness)) — pure Beer-Lambert over the dark basin can only produce murk, never gold"
  - "RoomEnvironment PMREM works under r185 (A7 resolved) once pmremTexture gets an explicit level node; gradient fallback path kept but unused"
  - "Perf gate passed on rAF ground truth: pass-sum GPU timestamps overlap on Apple TBDR and overcount multi-pass frames ~3-4x"

patterns-established:
  - "Absorption over dark backgrounds needs an in-scatter body-color term — knob-free one-liner keyed to the same sigma"

requirements-completed: [REND-01, HEAT-03]

# Metrics
duration: 53min
completed: 2026-07-20
---

# Phase 2 Plan 04: Golden-Oil Composite, Perf Gate & Phase Exit Summary

**SSF pipeline completed — half-res additive thickness + golden Beer-Lambert/Fresnel/refraction composite over RoomEnvironment PMREM — with the perf gate passed at 262144 (75fps held through hot worst-case slosh, zero ladder steps) and Safari 26.5 smoke via a pumped-frame method.**

## Performance

- **Duration:** 53 min
- **Started:** 2026-07-19T23:29:29Z
- **Completed:** 2026-07-20T00:22:26Z
- **Tasks:** 3
- **Files modified:** 3

## Accomplishments

- **REND-01 complete:** oil renders as continuous golden liquid — basin refracted through the fluid (paused A/B, max pixel delta 183), Beer-Lambert absorption deepening to amber where thick with thin darker edges, bright Fresnel rim at grazing angles, moving specular glints, correct wall occlusion (near rim cleanly cuts the pool), RoomEnvironment reflection. Screenshot evidence at 4+ camera angles plus slosh bursts.
- **Thickness pass:** half-res r16float additive accumulation (0.05·√(1−r²) per sprite) + one separable 15-tap Gaussian round; smooth grayscale debug view verified (bright deep bulk, soft edges, no half-res blockiness); resize covered including a `thicknessDivisor` knob pre-wired for the perf ladder.
- **Perf gate at 262144 (worst case = dial 200, heated 40s+, reset slosh, surface mode):** bounds met, **no tuning-ladder step needed, particle count untouched**.
- **Safari 26.5 smoke PASS** (pumped-frame method — see below): golden surface renders in-basin, canvas pair byte-differs (animating), nanCount 0, comHeight on-trend, no error overlay, timestamp-query present.
- **Phase exit UAT (a)–(e) all pass** in one CDP session with the console captured end-to-end (only `[diag]` + vite-dev lines; zero warnings/errors).

## Perf Table (262144 particles, 75 Hz external ultrawide, M3 Max)

| Scenario | fps (rAF) | max rAF delta | frames >16.67ms | sim ms (min/med/max) | render pass-sum (min/med/max) |
|---|---|---|---|---|---|
| Cold settled, surface | 74.8 | 16.7 ms | 1/225 | 5.96 / 6.55 / 9.31 | 15.5 / 33.0 / 44.2* |
| Hot steady, surface | 74.9 | 16.8 ms | 2/225 | 0.13 / 7.80 / **10.29** | 12.4 / 21.8 / 31.5* |
| **Hot + reset slosh, surface (worst)** | **75.0** | **17.0 ms** | **3/600** | 5.37 / 6.29 / 8.00 | 15.3 / 35.4 / 47.5* |
| Hot + reset slosh, particles | 75.0 | 16.6 ms | 0/450 | 0.13 / 10.29 / 15.79† | **1.64 / 2.23 / 2.82** |

\* **Instrument artifact, documented with evidence:** `renderer.info.render.timestamp` sums per-pass wall-clock spans; surface mode encodes 11 render passes whose spans overlap on Apple's TBDR GPU (per-pass dump shows consecutive passes reporting near-identical 10–20 ms spans within one 13.3 ms frame). The pass-sum is NOT per-frame GPU time — 75 fps sustained (13.33 ms/frame cadence, stricter than the 16.67 ms budget) is the ground truth. Particle mode's single pass reads an honest 1.64–2.82 ms, matching the 02-03/Phase-1 baseline and re-proving REND-02's zero-SSF-cost toggle.
† 2-step catch-up frames during the reset (TimeControl grants ≤2); per-step ≈ 7.9 ms. Worst single-step observed anywhere: **10.29 ms ≤ 13.33 ms bound**.

**Verdict:** 60fps requirement exceeded — the app holds the 75 Hz display cap (13.33 ms frames) through the worst case with 99.5% of frames on cadence and worst delta 17.0 ms (same jitter magnitude as particle mode). Tuning ladder untouched; count untouched.

## Safari 26.5 Smoke (method deviation, documented)

The standard Phase-1 safaridriver method failed environmentally: the desktop Space was not displayed during the session (user away; `document.visibilityState === 'hidden'` regardless of window position, `open -a Safari`, or minimizing Chrome), so Safari suspended rAF entirely — this is a UAT-environment limitation, not an app or Safari-WebGPU issue.

**Fallback (weaker on compositor timing, equally strong on correctness):** a dev-only `__uatFrame` probe exposes the exact animation-loop body; the smoke pumped ~1000 frames via WebDriver executeScript with the harness visibility spoof (three's Timer freezes dt when hidden):

- Boots clean: canvas present, no error overlay, `hasTimestampQuery: true`
- All new pipelines compile and run in WebKit WebGPU (thickness CustomBlending, blur, golden composite incl. `pmremTexture` cubeUV sampling)
- **Renders the golden surface** (canvas `toDataURL` capture: golden pool in basin — `0204-safari2-canvas-b.png`)
- **Animates:** canvas captures byte-differ across pump batches; sim advances (comHeight 0.2527 spawn → 0.0431 settling; maxV hits the CFL cap mid-collapse exactly as Chrome does; nanCount 0 throughout)

Not proven by this method: Safari's rAF-driven presentation timing — unchanged from Phase 1, where it passed with live HUD at 75 fps.

## Phase Exit UAT (a)–(e)

- **(a) Golden surface animates:** 5-shot burst ~1s apart during a slosh — 0.51–6.6% of pixels changed per second, every frame a different wave layout.
- **(b) Toggle:** real GUI select surface → particles → surface; particle mode renderMs 2.75 (baseline), full SSF look returns.
- **(c) Dial-driven shimmer/sluggish IN SURFACE MODE:** dial 20 (fresh reset, 75s settle, meanT 0) vs 200 (50s heat, meanT 0.864) at a fixed camera. Hot: surface relief visibly reorganizes between frames seconds apart (different undulation layout, moving specular bands — convection reaching the surface). Cold: static fine-grained relief, only specular sparkle moves. Also captured: a post-hot cool-down surface holding a frozen crater for tens of seconds — viscous sluggishness made visible. **Metric caveat recorded honestly:** global pixel-diff percentages do NOT separate the states (~5–8% both) because AA/specular sparkle dominates counts; the visible difference is structural (moving relief vs static relief) and is evidenced by the frame sequences (`final-cold-*` / `final-hot-*`, `shimmer-*`).
- **(d) Heatmaps:** particle temperature colors (hot orange fluid at dial 200) and grid slice (hot band at fluid layer, cool empties) both toggled live via real GUI events.
- **(e) Console:** clean across every session — only `[diag]` lines and vite-dev connect messages; zero warnings/errors/validation messages end to end.

## Task Commits

1. **Task 1: Thickness pass + Gaussian blur** - `6e19b3d` (feat)
2. **Task 2: Golden-oil composite** - `241d851` (feat)
3. **Task 3: Perf gate + Safari pump probe** - `144a3af` (feat)

## Files Created/Modified

- `src/render/fluidSurface.ts` — thickness targets/pass/blur, golden composite (refraction, absorption+scatter, Fresnel, specular, occlusion, PMREM reflection), look knobs
- `src/main.ts` — RoomEnvironment PMREM generation, `__uatFluidSurface`/`__uatRenderer`/`__uatFrame` dev probes
- `src/ui/panel.ts` — Render mode promoted to top-level physical tier; absorptionDensity/refractionStrength Debug knobs

## Decisions Made

- CustomBlending One/One for the additive thickness pass (Dawn rejects SrcAlpha factors on r-only targets — see deviations).
- refractionStrength default 0.05 (= Splash's 3 ÷ its ~64-unit world scale) — the plan's verbatim formula with a structurally rescaled constant, knob-tunable.
- Golden in-scatter term (one line) added to the Beer-Lambert product — required for the plan's own "reads as gold" acceptance over a dark basin.
- RoomEnvironment PMREM kept (A7 resolved in its favor); the misbehavior was a null levelNode in `PMREMNode.setup` outside lighting contexts — fixed by passing `float(0)`, no fallback needed.
- Perf gate decided on rAF frame-delta ground truth after proving the pass-sum instrument overcounts overlapping passes.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] THREE.AdditiveBlending invalid on r16float thickness target**
- **Found during:** Task 1 (thickness RT read back all zeros)
- **Issue:** three's AdditiveBlending = SrcAlpha/One; Dawn rejects pipelines whose blend factor reads alpha when the fragment output (r-only target) has none — silent boot-time pipeline failure
- **Fix:** CustomBlending + AddEquation + OneFactor/OneFactor (Splash's literal spec)
- **Files modified:** src/render/fluidSurface.ts
- **Verification:** RT readback nonzero (max ≈ 4.8 accumulated), smooth debug grayscale, console clean incl. boot
- **Committed in:** `6e19b3d`

**2. [Rule 3 - Blocking] pmremTexture crashes with null level outside a lighting context**
- **Found during:** Task 2 (black screen, `THREE.TSL: TypeError ... isNode` at build)
- **Issue:** `PMREMNode.setup` falls back to `builder.context.getTextureLevel`, absent in a plain QuadMesh material — `textureCubeUV` receives null
- **Fix:** explicit `float(0)` level argument
- **Files modified:** src/render/fluidSurface.ts
- **Verification:** composite builds and renders; console clean
- **Committed in:** `241d851`

**3. [Rule 1 - Bug/rescale] refractionStrength 3 → 0.05 default**
- **Found during:** Task 2 (offsets of several full screens at thickness ≈ 4.8)
- **Issue:** the plan's default 3 is Splash's value in its ~64-unit world; verbatim it clamps every refracted sample to the texture edge
- **Fix:** world-scale rescale 3/64 ≈ 0.05 (Pitfall-1 pattern), Debug knob retained
- **Committed in:** `241d851`

**4. [Rule 2 - Missing critical (visual correctness)] Golden in-scatter term**
- **Found during:** Task 2 (absorption-only composite read murky red-brown, failing the "reads as gold" acceptance)
- **Issue:** `bg × exp(−σt)` over a dark basin can only darken — physically no path to golden body color without scattering
- **Fix:** `+ gold·(1 − exp(−σ_g·t))` in-scatter (absorbed light re-emerging as body color)
- **Verification:** density sweep screenshots; density 1.0 default reads as amber-gold at all angles
- **Committed in:** `241d851`

**5. [Rule 3 - Blocking] Safari smoke method replaced (environmental)**
- **Found during:** Task 3 (rAF dead: hidden desktop Space, unfixable without user presence)
- **Fix:** `__uatFrame` pumped-frame smoke + visibility spoof (details above); documented as a weaker-but-honest method
- **Files modified:** src/main.ts
- **Committed in:** `144a3af`

---

**Total deviations:** 5 auto-fixed (2 Rule 1, 1 Rule 2, 2 Rule 3)
**Impact on plan:** All fixes were required for correctness or evidence-gathering; no scope creep; no plan constants changed except the world-rescaled refraction default.

## Issues Encountered

- **Render pass-sum timestamps mislead on multi-pass frames** (documented in the perf table): flagged from 02-03's "~10–15 ms surface render" — that number was already a pass-sum overcount; the real budget check is the sustained 75 fps.
- **Boot-time WebGPU validation errors are invisible to a late-attaching CDP session** — Task 1's blend failure was silent until a session with `Runtime.enable` active from before reload captured it. UAT scripts now keep one session across reload.
- **Cold-surface "near-static" metric subtlety** — see exit UAT (c): global pixel-diff cannot separate sparkle from motion; structural frame comparison can.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- Phase 2 is complete: REND-01/REND-02/HEAT-01/02/03/05 all evidenced; golden surface + thermal behavior verified together in one session within budget.
- Phase 3 (rigid-body coupling) inherits: full SSF pipeline with headroom (worst frame ≤ 13.33 ms incl. sim 10.3 ms worst step), the `thicknessDivisor`/`ssfScale` ladder knobs still unused, and the perf-measurement discipline (rAF ground truth + pass-sum caveat).
- Carry-forward note: the sceneRT basin is visually dark; if Phase 3 wants stronger refraction reads, brightening the basin interior material would amplify it for free.

## Known Stubs

None. The gradient-environment fallback branch in the composite is dead code while envTexture is non-null — intentional A7 insurance, one ternary.

## Self-Check: PASSED

- `src/render/fluidSurface.ts` contains "thickness" (55 hits) ✓; sigmaGold + 0.036 present (grep = 7) ✓
- Commits `6e19b3d`, `241d851`, `144a3af` in git log ✓
- `npx tsc --noEmit && npm run build` exit 0 ✓
- must_haves: golden oil at 4+ angles ✓, shimmer/sluggish evidence in surface mode ✓, 75fps at 262144 worst-case with per-scenario numbers recorded ✓, Safari smoke evidence ✓
- Console clean across all UAT sessions ✓

---
*Phase: 02-oil-surface-thermal*
*Completed: 2026-07-20*
