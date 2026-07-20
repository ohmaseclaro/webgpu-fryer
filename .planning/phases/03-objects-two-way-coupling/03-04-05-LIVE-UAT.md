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
