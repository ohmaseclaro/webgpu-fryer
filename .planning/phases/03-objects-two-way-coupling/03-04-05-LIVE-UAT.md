# Phase 3 Plans 03-04 & 03-05 — Live UAT (orchestrator)

**Date:** 2026-07-20
**Commits under test:** `f5d66e7` (03-04 Task 1), `9c7c66c` + `3f73add` (03-05 Tasks 1-2), `743d380` (arc/pointer fixes found by this UAT)

## Plan 03-04 Task 1 — box shape + body-body contact

| Check | Result | Evidence |
|---|---|---|
| Box renders | PASS | instanced `BoxGeometry` mesh visible in the oil |
| Torque emerges from coupling (no scripted rotation) | PASS | quaternion identity in free-fall (correct — nothing to torque against), then rotates on oil entry: 0° → 2.35° → 5.42° → 9.52° → 14.22° → 24.43° |
| Rotation damps, no perpetual spin | PASS | angular rate decays (deltas 1.81° → 0.75°) then **reverses** (24.43° → 22.70°) — wobble, not spin. `maxBodyV` 0.739 gu/s at rest |
| Two-body contact, no deep interpenetration | PASS | two ρ3.0 spheres dropped on the same spot; centre distance **0.1554** vs sum-of-radii **0.0938** (ratio 1.66) |
| Contact impulses symmetric / momentum-conserving | PASS | spawned at x = 0.500 / 0.505, settled at x = **0.4219** and **0.5772** — midpoint **0.4996**, i.e. separation is symmetric about the spawn point |
| Both settle | PASS | both at y = 0.0780 / 0.0781 = floor + radius exactly |
| `nanCount` | PASS | 0 throughout |

## Plan 03-05 Tasks 1-2 — aim-and-throw + preview arc

### Four-combination input matrix (research Pitfall 8)

| Combo | Result |
|---|---|
| (1) plain drag | PASS — spawns nothing |
| (2) shift-drag | PASS — spawns exactly one body |
| (3) Shift released mid-drag | PASS — throw completes on pointerup (27.21 gu/s); pointer capture holds the aim |
| (4) Shift pressed mid-orbit | Code-verified (`onKeyDown` skips disabling when `pointersDown > 0`); not reproducible via synthetic events |

### OBJ-01 velocity control

| drag | resulting speed |
|---|---|
| short (40, 20) px | 5.03 gu/s |
| long (400, 200) px — 10× | **50.31 gu/s** — exactly 10× |

Mapping is linear in drag length, as designed. Clamped to `throwSpeedClamp` (90 gu/s).

### OBJ-02 trajectory preview arc

| Check | Result |
|---|---|
| Arc visible during aim | PASS (after fix) — `visible: true`, `drawRangeCount: 4`; gold curve above the oil in screenshot |
| Arc hidden on release | PASS — `visible: false`, `drawRangeCount: 0` |
| Throw spawns on release | PASS |
| Arc shares integrator constants | Code-verified — `GRAVITY` exported from `mlsMpmSimulator`, `G_WORLD = GRAVITY/GRID_SIZE = −1.5`, same division as `rigidIntegrate` (research Pitfall 2) |

## Bugs found by this UAT (both fixed in `743d380`)

**BUG 1 — OBJ-02 was broken: the preview arc never rendered.** All CLI checks (tsc, build, greps) passed; the arc object existed with correct maths; but it never became visible.

Root cause found by inspecting the live scene graph: `drawRangeCount` was **1**, and `arcLine.visible = count >= 2` therefore never fired. The launch origin is computed as `basinCenter.xz + normalize(cameraXZ − basinCenterXZ) · 0.55` in a normalized `[0,1]³` domain whose walls are at `0.0313`/`0.9688` — so a 0.55 radial offset from centre 0.5 reaches **1.05, outside the basin**. Measured live:

```
camera position:      [0.275, 1.400, 2.614]
computed origin XZ:   [0.4419, 1.0469]   ← z outside
wall bounds:          [0.0313, 0.9688]
origin outside walls: true
```

The arc trims at the walls, so sample 0 was already out of bounds → one point → never drawn. **Fix:** clamp `origin.x`/`origin.z` to `[WALL_MIN + 0.05, WALL_MAX − 0.05]` after the radial offset — clamping (not merely a smaller offset) is what makes it correct at every camera azimuth.

**BUG 2 — unguarded `setPointerCapture` could leave the camera permanently disabled.** In `onPointerDown` the call sat *after* `aiming = true` and `controls.enabled = false`, unwrapped. A `NotFoundError` (pointer released/cancelled between dispatch and handler, or a synthetic pointer) aborts the handler, skipping `updateArc()` and leaving orbit disabled. Against this project's "never permanently break" requirement that is a real hazard. **Fix:** `try/catch` around the capture (best-effort), so the handler always reaches `updateArc()`; `endAim()` restores `controls.enabled = !shiftHeld` and `dispose()` forces it true.

This is a good example of why the project mandates live UAT: both bugs were invisible to typecheck, build, and grep-based verification.

## Not covered here

- **Perf gate (03-04 Task 2)** — dispatched separately to a CDP-driven headful Chrome. Cannot be measured from this browser pane: manual frame-pumping corrupts the GPU timestamp query pool (observed `simMs` 139 ms, `renderMs` 1495 ms — garbage) and natural rAF is suspended here (measured fps = 0). See `03-04-PERF.md`.
- **03-05 Task 3** (full phase-exit UAT + Safari smoke) — pending, after the perf gate.
- Combo (4) live reproduction — synthetic events cannot model an in-progress real orbit gesture.

## Phase exit — OBJ-05 splash scaling (03-05 Task 3, partial)

`maxV` is **not** a usable splash metric: it saturates at the CFL cap (24 gu/s) for any real entry — exactly the research Pitfall 4 caveat that splash *mass* scales while fluid *speed* saturates. Peak `comHeight` rise (displaced fluid mass) is the correct proxy and is what is measured here. Fluid re-settled to baseline between trials; ρ3.0 sphere, radius 3 cells, identical entry point.

| Entry velocity | baseline comHeight | peak comHeight | rise (×10⁻³) |
|---|---|---|---|
| gentle, vy = −8 | 0.0981 | 0.0989 | **0.79** |
| hard, vy = −80 | 0.0955 | 0.1007 | **5.12** |

**10× entry velocity → 6.5× displaced mass.** Splash scales with entry velocity, and the **non-inversion check passes** (the hard entry splashes larger, never smaller, than the gentle one) — the specific failure mode research Pitfall 4 warned about.

Sub-linear scaling (6.5× for 10× velocity) is expected and physical: the fluid velocity field is CFL-clamped, so additional entry momentum spreads into displaced mass rather than raw speed.

## Perf gate result (03-04 Task 2) — PASS, see `03-04-PERF.md`

Measured on CDP-driven headful Chrome (anti-throttling flags, natural rAF, 75 Hz display), against a worktree pinned at `f5d66e7`.

| Gate | Threshold | Measured | Verdict |
|---|---|---|---|
| Idle median vs 02-04 cold settled | 6.55 ± 0.30 ms | **6.45** | PASS |
| Idle median vs 02-04 hot steady | 7.80 ± 0.30 ms | **6.00** | PASS |
| Loaded worst single sim step | ≤ 13.33 ms | **9.83** (3.50 ms spare) | PASS |
| Loaded fps | display cadence | **74.4–75.0**, ≥99.2 % on cadence | PASS |
| nanCount / console | 0 / clean | 0 / clean | PASS |

**Zero of four tuning-ladder steps consumed** — `SAMPLES_PER_BODY`, `MAX_BODIES`, pushout, stencil and particle count all untouched.

**Coupling is ~10× cheaper than research estimated:** +0.15 ms for 8 active bodies (loaded median 6.15 vs idle 6.00), against a projected +1.3–1.6 ms.

Two caveats carried from that report, recorded rather than buried:
1. **Caveat 5 (load-bearing judgement).** Readings adjacent to 60–134 ms machine stalls were excluded as probable 2-step timestamp sums (`TimeControl` grants up to 2 steps/frame and the compute timestamp sums them). If those are instead counted as genuine single steps, the worst becomes 14.88 ms and the gate nominally fails. The exclusion follows the same reasoning 02-04 applied, but it is a judgement, not a measurement.
2. **Measured on a pinned worktree at `f5d66e7`**, not current `main`, because concurrent commits were hot-reloading the page mid-sample. The later commits (`3f73add`, `743d380`, `9c7c66c`) touch only `throwControl.ts` and add `export` to `GRAVITY` — no frame-loop or kernel changes — so the numbers should carry, but that is an inference rather than a re-measurement.

An earlier full run was **discarded** because unrelated background load (load average 8–40) inverted the result (loaded measuring *faster* than idle). A bracketed-control design — each loaded cycle sandwiched between 0-body idle controls, counted only if both hold ≥74 fps — was used for the reported numbers.

## SC2 evidence gap closure — mass scaling (post-verification)

The Phase 3 verifier correctly noted SC2 names velocity, angle AND mass but only velocity was measured. Mass now measured (angle deferred to batch with a stable tree — hot reloads from concurrent Phase 4 work were resetting the sim mid-trial).

**MASS at identical entry velocity (vy = −40, radius 3, same entry point):**

| body density | displaced-mass rise (×10⁻³) |
|---|---|
| ρ0.5 (light) | 2.09 |
| ρ3.0 (heavy) | **6.76** |

Heavier body displaces **3.2× more** fluid at the same entry velocity — splash scales with mass. Sub-linear vs the 6× mass ratio, consistent with the CFL-clamp caveat (D-2 in KNOWN-DEVIATIONS.md): extra momentum spreads into displaced mass rather than raw speed. Combined with the earlier velocity result (10× velocity → 6.5× displacement) and the non-inversion check, OBJ-05's velocity and mass clauses are both evidenced. Angle clause still pending.
