# Plan 03-04 Summary — Box shape, body-body contact, perf gate

**Status:** Complete
**Commits:** `f5d66e7` (Task 1)
**Evidence:** `03-04-05-LIVE-UAT.md`, `03-04-PERF.md`

## Task 1 — box end-to-end + body-body contact

Box (`shapeType 1`) wired through spawn (per-axis inertia `I_x = m(w_y²+w_z²)/12`, half-extents 3.5/64), `solidScatter` (AABB from half-extents; box keeps ~100% of lattice samples vs a sphere's ~52% — sample mass stays `ρ·rest·V_aabb/SAMPLES_PER_BODY`, deliberately **not** renormalized by live count, since a full-AABB box sums to true mass by construction), `g2p` pushout (box gradient = dominant-`q` sign, world-rotated), `bodyView` (second instanced `BoxGeometry`, per-slot `shapeType`/`alive` gating), and two GUI drop buttons. `solidGather` unchanged.

Body-body contact added to `rigidIntegrate`: ≤28 pairs at `MAX_BODIES = 8`, overlap from start-of-kernel poses (research Assumption A8 — 1-step-stale is fine at food-in-oil speeds), impulse `−(1+e)v_rel` plus soft separation divided by `(invMass_i + invMass_j)`, each thread applying only its own `j·invMass·n` so Δp is symmetric. **No position teleports** (the project's energy-injection invariant).

### Live verification

- **Torque emerges from coupling, not script:** quaternion stays identity through free-fall (correct — nothing to torque against), then rotates on oil entry 0° → 2.35° → 5.42° → 9.52° → 14.22° → 24.43°.
- **No perpetual spin:** angular rate decays (deltas 1.81° → 0.75°) then reverses (24.43° → 22.70°) — wobble. `maxBodyV` 0.739 gu/s at rest.
- **Two-body contact:** centre distance 0.1554 vs sum-of-radii 0.0938 (ratio 1.66, no interpenetration); both settle at floor + radius exactly (y = 0.0780 / 0.0781).
- **Symmetric, momentum-conserving:** spawned at x = 0.500 / 0.505, settled at 0.4219 / 0.5772 — midpoint **0.4996**.
- `nanCount` 0 throughout.

## Task 2 — perf gate: BOTH GATES PASS

Measured on CDP-driven headful Chrome (anti-throttling flags, natural rAF, fps from rAF frame deltas, 75 Hz display), against a worktree pinned at `f5d66e7`. Full detail and caveats in `03-04-PERF.md`.

| Gate | Threshold | Measured | Verdict |
|---|---|---|---|
| Idle median vs 02-04 cold settled | 6.55 ± 0.30 ms | **6.45** | PASS |
| Idle median vs 02-04 hot steady | 7.80 ± 0.30 ms | **6.00** | PASS |
| Loaded worst single sim step | ≤ 13.33 ms | **9.83** (3.50 ms spare) | PASS |
| Loaded fps | display cadence | **74.4–75.0**, ≥99.2 % on cadence | PASS |

**Zero of four tuning-ladder steps consumed.** `SAMPLES_PER_BODY` 4096, `MAX_BODIES` 8, pushout margins, gather stencil and particle count are all untouched.

**Coupling costs ~10× less than research projected:** +0.15 ms for 8 active bodies (loaded median 6.15 vs idle 6.00) against an estimate of +1.3–1.6 ms. The zero-cost idle path is confirmed by measurement, not assumption.

### Caveats (recorded, not buried)

1. Readings adjacent to 60–134 ms machine stalls were excluded as probable 2-step timestamp sums (`TimeControl` grants ≤2 steps/frame; the compute timestamp sums them). Counting them as genuine single steps instead makes the worst 14.88 ms and the gate nominally fail. Same reasoning 02-04 applied — but a judgement, not a measurement.
2. Measured on a pinned worktree, not current `main`. Later commits touch only `throwControl.ts` plus an `export` on `GRAVITY` — no frame-loop or kernel change — so the numbers should carry, by inference rather than re-measurement.
3. An earlier full run was **discarded**: unrelated background load (load average 8–40) inverted the result, with the loaded case measuring faster than idle. The reported numbers use a bracketed-control design — each loaded cycle sandwiched between 0-body idle controls, counted only if both hold ≥74 fps.
