# Phase 3 Plan 03-03 — Live UAT (PARTIAL — blocked on browser environment)

**Date:** 2026-07-20
**Performed by:** orchestrator (in-app Browser pane)
**Status:** INCOMPLETE — see "Blocked" below. Do not treat plan 03-03 as verified.

## What WAS verified live (before the environment failed)

Commits under test at the time: `380e110` (body diag channels) + `47dad2d` (frozen-sphere preset). The `638e36e` subRatio fix landed mid-session and was NOT re-verified live.

| Item | Result | Evidence |
|---|---|---|
| Diag infrastructure present | PASS | `[diag]` line now emits `maxBodyV=… subRatio=…` alongside the existing channels — confirmed in live console stream |
| Fluid settles to rest post-recalibration | PASS | `comHeight` 0.2527 → 0.2340 → 0.1004 → ~0.0993 across pumped frames; matches the ~0.096-0.098 rest value from 03-02's recalibration |
| `nanCount` clean throughout | PASS | 0 across every sample observed (~30+ samples) |
| Floater visually floats | PASS | Screenshot: r=3 sphere at relDensity 0.5 rests partially submerged at the oil surface, does not sink to floor |
| Body settle decay (OBJ-06 gate a, partial) | PASS (indicative) | `maxBodyV` decayed 51.1999 → 8.2098 → 4.7586 → 5.5203 → 2.8490 gu/s after floater entry — real decay, no perpetual bob, no growth |
| GUI presets present | PASS | "Drop floater (ρ 0.5)", "Drop sinker (ρ 3.0)", "Drop frozen sphere" all render in the Objects folder |

## Bug found and fixed during this session

**`subRatio` diagnostic was miscalibrated.** With `restDensity` recalibrated to 3.0 (plan 03-02) and `couplingDensityFloor=2.0` in the formula, the submersion threshold evaluated to `max(0.5, 2.0) × 1.2 × 3.0 = 7.2` — 2.4× the fluid's own rest density. Observed live: `subRatio` read exactly `0.0000` across 7+ consecutive samples while the floater was visibly half-submerged, then spiked to `2.7419` (nonsensical — a ratio >1 means "more than fully submerged"), confirming instability rather than a simple zero.

Root-caused to the formula conflating "is fluid present at this sample" (submersion) with "is fluid compressed" (`couplingDensityFloor`'s actual job — momentum-exchange floor for light bodies). Fixed by Cursor+Grok in `638e36e`: threshold is now `submergedThreshold × restDensity = 1.2 × 3.0 = 3.6`, with `couplingDensityFloor` left untouched in its legitimate momentum-exchange role. **The underlying coupling physics was never at fault** — buoyancy, float/sink, and settle decay were all observed working correctly.

## Blocked — outstanding items NOT verified

The in-app Browser pane collapsed to a **zero-size viewport** (`window.innerWidth/innerHeight` both 0, canvas 0×0), which causes the app to initialize WebGPU against a zero-size canvas and permanently poisons the render pipeline with cascading `GPUValidationError: texture size ... is empty` errors. This persists across force-reloads, `resize_window`, and brand-new tabs — it is an environment failure, not an app defect. (App-side: initializing against a 0×0 canvas is arguably worth a defensive guard; noted as a possible follow-up, not a Phase 3 blocker.)

Still to verify once a working browser is available (Claude-in-Chrome extension, or a recovered pane):

- [ ] **subRatio fix validation** (`638e36e`): floater at rest should read `subRatio ≈ 0.35-0.65` (relDensity 0.5 ± 0.15). If it still misreads, tune `submergedThresholdUniform` down toward ~0.5-0.8 per the fixing agent's note.
- [ ] **OBJ-06 gate (a) formal**: body-speed noise floor recorded over 30s settled, then maxBodyV ≤ 2× floor sustained 60s.
- [ ] **OBJ-06 gate (c)**: bob amplitude decay across a 30s screenshot series.
- [ ] **OBJ-06 gate (d)**: sinker at floor-rest, maxBodyV ≤ 2× floor, no jitter.
- [ ] **HEAT-04 cold-ingot test** (entire Task 2 verification): hot-soak basin → drop frozen sphere → slice-view series showing cool halo + descending cold plume + convective mixing; `meanT` dip and recovery.
- [ ] **kBodyHeatRate tuning**: default set to 0.05 by the implementing agent, explicitly untuned — needs live confirmation that the cool zone persists ~10s+.

## Environment note for future UAT sessions

Two separate browser-pane issues now documented for this project:
1. **Visibility throttling** (from Phase 1/2): pane reports `document.visibilityState: "hidden"`, throttling rAF. JS-level override helps but does not defeat Chrome's occluded-window throttling; the robust fix is launching Chrome with `--disable-backgrounding-occluded-windows`. The app's `window.__uatFrame()` dev probe (manual frame pump) is the reliable workaround and worked well this session.
2. **Zero-size viewport** (new, this session): pane collapses to 0×0, fatally breaking WebGPU init. No known in-pane recovery.

Both argue for connecting the Claude-in-Chrome extension for future QA.
