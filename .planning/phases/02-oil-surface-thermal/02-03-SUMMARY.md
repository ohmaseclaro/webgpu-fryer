---
phase: 02-oil-surface-thermal
plan: 03
subsystem: rendering
tags: [ssf, screen-space-fluid, narrow-range-filter, tsl, quadmesh, render-targets, sphere-impostors]

# Dependency graph
requires:
  - phase: 02-oil-surface-thermal
    provides: "02-02 tuned thermal defaults (stable reproducible sim), __uatCameraSet camera pin, anti-throttling Chrome launch flags"
  - phase: 01-fluid-foundation
    provides: "particle storage buffer + buffer-driven instancing pattern, 262144 budget, CDP live-UAT method"
provides:
  - "src/render/fluidSurface.ts: single owner of all SSF render targets + passes — sceneRT (color+DepthTexture), depthRT/tmpRT (r32float), sphere-impostor depth sprites, narrow-range filter, shaded-normals preview composite"
  - "renderMode frame-loop branch in main.ts: particle mode encodes ZERO SSF passes (GPU render 1.97-2.28 ms = Phase 1 baseline; surface mode ~10-15 ms)"
  - "Narrow-range filter constants proven radius-relative: depthThreshold = 10xR, mu = 3xR reproduce Splash's tuning in the [0,1] world with zero retuning"
  - "Edge-robust normal reconstruction (fwd/bwd difference select) — kept as-is by 02-04's golden composite"
  - "Depth-only basin occluder pattern for wall z-order inside offscreen sprite passes"
affects: [02-04 golden composite, phase-3 coupling visuals, phase-4 bubbles]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "SSF pass chain as plain RenderTargets + QuadMesh per filter material (three fixed materials, no texture-node value swapping: X depthRT->tmpRT, Y tmpRT->depthRT, 2D twice — smoothed result lands back in depthRT)"
    - "All RT reads via textureLoad with integer coords (top-left origin throughout) — no float32-filterable dependency, no UV-flip ambiguity"
    - "Wall occlusion in offscreen particle passes: depth-only scene copy (colorWrite=false, renderOrder -1) instead of sharing a DepthTexture across targets (which breaks r185's WebGPU backend on resize)"
    - "Filter thresholds expressed in particle radii via uniforms (spriteRadius x ratio) — Pitfall 1 rescale is structural, not a magic number"

key-files:
  created:
    - src/render/fluidSurface.ts
  modified:
    - src/main.ts
    - src/ui/panel.ts

key-decisions:
  - "Sharing sceneRT.depthTexture as depthRT's depth attachment is broken in r185 (destroyed-texture validation errors on resize) — replaced with a depth-only basin occluder in the sprite scene; same z-order result, zero backend fragility"
  - "Filter defaults ARE Splash's ratios: depthThreshold 10xR, mu 3xR, blurFilterSize 12, maxFilterSize 50 — orbit-during-slosh test showed no melting/swimming at first try, no retune needed"
  - "No wgslFn fallback needed: TSL Loop + toVar mutable thresholds compile and run the full narrow-range logic (research A3 resolved in TSL's favor)"
  - "2D cleanup pass runs TWICE (Splash's actual encoder schedule), so the smoothed depth ends back in depthRT and the composite never needs retargeting"

patterns-established:
  - "FluidSurface.resize(w,h) is the single resize entry point for every SSF target; ssfScale reallocates through it"
  - "Per-frame CPU uniform refresh (projectedParticleConstant, invP00/invP11, view-space light) in FluidSurface.render() — QuadMesh passes use the quad's ortho camera, so scene-camera data must arrive via uniforms"

requirements-completed: [REND-02]

# Metrics
duration: 23min
completed: 2026-07-19
---

# Phase 2 Plan 03: Screen-Space Fluid Surface (Front Half) Summary

**Splash's SSF front half ported to TSL — sphere-impostor depth sprites plus the narrow-range filter with radius-rescaled constants — turning the particle cloud into a smooth continuous golden liquid surface behind a real zero-cost render-mode toggle.**

## Performance

- **Duration:** 23 min
- **Started:** 2026-07-19T23:03:46Z
- **Completed:** 2026-07-19T23:26:51Z
- **Tasks:** 2
- **Files modified:** 3

## Accomplishments

- **REND-02 complete:** live `surface`/`particles` toggle as a frame-loop branch. Measured GPU render: particle mode 1.97–2.28 ms (Phase 1 baseline — SSF passes truly not encoded), surface mode ~10–15 ms, 75 fps held throughout (display refresh cap).
- **Depth sprite pass** (Splash depthMap.wgsl → TSL): billboard `vertexNode`, positive view-depth `colorNode` into r32float, true sphere clip depth via `depthNode`, `Discard` outside the circle, `frustumCulled=false`, instance count synced with the runtime particle-count slider.
- **Narrow-range filter** (Truong & Yuksel 2018, Splash's exact WGSL fetched and ported line-faithfully): dynamic filter radius `min(50, ceil(projectedParticleConstant/depth))`, Gaussian weights, low-outlier rejection, high-outlier clamp to `depth+mu`, thresholds widening per accepted sample; schedule 2× separable 1D X→Y then the 2D cleanup twice, ping-pong depthRT⇄tmpRT.
- **Shaded-normals preview composite:** view position from smoothed linear depth (1/P00, 1/P11 reconstruction), edge-robust fwd/bwd difference `select` normals, lambert + specular with a golden tint; backgrounds/occlusion via the sceneRT color and z-tested sprite pass.
- **Live UAT (orbit-during-slosh):** reset-collapse slosh with the camera stepping ~45° per second, 8 burst screenshots + 3 early-splash shots — every frame a different wave layout (rim surge, central rebound mound with radiating ripples, all-over chop), separate droplets stay separate, no mercury melting, no silhouette swimming, console clean at every stage.

## Final Filter Constants (code defaults, all Debug knobs)

| Constant | Value | Note |
|---|---|---|
| spriteRadius | 0.008 world units | ≈ 1.15× inter-particle spacing at rest |
| depthThresholdRatio | 10 ×radius (→ 0.08) | Splash's 6.0 = 10 × its 0.6 radius |
| muRatio | 3 ×radius (→ 0.024) | Splash's 1.8 = 3 × its 0.6 radius |
| blurFilterSize | 12 | Splash literal, dimensionless |
| maxFilterSize | 50 | cap on the dynamic radius |
| ssfScale | 1.0 (CSS px ≡ pixelRatio 1) | Pitfall 6; knob for the 02-04 perf ladder |

**wgslFn fallback: NOT needed.** TSL's object-form `Loop` with `.toVar()` mutable thresholds expressed the whole filter (research assumption A3 held).

## Task Commits

1. **Task 1: RTs, depth sprite pass, mode toggle, raw-depth preview** - `aefa379` (feat)
2. **Task 2: Narrow-range filter + shaded-normals preview** - `85e4095` (feat)

## Files Created/Modified

- `src/render/fluidSurface.ts` (494 lines) - single owner of every SSF target and pass; resize(w,h) sole entry point
- `src/main.ts` - renderMode frame-loop branch, resize hook, particle-count sync, `__uatRenderMode` + GPU render-ms UAT probes
- `src/ui/panel.ts` - Render mode select + spriteRadius / depthThreshold(×R) / mu(×R) / blurFilterSize / ssfScale Debug knobs

## Decisions Made

- Wall z-order via a depth-only basin copy (colorWrite=false, renderOrder −1) inside the sprite scene, after the depth-texture-sharing approach produced permanent `Destroyed texture ... used in a submit` validation errors on resize (r185 backend caches the shared attachment per-target).
- All RT reads use `textureLoad` with integer coords: deterministic top-left-origin convention end to end, sidestepping both `float32-filterable` and UV-flip questions.
- The 2D cleanup pass is encoded twice (X/Y pass descriptors with the 2D pipeline — Splash's real schedule, confirmed in fluidRender.ts L642-652), which conveniently returns the smoothed depth to depthRT.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Shared DepthTexture across render targets breaks on resize**
- **Found during:** Task 1 (live UAT resize test)
- **Issue:** depthRT reusing sceneRT's DepthTexture as its depth attachment → after `setSize`, three r185's WebGPU backend kept submitting a destroyed Depth32Float texture (validation error every frame) and sprite z-testing was garbage
- **Fix:** depthRT owns a plain depth buffer; a depth-only `createBasin()` copy in the sprite scene provides wall occlusion
- **Files modified:** src/render/fluidSurface.ts
- **Verification:** resize test clean (no console errors, no stretching); z-order against walls correct in screenshots
- **Committed in:** `aefa379` (Task 1 commit)

**2. [Minor - scope note] GPU render-ms probe added to main.ts**
- **Found during:** Task 1 acceptance ("particle-mode RENDER cost matches baseline" needs a number)
- **Fix:** `resolveTimestampsAsync(RENDER)` result stored and exposed via `__uatHud().renderMs` (dev-only value path)
- **Committed in:** `aefa379`

---

**Total deviations:** 1 auto-fixed (Rule 1), 1 scope note
**Impact on plan:** The occluder pattern is arguably cleaner than the planned shared-depth approach; no scope creep.

## Issues Encountered

- Research described the filter tail as "1 final 2D pass"; Splash's actual encoder runs the 2D pipeline twice (both pass descriptors). Followed the source — also what keeps the final result in depthRT.
- An earlier orbit pass at low camera elevation produced frames with no visible oil — correct wall occlusion (sightline to the low oil level passes below the wall top at those azimuths), not a rendering bug; re-shot at high elevation.

## User Setup Required

None - no external service configuration required.

## Next Phase Readiness

- 02-04 (golden composite) has everything it consumes: smoothed depth in depthRT, sceneRT color + DepthTexture allocated, edge-robust normal reconstruction proven, all coupling knobs live.
- Surface-mode GPU render is ~10–15 ms (sprite overdraw dominates; frag-depth writes disable early-z). 75 fps holds on the target display, but 02-04's perf gate should measure per-pass and apply the research tuning ladder (ssfScale first) if the composite pushes past budget.
- Note for 02-04: half-res thickness pass + Beer–Lambert/Fresnel remain; keep reads as textureLoad or verify sampler orientation if switching to filtered sampling.

## Known Stubs

None affecting this plan's goal. The preview composite's golden tint/lighting is an explicit placeholder that 02-04 replaces with the real refraction/absorption composite (planned, not a stub blocking REND-02).

## Self-Check: PASSED

- `src/render/fluidSurface.ts` exists, 494 lines (min 150 ✓), reads `particleBuffer` ✓
- `src/main.ts` contains `renderMode` ✓; resize handler routes through `fluidSurface.resize` ✓
- Commits `aefa379`, `85e4095` in git log ✓
- `npx tsc --noEmit && npm run build` exit 0 ✓; `grep -c "maxFilterSize\|projectedParticleConstant"` = 3 ✓
- Live UAT: toggle both ways via real GUI events, particle-mode renderMs 1.97 (baseline ~2.3), orbit-during-slosh burst animating smooth surface, resize clean, console clean across every session ✓

---
*Phase: 02-oil-surface-thermal*
*Completed: 2026-07-19*
