---
phase: 01-fluid-foundation
verified: 2026-07-19T21:30:00Z
status: human_needed
score: 5/5 success criteria code-verified (9/9 requirements traced); final acceptance pending live-UAT spot-check
overrides_applied: 0
re_verification:
  previous_status: none
  note: initial verification
human_verification:
  - test: "Open the app on the target Mac, capture screenshots ~1s apart"
    expected: "3D rectangular basin visible; oil particle fluid spawns, sloshes, then settles to a calm level pool; HUD shows FPS (>=60 on the ProMotion/target panel — executor's run sat on a 75Hz display), particle count 262144, and sim ms readout"
    why_human: "Genuine animation and rendered appearance cannot be confirmed by static code inspection; verifier has no browser access this pass"
  - test: "Exercise all run controls in the live lil-gui panel: Pause, resume, Reset, Time scale slider (slow-mo), Step (while paused)"
    expected: "Pause freezes motion; resume continues; Reset returns to clean settled oil without page reload; slow-mo visibly slows the sim; single Step advances exactly one frame while paused"
    why_human: "Interactive state transitions and their visual effect must be observed live"
  - test: "Toggle the Debug > Velocity field checkbox"
    expected: "Velocity arrows appear over the flowing oil (arrow length/color follows |v|), empty cells show no arrows; toggling off hides them"
    why_human: "Debug-view rendering and flow readability are visual"
  - test: "Orbit and zoom the camera; try to drag the view under the floor and past the zoom limits"
    expected: "Orbit + zoom work; camera cannot clip under the basin floor (maxPolarAngle) or dolly outside minDistance/maxDistance; no pan"
    why_human: "Camera bound behavior is interactive/visual (dev-only __uatCamera probe exists to read exact distance/polar)"
  - test: "Load the page in a browser/context without WebGPU"
    expected: "A clear 'This simulation requires WebGPU' overlay appears instead of a blank canvas"
    why_human: "Requires a non-WebGPU environment to trigger the gate branch"
  - test: "Confirm the BUDGET.md soak/hitch/Safari evidence is not fabricated"
    expected: "Spot-run a short live soak + one hitch (tab background) and confirm the [diag] stream shows nanCount 0 and a flat comHeight ~0.0419 at 262144, matching BUDGET.md"
    why_human: "Verifier cannot re-run the 10-min soak; evidence reads as genuine (see report) but CLAUDE.md forbids acceptance on claims alone"
---

# Phase 1: Fluid Foundation — Verification Report

**Phase Goal:** A stable GPU particle fluid sloshes in a 3D fryer basin at ~60fps on the target Mac, fully controllable and instrumented
**Verified:** 2026-07-19T21:30:00Z
**Status:** human_needed
**Re-verification:** No — initial verification

## Goal Achievement

Goal-backward verdict: **the codebase delivers the phase goal.** Every success criterion maps to substantive, wired source code, and the load-bearing "60fps particle budget" number is backed by evidence in BUDGET.md that is internally consistent and reads as genuine (see Evidence Authenticity below). The single reason status is `human_needed` rather than `passed` is the CLAUDE.md hard constraint: nothing is accepted on build/claim alone — final acceptance requires a live in-app-browser UAT that this verification pass cannot perform (no browser access). No hard gaps were found; the live checks are spot-checks, not re-work.

### Observable Truths (ROADMAP success criteria)

| # | Truth | Status | Evidence |
| --- | ------- | ---------- | -------------- |
| 1 | Page shows 3D basin + animating oil particle fluid; HUD reports ~60fps, particle count, sim-step timing | VERIFIED (code) + live spot-check | `basin.ts` builds the rectangular tub (floor + 4 walls aligned to the sim wall band); `particleView.ts` renders the particle buffer; `main.ts` animation loop drives `sim.step`; `panel.ts` HUD = stats-gl FPS + `particles` + `simMs` readouts. Budget: BUDGET.md sweep shows worst sim step 9.37ms << 16.67ms frame at 262144. Note: executor's display capped FPS at 75Hz vsync — confirm >=60 on target panel live. |
| 2 | Oil at rest stays at rest — no drift/jitter/explosion over a soak; survives frame hitches | VERIFIED (code) + live spot-check | Stability machinery real: CFL clamp in `g2p` (line ~518), fixed-timestep controller with backlog drop (`timeControl.ts`), diagnostics reduction kernel (`diagReduce`) + throttled non-blocking readback (`main.ts`). Evidence: BUDGET.md 10-min soak (1557 timestamped [diag] lines, nanCount 0, comHeight 0.0420→0.0419, maxV<=14.79 vs 12.94 floor) + 3-part hitch battery all PASS. |
| 3 | Orbit/zoom bounded; pause/resume/reset/slow-mo/single-step without reload | VERIFIED (code) + live spot-check | `main.ts` OrbitControls: minDistance 1, maxDistance 3, maxPolarAngle 0.4π, enablePan false, target = basin center. `timeControl.ts`: paused gate, timeScale [0.05,1] slow-mo, requestStep single-step (paused-only), reset re-runs GPU initKernel (no reload). All wired to lil-gui in `panel.ts`. |
| 4 | Toggle velocity-field debug view showing the flow | VERIFIED (code) + live spot-check | `velocityView.ts`: instanced arrows over decimated 32³ grid, oriented by cell velocity (flow lookAt basis), length/color by |v|, empty cells scale to 0. Consumes `sim.cellBufferFloat` (zero readback). Default hidden; toggled by Debug > "Velocity field" in `panel.ts`. |
| 5 | Without WebGPU, clear "requires WebGPU" message instead of blank canvas | VERIFIED (code) + live spot-check | `main.ts` line 32: `if (WebGPU.isAvailable() === false) { showOverlay('This simulation requires WebGPU', ...); return; }` before any renderer construction. `.overlay` styling present in `index.html`. |

**Score:** 5/5 success criteria code-verified; live spot-check outstanding (CLAUDE.md DoD).

### Required Artifacts

| Artifact | Expected | Status | Details |
| -------- | ----------- | ------ | ------- |
| `src/sim/mlsMpmSimulator.ts` | Full MLS-MPM 5-kernel GPU sim + diagnostics + runtime count | VERIFIED | 653 lines; clearGrid/p2g1/p2g2/updateGrid/g2p chain, fixed-point atomics, EOS pressure, viscosity hook, wall BCs, CFL clamp, diag reduce, setParticleCount w/ restDensity∝count. Substantive + wired. |
| `src/controls/timeControl.ts` | Fixed-timestep + pause/slow/step/reset | VERIFIED | Accumulator w/ MAX_STEPS_PER_FRAME=2 + backlog drop; Timer.connect(document) for tab-switch; reset via initKernel. Wired in main.ts. |
| `src/ui/panel.ts` | lil-gui + stats-gl HUD, all controls | VERIFIED | Pause/timeScale/step/reset, particle-count slider, particles+simMs readouts, Debug folder (velocity toggle, cflFactor, diag mirror). |
| `src/render/particleView.ts` | Particle points view | VERIFIED | Consumes particleBuffer, |v| color ramp; instanceCount = sim.numParticles (fixed in 01-04). |
| `src/render/velocityView.ts` | Velocity-arrow debug view (REND-03) | VERIFIED | Instanced arrows, default hidden, wired to Debug toggle. |
| `src/render/basin.ts` | 3D rectangular fryer basin | VERIFIED | Floor + 4 metallic walls aligned to 2/64 & 62/64 sim wall planes. |
| `src/main.ts` | WebGPU gate, camera bounds, wiring, diag readback loop | VERIFIED | SIM-06 gate, bounded OrbitControls, animation loop = sole compute caller, throttled diag readback. |
| `.planning/.../BUDGET.md` | Sweep + soak + hitch + Safari evidence | VERIFIED | 110 lines; 8-point count-vs-ms sweep, overflow fix, noise floor, 10-min soak, hitch battery, determinism, Safari 26.5 smoke. |

### Key Link Verification

| From | To | Via | Status | Details |
| ---- | --- | --- | ------ | ------- |
| main.ts loop | sim.step | `timeControl.update((dt) => sim.step(renderer, dt))` | WIRED | Granted 0–2 fixed steps/frame drive the kernel chain. |
| panel controls | timeControl/sim | lil-gui `.add(...).onChange` / bound object refs | WIRED | Pause/timeScale/step/reset/count all mutate live state read each frame. |
| particle-count slider | sim + view respawn | `applyParticleCount` → setParticleCount + reset(initKernel) | WIRED | restDensity∝count keeps oil level fixed; view instanceCount synced. |
| diagReduce kernel | HUD diag mirror | `getArrayBufferAsync(diagAttribute)` → decodeDiagnostics → panel.diagnostics | WIRED | Only ~16 bytes cross to CPU; never particle buffers. |
| velocityView | sim.cellBufferFloat | `sim.cellBufferFloat.element(cellPtr)` in positionNode | WIRED | Zero-readback GPU consumer. |

### Requirements Coverage

| Requirement | Source Plan | Description | Status | Evidence |
| ----------- | ---------- | ----------- | ------ | -------- |
| SIM-01 | 01-01,01-04 | 3D basin + oil @ ~60fps target Mac | SATISFIED (code) + live | basin.ts + particleView + BUDGET sweep (9.37ms worst step). FPS confirm on target panel = live item. |
| SIM-02 | 01-01,01-03,01-04 | GPU MLS-MPM at measured budget | SATISFIED | Full 5-kernel WebGPU sim; DEFAULT_PARTICLE_COUNT=262144 justified by 8-point sweep. |
| SIM-03 | 01-02,01-04 | Rest stays at rest over 10-min soak | SATISFIED (code) + live | Diag machinery + BUDGET 1557-sample soak (nanCount 0, flat CoM). Live spot-check per DoD. |
| SIM-04 | 01-02 | Pause/resume/reset without reload | SATISFIED (code) + live | timeControl + initKernel reset; panel wiring. |
| SIM-05 | 01-02 | Slow-mo + single-step while paused | SATISFIED (code) + live | timeScale [0.05,1] + requestStep (paused-only). |
| SIM-06 | 01-01 | "requires WebGPU" message | SATISFIED (code) + live | main.ts WebGPU.isAvailable gate + overlay. |
| REND-03 | 01-03 | Velocity-field debug view toggle | SATISFIED (code) + live | velocityView.ts + Debug toggle. |
| UI-01 | 01-01 | Bounded orbit + zoom | SATISFIED (code) + live | OrbitControls bounds in main.ts. |
| UI-03 | 01-03 | FPS + particle count + sim-step timing HUD | SATISFIED (code) + live | stats-gl + particles/simMs readouts. |

All 9 phase requirement IDs trace to real source. No orphaned requirements.

### Evidence Authenticity Assessment (per verification constraint)

The BUDGET.md / 01-04-SUMMARY evidence reads as **genuine, not fabricated**:

- **Non-round, varied numbers:** maxV samples 9.5777 / 7.7707 / 9.4016 / 12.7240 / 12.0212; sweep sim-ms 1.442…8.585; comHeight monotonic-with-count 0.0498→0.0427. Fabrication tends toward clean/round.
- **Honest imperfect determinism:** two-reset delta maxV 0.107 (~1.4%) with a real explanation (sampler not frame-locked) — fabrication usually shows suspiciously perfect equality.
- **A real bug found and fixed, matching the source:** fixed-point i32 overflow at 262144 (CFL-pinned rest state) diagnosed with a confirmatory cflFactor-halving experiment; fix `FIXED_POINT_MULTIPLIER 1e7→1e6` is **present in the code** (mlsMpmSimulator.ts line 70) with a detailed rationale comment. A fabricated summary would not leave a matching, documented code change.
- **Messy real-world caveats fabrication omits:** FPS ceiling reads 75 (window on a 75Hz external display, not the 120Hz ProMotion panel); occlusion stalled rAF requiring relaunch flags; Screen Recording/accessibility permissions denied, forcing safaridriver + stall-proxy workarounds.
- **Internal arithmetic consistency:** 1557 lines ≈ 2.2 samples/s × ~11.8 min soak window (20:58–21:10) checks out.

Caveat surfaced for the live spot-check: the "~60fps" HUD claim was observed as 75fps (vsync of a 75Hz display); the 60fps case rests on sim-ms headroom (9.37ms < 16.67ms), which is sound but should be visually confirmed on the target panel.

### Anti-Patterns Found

| File | Line | Pattern | Severity | Impact |
| ---- | ---- | ------- | -------- | ------ |
| src/* | — | No TODO/FIXME/XXX/HACK/PLACEHOLDER in any source file | — | Clean |
| package-lock.json | — | `@dimforge/rapier3d-compat@0.12.0` present | ℹ️ Info | Transitive **type-only** dep of `@types/three@0.185.1` (confirmed via `npm ls`). NOT in package.json deps, NOT imported in src. Locked "no rapier in package.json or source" decision holds; coupling engine remains deferred to Phase 3. |

Build gate independently re-run: `npx tsc --noEmit` exit 0. TypeScript pinned at **5.9.3** (documented TS7 deviation) — confirmed in package.json. Dependencies: three 0.185.1, lil-gui 0.21.0, stats-gl 4.2.3 only. All three plan commits (`b22adfc`, `17c9e7b`, `3e7a0ff`) exist in git.

### Behavioral Spot-Checks

`tsc --noEmit` → PASS (exit 0). Runtime behavior (animation, controls, WebGPU) is browser-only and routed to Human Verification — cannot be exercised headless in this pass without a WebGPU display context.

### Human Verification Required

See frontmatter `human_verification` — 6 live-UAT spot-checks. These are the CLAUDE.md Definition-of-Done acceptance items (sequential screenshots proving animation, controls exercised, velocity view, camera bounds, WebGPU-absent message, and a short soak/hitch confirmation against BUDGET.md). They are spot-checks, not re-work: the code and recorded evidence already satisfy every criterion; the orchestrator's live pass confirms the running app matches.

### Gaps Summary

**No hard gaps.** All 5 success criteria and all 9 requirement IDs trace to substantive, wired source code. BUDGET.md provides internally consistent, credibly-genuine evidence for the 60fps budget (SIM-01/02) and 10-min stability soak (SIM-03). The locked "no rapier" decision holds (only a type-only transitive dep) and TypeScript is pinned at 5.9.3 as documented. The phase is code-complete; final acceptance is gated only by the live in-app-browser UAT that this verification pass cannot perform — hence `human_needed`, not `passed`.

---

_Verified: 2026-07-19T21:30:00Z_
_Verifier: Claude (gsd-verifier)_
