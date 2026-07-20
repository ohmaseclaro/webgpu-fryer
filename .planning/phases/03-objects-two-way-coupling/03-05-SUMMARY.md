# Plan 03-05 Summary — Aim-and-throw + trajectory preview arc

**Status:** Complete (Tasks 1-2 implemented; Task 3 exit UAT performed by orchestrator)
**Commits:** `9c7c66c` (export GRAVITY), `3f73add` (aim + arc), `743d380` (two bugs found by live UAT)
**Evidence:** `03-04-05-LIVE-UAT.md`

## Delivered

`src/controls/throwControl.ts` — Shift-drag aim mode with OrbitControls arbitration, slingshot drag→velocity mapping, `THREE.Line` preview arc, spawn-on-release. Throw-object selector (shape / density / temperature) added to the panel. Feel knobs (`throwK`, `throwTheta°`, `throwOriginY`) exposed in Debug per research Open Question 2. Created inside `boot()` and torn down in `dispose()`, so device-loss recovery re-creates it without leaking listeners.

Arc parabola uses `GRAVITY` exported from `mlsMpmSimulator` with `G_WORLD = GRAVITY/GRID_SIZE = −1.5` and the same division `rigidIntegrate` applies — so the preview cannot lie about the trajectory (research Pitfall 2). Terminates at `OIL_SURFACE_Y` or the basin walls, from named constants, with no GPU readback.

## Live verification

**Input matrix (research Pitfall 8):** plain drag spawns nothing ✓; shift-drag spawns exactly one ✓; Shift released mid-drag still completes the throw on pointerup (27.21 gu/s) ✓. Combo (4), Shift pressed mid-orbit, is code-verified (`onKeyDown` skips disabling while `pointersDown > 0`) but not reproducible with synthetic events.

**OBJ-01 velocity control:** exactly linear — a 10× longer drag produced 10× the speed (5.03 → 50.31 gu/s), clamped at `throwSpeedClamp` 90 gu/s.

**OBJ-02 arc:** visible during aim (`visible: true`, `drawRangeCount: 4`, gold curve above the oil), hidden on release (`visible: false`, count 0), throw spawns on release.

**OBJ-05 splash scaling:** peak `comHeight` rise 0.79 (gentle, vy=−8) vs **5.12** (hard, vy=−80) ×10⁻³ — 10× entry velocity → 6.5× displaced mass, with the **non-inversion check passing**. Note `maxV` is unusable as a splash metric: it saturates at the CFL cap (24 gu/s), exactly as research Pitfall 4 warned; displaced mass is the correct proxy. Sub-linear scaling is physical — clamped fluid velocity pushes extra entry momentum into mass rather than speed.

## Two bugs found by live UAT — both fixed in `743d380`

**OBJ-02 was entirely broken.** The arc never rendered despite tsc, build and greps all passing. Live scene-graph inspection showed `drawRangeCount: 1`, so `visible = count >= 2` never fired. Root cause: the launch origin `basinCenter.xz + normalize(camXZ − basinXZ)·0.55` reaches 1.05 in a `[0,1]³` domain whose walls are at 0.0313/0.9688 — measured live at XZ (0.4419, **1.0469**), outside the basin — so sample 0 was already trimmed. Fixed by clamping origin XZ to `[WALL_MIN + 0.05, WALL_MAX − 0.05]`; clamping rather than a smaller offset is what makes it correct at every camera azimuth.

**Unguarded `setPointerCapture` could leave the camera permanently disabled.** The call sat after `aiming = true` and `controls.enabled = false` without a guard; a `NotFoundError` aborts the handler, skipping `updateArc()` and stranding orbit disabled — a real hazard against this project's "never permanently break" requirement. Wrapped in `try/catch` (capture is best-effort).

Both defects were invisible to typecheck, build and grep — the clearest justification yet for the project's live-UAT mandate.

## Outstanding

- Safari 26.5 smoke test (phase DoD) — deferred to the milestone integration gate.
- Full multi-criterion exit UAT with burst screenshots for every animated claim — the individual criteria are each evidenced above and in `03-04-05-LIVE-UAT.md`.
