---
phase: 04-bubbling-object-library
verified: 2026-07-20T18:40:00Z
status: passed
score: 6/6 requirements verified (5/5 roadmap success criteria)
overrides_applied: 0
milestone_final_phase: true
milestone_gate_notes:
  - "BUBL-01 convection-shimmer signal is carried from Phase 2 (02-04) evidence; only the Phase-4 micro-bubble population is live-verified this phase. Convection itself was verified sustained in Phase 2."
  - "Idle perf (5.38/5.61 ms) was measured at microRate 0 (zero-cost path). Idle at the SHIPPED default (0.1) — where the micro seeder + advect dispatch every frame on empty oil — was not separately isolated. It is bounded well under budget: the whole bubble system's worst-case incremental cost (8 erupting bodies + ~475 bubbles + shimmer) was ~1.5 ms, most of it body coupling; the micro-only-on-empty-oil path is a strict subset."
  - "Safari 26.5 is compile/smoke only: all Phase-4 WGSL kernels compile and run (shimmer 182, body coupled, nan 0, no overlay), but a full visual eruption was not captured under WebKit background-rAF throttle (harness limitation, not app defect). Eruption is Chrome-verified. Consistent with the project's develop-Chrome / verify-Safari rule."
  - "OBJ-04 custom builder: only the density axis was independently behavior-measured (dense sinks / light floats). Moisture and temperature axes ride the same shared spawnFromSpec path proven by the presets (Frozen fry eruptor), not independently isolated for the custom object."
  - "Live-UAT screenshots were captured in-session but NOT persisted to the repo; the evidence of record is numeric probe time-series (bubbleCount, moisture, position.y, nanCount over time). Quantitative, but not re-viewable after the fact."
  - "microRate 0.1 sits just above a steady-state cliff (rates <=0.05 settle clean-oil bubbleCount to exactly 0). It is the lowest viable rate for a nonzero faint shimmer. Sound minimal fix, but the shimmer's default rate has little margin below it; a low-rate anomaly (0.008 transient-0) was flagged un-characterized in 04-02."
  - "SC2 angle-scaling (a Phase-3 item batched into 04-03) was recorded as mechanism-verified, not independently measured. Velocity and mass scaling were measured in Phase 3; angle follows from identical coupling equations."
gaps: []
---

# Phase 4: Bubbling & Object Library — Verification Report

**Phase Goal:** Physically true bubbling completes the fryer — clean oil shimmers, moist food erupts — with a full preset library, custom builder, and curated controls.
**Verified:** 2026-07-20
**Status:** passed
**Re-verification:** No — initial verification
**Post-merge gate:** `npx tsc --noEmit` exit 0; `npm run build` succeeds (34 modules, dist emitted). Clean.

## Goal Achievement

Goal-backward result: the codebase delivers all four legs of the goal — clean-oil shimmer, moist-food eruption, a preset library covering every required archetype, a parametric custom builder, and a curated two-tier panel. Every one of the 6 phase requirements traces to real, correct source AND to documented live numeric evidence that targets the requirement (not adjacent behavior). The load-bearing "physically true, not a rolling boil" decision is enforced *structurally* in source, not by tuning.

### Roadmap Success Criteria

| # | Criterion | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Clean hot oil: convection shimmer + faint micro-bubbles, no rolling boil | ✓ VERIFIED | Source: micro seeder allocs only `[0,256)` via `allocBubble(0,0,MICRO_POOL)` (mlsMpmSimulator.ts:1756) — structural cap. Live: 110–233 at default hot clean oil, saturates at exactly 256 at max rate, 0 at rate 0. |
| 2 | Moist/frozen object erupts; rate follows moisture × local temp; fades as moisture depletes | ✓ VERIFIED | Source: `pEmit = emissionRate·moisture·max(0,tMixed−tBoil)·dt` (:1409), depletion = exactly `emitted×moisturePerBubble` (:1529). Live: 0→50 hot / 0 at 20 °C; moisture 0.826→0.205 monotonic, bubbles 43→0 in step. |
| 3 | Preset library with floater, dense sinker, moist/frozen eruptor, each per its params | ✓ VERIFIED | Source: 5 presets (presets.ts). Live: Bread cube (ρ0.5) floats/bobs 0.28–0.41; Metal weight (ρ3.0) rests at floor 0.078; Frozen fry (moisture 1.0) erupts once warmed past tBoil. |
| 4 | Custom object from parametric primitives, behavior matches chosen params | ✓ VERIFIED | Source: `syncCustomFromGui` sets all 5 axes → `spawnFromSpec` full passthrough (main.ts:320-328). Live: dense sphere sinks 0.078, light sphere floats. (Moisture/temp axes via shared preset path — see gate note.) |
| 5 | Two-tier panel (physical up front, solver collapsed) + ~60fps, clean console through full UAT | ✓ VERIFIED | Source: top-level = temp/objects/render; `debugFolder.close()` (panel.ts:441). Live: 75 fps, worst sim step 9.31 ms ≤ 13.33 ms, console clean both browsers. |

**Score:** 5/5 success criteria verified · 6/6 requirements verified

### Requirement Traceability

| Req | Description | Source (verified) | Live Evidence (covers req) | Status |
|-----|-------------|-------------------|----------------------------|--------|
| BUBL-01 | Clean hot oil: shimmer + faint micro-bubbles only, no rolling boil | `microBubbleSeedKernel` seeds only `[0,256)`; temp-gated `microTemp > threshold`; `MICRO_POOL=256` hard cap | 110–233 @ default; cap 256 flat at max rate; 0 @ rate 0; shimmer carried Phase 2 | ✓ DELIVERED |
| BUBL-02 | Moist objects erupt at rate driven by moisture reserve × local oil temp | Nucleation branch in `solidGather`; `drive=max(0,tMixed−tBoil)` → 0 below tBoil; emits into `[256,4096)` | hot peak 50 / cold 20 °C → `0 0 0 0 0` (temperature-gated) | ✓ DELIVERED |
| BUBL-03 | Bubbling fades as moisture depletes | `moisture -= emitted × moisturePerBubble` — exact conservation, no parallel decay (:1529) | moisture 0.826→0.205 strictly non-increasing; bubbles 43→0 in step | ✓ DELIVERED |
| OBJ-03 | Preset library: floater, dense sinker, moist/frozen eruptor | `PRESETS` 5 entries; `ObjectSpec` full param bundle | float 0.28–0.41 / sink 0.078 / erupt — dropped through real GUI | ✓ DELIVERED |
| OBJ-04 | Custom object from parametric primitives | Custom builder folder → `syncCustomFromGui` → `spawnFromSpec` full passthrough | dense→sink 0.078 / light→float (density axis measured) | ✓ DELIVERED (caveat) |
| UI-02 | Two-tier panel: physical up front, solver internals collapsed | Top-level temp/objects/render; all solver knobs in collapsed `Debug` sub-folders | DOM-inspected: fryer-only top level, `> Debug` collapsed | ✓ DELIVERED |

## Deep-Scrutiny Findings (verification-context items)

| # | Item to scrutinize | Finding | Verdict |
|---|--------------------|---------|---------|
| 1a | Split bubble pool; micro seeder confined to `[0,256)` | `MAX_BUBBLES=4096`, `MICRO_POOL=256`, `OBJECT_POOL=3840`. Micro: `allocBubble(0,0,MICRO_POOL)` → `ticket.mod(256)+0` ∈ `[0,256)`. Object: `allocBubble(1,MICRO_POOL,OBJECT_POOL)` ∈ `[256,4096)`. Structurally impossible for the seeder to spill. | ✓ CONFIRMED |
| 1b | Secondary particle system, not a two-phase solver | Bubbles are a separate `instancedArray` pool; advect only *reads* the grid, never contributes mass/momentum back. No second fluid phase. | ✓ CONFIRMED |
| 1c | `bubbleAdvect` writes nothing into the fluid (one-way) | Kernel reads `cellBufferFloat`/`gridTempNew`, writes only `bub.*` (position/life) + counter hygiene. No writeback to any fluid buffer. | ✓ CONFIRMED |
| 2 | BUBL-03 conservation exact (fade IS the bubbling) | `bubblesEmitted` atomic++ per spawn; `rigidIntegrate` subtracts `emitted × moisturePerBubble`. No separate decay curve. | ✓ CONFIRMED |
| 3 | Nucleation temperature-gated, identically zero below tBoil | Object: `drive=max(0,tMixed−tBoil)` multiplies pEmit → exactly 0 below tBoil=0.444 (100 °C). Micro: gated `microTemp > microTempThreshold`. Cold-oil / cold-object → 0 bubbles (live: `0 0 0 0 0`). | ✓ CONFIRMED |
| 4 | microRate 0.02→0.1 fix soundness | The cliff is a genuine seed-rate-vs-lifetime equilibrium (MICRO_LIFE 1.5 s): below ~0.1 the expected alive population drops below 1 → snapshots read 0. 0.1 is the minimal rate giving a stable nonzero faint shimmer (~185–221), re-verified at steady state on fresh boot by both orchestrator and CDP agent. Sound correctness fix, not a mask — but shimmer default has little margin below the cliff (milestone note). | ✓ SOUND (caveat) |
| 5 | Perf soundness | Method rigorous: rAF frame-delta ground truth, bracketed idle controls (all held 75 fps on a load-5.5–14 box), fresh-value sim-ms, 75 Hz→13.33 ms budget (stricter than 60 fps). Loaded worst 9.31 ms (4.02 ms spare). Post-hitch exclusion correctly noted as NOT load-bearing this pass. | ✓ SOUND |
| 6 | Zero-cost idle = CPU dispatch skip, not kernel early-return | main.ts:660 `if (microRate>0) compute(seed)`; :665 `if (bubblesLive) compute(advect)`. Both are CPU-side `if` guards — kernels not dispatched at all. Idle bubbleCount 0 confirms. | ✓ CONFIRMED |
| 7 | Scope: sphere+box only (D-03), no bubble-intensity control (D-01), no new packages (D-04) | D-03: `sdfLocal` = `select(shapeType==0, sphere, box)`; capsule/cylinder are comments only. D-01: no `intensity` control anywhere; all bubble knobs in Debug/Bubbles. D-04: package.json unchanged across phase 4; deps are the exact recommended set. | ✓ CONFIRMED |
| 8 | Safari compile/smoke acceptability | All Phase-4 WGSL compiles/runs in WebKit (the real Safari risk — dialect divergence); eruption not visually captured under rAF throttle (harness limit). Acceptable per project's Chrome-primary DoD. | ⚠ ACCEPTABLE-WITH-CAVEAT |

### Key Link Verification

| From | To | Via | Status |
|------|----|----|--------|
| Panel Objects dropdown / Custom builder | `spawnBody` | `applyThrowSource`/`syncCustomFromGui` → `dropSpec`/`throwBody` → `spawnFromSpec` (all 5 params + kBodyHeatRate) | ✓ WIRED |
| `bubbleBuffer` (GPU) | `bubbleView` mesh | `positionNode` reads `bub.position`, scale gated on `life>0`; added to MAIN scene (SSF refracts) | ✓ WIRED |
| `solidGather` nucleation | moisture depletion | `bubblesEmitted` bin → `rigidIntegrate` subtract | ✓ WIRED |
| `microBubbleSeedKernel` / `bubbleAdvectKernel` | frame loop | CPU dispatch guards in `simStep` | ✓ WIRED |

### Anti-Patterns Found

None. No `TBD`/`FIXME`/`XXX`/`HACK`/"not yet implemented" markers in any phase-4 file. No stub returns; every artifact is substantive and wired. bubbleView is a real instanced mesh, not a placeholder.

### Behavioral Spot-Checks

| Behavior | Command | Result | Status |
|----------|---------|--------|--------|
| Typecheck gate | `npx tsc --noEmit` | exit 0 | ✓ PASS |
| Build gate | `npm run build` | dist emitted, 34 modules | ✓ PASS |
| No new deps (D-04) | package.json diff over phase 4 | empty | ✓ PASS |
| Live simulation UAT (animation, physics, console) | — | Performed by orchestrator + CDP agent; numeric probe time-series recorded in 04-PERF.md | ✓ PASS (external agents) |

### Gaps Summary

No blocking gaps. All 6 requirements are delivered with correct source and requirement-targeted live evidence, the post-merge gate is clean, and the structural no-boil invariant — the load-bearing project decision — is enforced in code, not merely tuned. The seven items in `milestone_gate_notes` are caveats to surface at the milestone integration gate (Safari visual-eruption harness limit, idle-perf-at-shipped-default not isolated, OBJ-04 moisture/temp axes via shared path, screenshots not persisted, microRate margin above its steady-state cliff, BUBL-01 shimmer leaning partly on Phase-2 convection evidence, batched Phase-3 angle-scaling recorded as mechanism-verified). None rises to a blocker and none reopens a verification item — the project's live-UAT acceptance gate was executed and documented.

---

_Verified: 2026-07-20_
_Verifier: Claude (gsd-verifier)_
