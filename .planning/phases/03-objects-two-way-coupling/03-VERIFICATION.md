---
phase: 03-objects-two-way-coupling
verified: 2026-07-20T12:10:00Z
status: human_needed
score: 4/4 success criteria substantively verified (1 with incomplete evidence coverage)
verified_at_commit: b15762e
overrides_applied: 0
requirements:
  - id: OBJ-01
    status: delivered
  - id: OBJ-02
    status: delivered
  - id: OBJ-05
    status: acceptable-with-caveat
  - id: OBJ-06
    status: acceptable-with-caveat
  - id: HEAT-04
    status: delivered
human_verification:
  - test: "Splash scaling vs ANGLE and vs MASS (not just velocity). Throw the same sphere at ~equal speed but shallow vs steep entry; then throw ρ0.5 vs ρ3.0 at identical velocity. Record peak comHeight rise for each."
    expected: "Steeper entry and heavier body each produce a larger peak comHeight rise; no inversion."
    why_human: "ROADMAP SC2 names three variables (velocity, angle, mass). Only velocity was measured (0.79 → 5.12 ×10⁻³ for 10×). The mechanism is generic in code, but two of three named variables have zero measurement behind them."
  - test: "Wave propagation across the surface after a hard entry — burst of screenshots ~1 s apart in surface render mode, from a fixed camera."
    expected: "Concentric surface disturbance visibly travels outward from the entry point across successive frames."
    why_human: "SC2 says 'waves propagating across the surface'. comHeight rise measures displaced MASS, not propagation. No screenshot series evidences propagation."
  - test: "Accept or reject the couplingDensityFloor = 2.0 fidelity trade-off (developer decision)."
    expected: "Decision recorded. A ρ0.5 floater sits 0.60–0.67 submerged where Archimedes predicts 0.50 (20–34% error). Floor 1.0 (pure mass-weighted) sinks it entirely — physically wrong. 2.0 is the measured best of {1.0, 1.5, 1.75, 1.9, 2.0}."
    why_human: "CLAUDE.md ranks physical accuracy top priority. This is a fidelity/behavior trade-off call, not a code defect. See detailed judgement below."
  - test: "Safari 26+ smoke test (phase DoD, explicitly deferred)."
    expected: "App boots, fluid animates, a throw lands, console clean."
    why_human: "Deferred to milestone integration gate. Requires a second browser; no automated coverage."
  - test: "Formal settle gate (a): record 30 s maxBodyV noise floor with no bodies disturbed, then confirm ≤2× that floor sustained over 60 s with bodies at rest."
    expected: "maxBodyV stays within 2× the recorded floor for the full 60 s — no slow energy growth."
    why_human: "Decay is evidenced (51.2 → 8.2 → 4.8 → 2.8 gu/s; 0.739 gu/s at rest) but the timed protocol that would catch SLOW energy injection was never run."
  - test: "Input combo (4): press Shift mid-orbit with a real pointer gesture already in progress."
    expected: "Camera keeps orbiting; aim does not hijack the in-progress gesture; no body spawns on release."
    why_human: "Code-verified only (onKeyDown skips disabling while pointersDown > 0). Synthetic events cannot model an in-progress real orbit."
notes:
  - "Working tree at verification time carried UNCOMMITTED Phase 4 bubbling work in src/sim/mlsMpmSimulator.ts that BREAKS tsc (3 errors). Phase 3 was therefore verified against commit b15762e in an isolated checkout, where tsc --noEmit and vite build both pass clean."
  - "ROADMAP declares `Mode: mvp` for Phase 3, but the goal is not in User Story form ('As a …, I want to …, so that ….'). MVP-mode User Flow Coverage was not produced; goal-backward verification was run against the four Success Criteria instead."
---

# Phase 3: Objects & Two-Way Coupling — Verification Report

**Phase Goal:** Users throw objects into the oil and every splash, wave, float, sink, and bob emerges from two-way fluid–rigid coupling
**Verified:** 2026-07-20 · at commit `b15762e`
**Status:** human_needed
**Re-verification:** No — initial verification

## Verdict

The phase goal is achieved in the codebase. This is not a stub phase: the coupling is a real, complete, bidirectional MPM solid-fluid exchange, and the four structural invariants the phase was built around all hold under direct source inspection. Nothing is FAILED.

What holds it at `human_needed` rather than `passed` is evidence coverage and one disclosed fidelity trade-off — six items below need a human, none of them a missing implementation.

## The four scrutiny invariants — all verified in source

### 1. Emergence, not scripting — VERIFIED

Full read of `rigidIntegrate` (`src/sim/mlsMpmSimulator.ts:1301-1498` at `b15762e`). The complete list of what touches body velocity, in order:

1. `v.addAssign(impulse.mul(invMass))` — decoded coupling bins
2. `omega.addAssign(...)` from the angular-impulse bins
3. `v.addAssign(gravityUniform.mul(dt))` — the same `-96` uniform particles use
4. `v.mulAssign(1 - kBodyDrag*dt)` — **kBodyDrag default 0**, confirmed at line 290
5. speed clamp (`throwSpeedClamp`)
6. basin contact (velocity reflection + recovery spring)
7. body-body contact (velocity impulse)

**There is no buoyancy term anywhere.** `grep -n "buoyan"` returns only the Boussinesq *thermal* lift on grid cells (`updateGrid`, line 679) — a fluid-temperature term, structurally unrelated to bodies. Confirmed absent from the body path.

The exchange is genuinely equal-and-opposite by construction, not by comment: `solidScatter` and `solidGather` share one `solidSample()` emitter (line 1109) producing the same clamped `vSample`, so the gather's `dImp = (vMixed − vSample)·mS` references exactly the momentum the scatter deposited, through the same grid nodes, in the same substep. Buoyancy arises because `solidScatter` runs **between p2g1 and p2g2** (`step()`, line 1659), so the EOS density read in p2g2 sees body mass — displacement pressure is the mechanism. Ordering is enforced in code, not just documented.

Live corroboration: the box quaternion stays at identity through free-fall (nothing to torque against — the correct signature of unscripted rotation) and only begins rotating on oil entry: 0° → 2.35° → 5.42° → 9.52° → 14.22° → 24.43°, then decays and **reverses** to 22.70°. A scripted spin cannot do that.

### 2. No position teleports — VERIFIED

Every contact resolution path is velocity-only:
- g2p particle-vs-body pushout (line 886-918): `particleVelocity.addAssign(nWorld.mul(-d)...)` — velocity, on a *predicted* position, before the CFL clamp.
- Basin contact (line 1407-1417): `v.subAssign(...)` reflection + `v.addAssign(n.mul(dist*GRID_SIZE))` recovery spring.
- Body-body (line 1428-1466): `v.addAssign(nBb.mul(jMag.mul(invMassSelf)))` only.

Defensive grep for position assignment in the Phase 3 paths finds only spawn, g2p's pre-existing Phase 1 hard wall clamp, and the two advection stores (`pos.addAssign(v.div(GRID_SIZE).mul(dt))`). No contact-resolution teleport exists.

### 3. No Rapier — VERIFIED (with a note)

`package.json` dependencies: `lil-gui`, `stats-gl`, `three` only. Zero `@dimforge` imports in `src/`. `@dimforge/rapier3d-compat@0.12.0` *is* present in `node_modules` — it resolves as a transitive dependency of the dev-only `@types/three`, not a project dependency. The locked decision holds; the GPU-resident 6-DOF integrator in `rigidIntegrate` is the sole rigid solver.

### 4. couplingDensityFloor — LEGITIMATE COUPLING PARAMETER, but with real disclosed fidelity cost

**Judgement: it does NOT compromise the "no hand-coded forces" claim. It DOES carry a measurable fidelity cost that is a developer decision.**

Why it is not a hand-coded force:
- It is a **scalar coupling weight**, not a directional term. `mS = max(relDensity, floor)·restDensity·V/4096` scales the mass in the exchange; it contributes no direction, no `+ρVg` term, no depth dependence, no up-vector.
- Direction, magnitude-vs-depth, bob, damping and torque still come entirely from the pressure field.
- The physical mass is correctly separated: gravity and inertia use true `invMass` from `spawnBody`; only exchange uses floored `mS`. The code separates these explicitly (`mS` vs `mSTrue`, lines 1144-1165), and the Archimedes diagnostic was fixed in `9a30da3` specifically because mixing the two produced `subRatio` 3.38.
- Raising exchange mass moves a sampled coupling toward its hard-BC limit — an immovable-obstacle boundary condition is the *correct* rigid-fluid BC, and under-resolved sampled coupling systematically under-delivers momentum. This is the documented research fallback, not an invention.

Where the phase docs overstate: the code comment at line 322 says "mixing conserves momentum for ANY exchange mass". That is true of the body↔grid *exchange*, but incomplete — the inflated `mS` also lands in the grid **mass** channel that p2g2's EOS density reads, so for a ρ0.5 body the fluid responds to ~4× more mass than physically exists. The fluid is disturbed more than the real body would disturb it. That is not a neutral reweighting, and it is precisely why the measured error appears.

The measured consequence, honestly recorded in `03-03-LIVE-UAT.md`: ρ0.5 floater equilibrates at `subRatio` 0.595 / 0.639 / 0.668 vs Archimedes 0.50 — a **20–34% overshoot**. The sweep is credible (floor 1.0 → sinks entirely, 1.5 → hovers submerged, 1.75 → 86%, 1.9 → 75%, 2.0 → 60–67%), and the diagnostic measuring it was validated against closed-form spherical-cap geometry to three decimals (0.2366 measured vs 0.236 predicted).

The trade-off is real: at the "off" position the qualitative behavior is **wrong** (light bodies sink); at 2.0 it is qualitatively right and quantitatively ~25% off. Given CLAUDE.md ranks physical accuracy top priority, this is escalated as a developer decision rather than silently accepted.

### 5. Perf-gate exclusion methodology — SOUND, and the gate does not depend on it

Caveat 5 of `03-04-PERF.md` is load-bearing by its own admission, so I checked the mechanism rather than the claim.

`MAX_STEPS_PER_FRAME = 2` is confirmed in `src/controls/timeControl.ts:7`, and the compute timestamp sums all compute passes in a frame. So after a 60–134 ms stall the accumulator **will** have granted 2 steps — the double-count is a deterministic consequence of the design, not a hypothesis. The arithmetic is self-consistent: the excluded readings (13.17 / 13.50 / 13.89 / 14.61 / 14.88 ms) are all ≈2× the 6.03–6.42 ms median and halve to 6.6–7.4 ms/step, landing right on the unexcluded distribution. A genuine single 14.88 ms step would be 2.4× the median with no proposed mechanism.

Weakness: the classification is inferred from stall-adjacency, not instrumented. Tagging each fresh `simMs` with the step count actually granted that frame would settle it outright and is cheap — recommended for the Phase 4 perf gate.

**Decisive point:** the fps verdict is an independent measurement that does not use `simMs` at all. rAF frame deltas gave 74.4–75.0 fps with ≥99.2% of frames on a 75 Hz cadence (13.33 ms — stricter than the project's own 60 fps bar), across all six loaded samples. Even if every excluded reading were counted as a real single step, the app was directly observed holding cadence. The gate stands.

## Success Criteria

| # | Criterion | Status | Evidence |
|---|-----------|--------|----------|
| 1 | Shift-drag aims with visible trajectory arc; release throws at aimed velocity/angle; plain drag still orbits | VERIFIED | `throwControl.ts` (400 lines, fully wired via `main.ts:417`). Live: combos (1)(2)(3) PASS; arc `visible:true drawRangeCount:4` during aim, `false`/0 on release; velocity linear — 10× drag → 10× speed (5.03 → 50.31 gu/s). Combo (4) code-verified only. |
| 2 | Hard flick → big splash with waves propagating; gentle → small ripple; scales with velocity, angle, and mass | PARTIAL | Velocity measured: peak comHeight rise 0.79 → **5.12** ×10⁻³ for 10× entry velocity, non-inversion passes. **Angle and mass unmeasured. Wave propagation not evidenced.** Mechanism is generic in code (`solidScatter` deposits full `mS·vSample` vector; `mS ∝ relDensity·V`), so both should follow — but they were not tested. |
| 3 | Dense sink, light float and bob, continuous displacement/drag, stable settle without energy injection | VERIFIED (caveat) | Floaters float, sinkers rest at floor+radius (y=0.0781 exactly, twice independently). `maxBodyV` decays 51.2 → 8.2 → 4.8 → 2.8 gu/s; 0.739 at rest. Box wobble reverses rather than spinning. `nanCount` 0 throughout every run. Caveats: Archimedes 20–34% high (see §4); formal timed settle protocol not run. |
| 4 | Cold/frozen object creates a local cool zone the convection carries and mixes away | VERIFIED | Slice-view sequence at 200 °C steady state: pre-drop uniformly hot → entry shows **distinct dark-blue cold halo** → +1200 frames **cold zone completely gone**. Achieved through the *existing* thermal machinery — `thermalKernel` untouched; the body temperature scatter (line 1222) does all the work. The absent global `meanT` dip is correctly explained (r=3-cell sphere vs 262,144 particles' thermal mass), not hand-waved. |

## Requirements Traceability

| Req | Description | Source | Live Evidence | Status |
|-----|-------------|--------|---------------|--------|
| OBJ-01 | Aim/throw by modifier drag, controlling entry velocity and angle; plain drag orbits | `throwControl.ts:187` slingshot mapping (`camRight`/`elevDir`, θ knob), `:294-372` OrbitControls arbitration, `main.ts:340` `throwBody` → `spawnBody` | Linear velocity mapping 10×→10×; combos 1-3 PASS live; combo 4 code-verified | delivered |
| OBJ-02 | Trajectory preview arc while aiming | `throwControl.ts:222-261` CPU parabola using `GRAVITY` **exported from the simulator** with the same `/GRID_SIZE` division `rigidIntegrate` applies — the preview cannot diverge from the integrator | Arc visible during aim (gold curve, screenshot), hidden on release. Was found **entirely broken** by live UAT (origin z=1.0469 outside basin → 1 point → never drawn) and fixed in `743d380` | delivered |
| OBJ-05 | Splash and waves scale with entry velocity, angle, and mass | `solidScatter` (line 1197) deposits `mS·vSample` into shared grid nodes; `mS` carries mass, `vSample` carries the full velocity vector including direction | Velocity scaling measured (0.79 → 5.12 ×10⁻³). Angle, mass, and wave propagation **not measured** | acceptable-with-caveat |
| OBJ-06 | Float/sink by density, continuous displacement/drag/bobbing while immersed | `solidGather` (line 1238) → bins → `rigidIntegrate` impulse; `subRatio` diagnostic validated against spherical-cap geometry | Floaters float, sinkers rest at floor+radius, bob damps, `subRatio` 1.0133 (fully submerged) / 0.2366 vs 0.236 predicted | acceptable-with-caveat (Archimedes 20–34% high at `couplingDensityFloor` 2.0) |
| HEAT-04 | Cold/frozen objects create local cool zones the fluid carries and mixes away | Body temperature scattered as `massContrib·bodyT` (line 1222) → `updateGrid` `tCell` → reduced Boussinesq lift → descending cold plume. Uptake via heat bin (line 1362) at `kBodyHeatRate`; frozen preset uses 0.05 so the halo persists | Three-stage slice-view sequence: uniform → dark-blue halo → mixed away | delivered |

## Key Link Verification

| From | To | Via | Status |
|------|-----|-----|--------|
| `throwControl` pointerup | `sim.spawnBody` | `onThrow` → `main.ts:340 throwBody` | WIRED |
| `solidScatter` | p2g2 EOS density | dispatch ordering in `step()` line 1659 (between p2g1 and p2g2) | WIRED — this ordering IS the buoyancy mechanism |
| `solidGather` | `rigidIntegrate` | `binsBuffer` atomics → `decodeBin` → `v.addAssign(impulse·invMass)` | WIRED |
| `bodyBuffer` | rendered meshes | `bodyView.ts` positionNode, zero readback, added to main scene so SSF refracts it | WIRED |
| body temperature | thermal field | `atomicAdd(cell.temp, massContrib·bodyT)` → `updateGrid` `tCell` | WIRED |
| `GRAVITY` | preview arc | exported constant, same `/GRID_SIZE` division | WIRED |
| zero-body idle skip | dispatch | `if (activeBodyCount > 0)` guards in `step()` and `main.ts:630` | WIRED — measured, +0.00 ms idle |

## Post-Merge Gate

| Check | Result |
|-------|--------|
| `tsc --noEmit` at `b15762e` (isolated checkout) | PASS — exit 0 |
| `vite build` at `b15762e` | PASS — built in 170 ms, 992.94 kB |
| `tsc --noEmit` on the **current working tree** | **FAIL — 3 errors** (`OBJECT_POOL` unused, `spawnMoistureUniform` unused, `bubbleCount` missing from `DiagSample`) |

The working-tree failure is **uncommitted Phase 4 bubbling work in progress**, not Phase 3 output. Phase 3 is clean at its own commit. Flagged so it is not mistaken for a Phase 3 regression, and so Phase 4 knows it currently has a broken typecheck.

## Anti-Patterns Found

| File | Pattern | Severity | Assessment |
|------|---------|----------|------------|
| `mlsMpmSimulator.ts:290` | `kBodyDragUniform = uniform(0)` | Info | Deliberate — the sanctioned stability reserve, documented as off by default. Not a stub. |
| `mlsMpmSimulator.ts:322` | Comment overstates momentum conservation under a floored exchange mass | Warning | See §4. The claim is true of the exchange, incomplete about the fluid's own EOS density. |
| — | No `TODO` / `FIXME` / `TBD` / `XXX` in Phase 3 source | — | Clean. |
| — | No stub returns, no placeholder kernels, no empty handlers | — | Clean. |

## Evidence-Quality Findings

1. **Screenshot artifacts do not exist.** `03-04-PERF.md:132` cites "Evidence: `loaded-0/1/2.png`" and states "consecutive screenshots byte-differ (animating)". No `.png` files exist anywhere in the repo and none are git-tracked. The observations were presumably made live, but the artifacts were not retained, so the animation claims cannot be re-checked. Given CLAUDE.md's explicit screenshot-burst mandate, retaining these matters — recommend committing UAT screenshots under the phase directory going forward.
2. **Perf numbers measured at `f5d66e7`, not the phase-final `b15762e`.** The inference that they carry (later commits touch only `throwControl.ts` plus an `export` keyword) is checkable and correct — `git` confirms no kernel or frame-loop change between them. Acceptable.
3. **REQUIREMENTS.md bookkeeping is stale:** OBJ-01 and OBJ-02 still show `[ ]` / "Pending" despite being delivered and live-verified. ROADMAP likewise shows plans 03-03/04/05 unchecked and progress "2/5 In Progress". Bookkeeping only — normally closed by the phase-completion workflow.
4. **MVP mode declared but goal is not a User Story.** ROADMAP sets `Mode: mvp` for Phase 3, but the goal does not match the required `As a …, I want to …, so that ….` form, so no User Flow Coverage table was produced. Either fix the goal form or drop the mode flag.

## Gaps Summary

No must-have is failed. The coupling physics is real, substantive, correctly ordered, and structurally free of the anti-patterns the phase was warned about — and the two bugs live UAT caught (a preview arc that never rendered, and a pointer-capture path that could permanently disable the camera) are strong evidence the UAT was actually adversarial rather than confirmatory.

Six items need a human before this can be called `passed`:

1. **Splash scaling vs angle and mass** — SC2 names three variables; one was measured. The mechanism is generic, but "should follow" is not evidence.
2. **Wave propagation** — SC2's words. `comHeight` rise measures displaced mass, which is a different quantity.
3. **`couplingDensityFloor` = 2.0 trade-off** — a 20–34% Archimedes error against a project that ranks fidelity first. Not a defect; a decision.
4. **Safari smoke** — deferred by the orchestrator.
5. **Formal settle-gate timing protocol** — decay is well evidenced, but the timed protocol is the one that catches *slow* energy injection.
6. **Input combo (4)** — code-verified only.

Items 4-6 are the gaps the orchestrator already recorded, and its judgement that they do not block the phase goal is **correct**: each is protocol formality over behavior already demonstrated. Items 1-2 were not on that list and are the more substantive finding — SC2 is the one success criterion whose evidence is narrower than its own wording. Item 3 is a genuine escalation, not a formality.

---

_Verified: 2026-07-20T12:10:00Z_
_Verifier: Claude (gsd-verifier) — goal-backward, adversarial stance_
