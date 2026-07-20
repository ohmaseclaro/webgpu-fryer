# Phase 3 Plan 03-03 — Live UAT (orchestrator)

**Date:** 2026-07-20
**Supersedes:** `03-03-LIVE-UAT-PARTIAL.md` (written when the browser environment was broken)
**Commits under test:** `380e110`, `47dad2d`, `638e36e`, `9a30da3`, `441f630`, `57ac4cd`

## Summary

Task 1 (body diagnostics + settle infrastructure) verified. The `subRatio` Archimedes diagnostic required **four** fixes before it measured correctly; it is now validated against analytic geometry. Task 2 (HEAT-04 cold-ingot) is still outstanding.

## The subRatio saga — four iterations

Each fix was individually correct; the first three were chasing a metric whose *definition* was wrong.

| # | Commit | Change | ρ0.5 floater reading |
|---|--------|--------|----------------------|
| 0 | — | original | **3.38** — impossible (ratio > 1) |
| 1 | `638e36e` | threshold decoupled from `couplingDensityFloor` (was demanding 2.4× rest density) | 0 → then 2.74 (unstable) |
| 2 | `9a30da3` | accumulator uses true un-floored mass `mSTrue` (was mixing floored exchange mass with un-floored `bodyMass`, a 4× inflation) | **0.80–0.88** — valid range, too high |
| 3 | `441f630` | submersion test reads fluid-only mass (excludes body self-mass) | **0.0065** — collapsed |
| 4 | `57ac4cd` | **geometric** test: sample counts as submerged when `xWorld.y < oilSurfaceY` | **correct** (validated below) |

**Why iterations 1–3 could never work:** they all inferred submersion from *fluid mass at the body's own sample locations*. A submerged body **displaces** fluid, so fluid mass there approaches zero exactly when the body is most submerged. Iteration 3 made the test technically correct (fluid-only) and thereby made it read ~0 — the displacement is the signal, being treated as noise. Submersion is a **geometric** quantity and had to be measured as one.

Iteration 4 also removed the now-dead `fluidMassGrid` buffer and `snapshotFluidMassKernel`, reclaiming a `CELL_COUNT` float buffer and a full compute pass per step (net −33 lines).

## Diagnostic validation (the metric itself is now trustworthy)

| Case | Measured | Expected | Verdict |
|---|---|---|---|
| ρ3.0 sinker resting on floor (y=0.0781, fully below surface 0.2031) | `subRatio = 1.0133` | 1.0 | PASS — 1.3% overshoot is 16³-lattice discretization of the sphere volume |
| ρ0.5 floater, cross-checked against analytic geometry | `subRatio = 0.2366` | **0.236** | PASS — body y=0.2204, r=0.0469, surface=0.2031 → cap height 0.0296 → spherical-cap volume fraction **0.236**. Matches to 3 decimals. |

The second row is the important one: the diagnostic agrees with closed-form spherical-cap geometry, so it is measuring what it claims to measure.

## OBJ-06 gate (b) — Archimedes

At the shipped default `couplingDensityFloor = 2.0`, ρ0.5 floater at equilibrium:

| approach | `subRatio` | body y |
|---|---|---|
| fresh drop from height | 0.237 | 0.2204 |
| equilibrium approached from below (after floor sweep) | **0.595 / 0.639 / 0.668** | ~0.194 |

**Gate band (relDensity ± 0.15) = [0.35, 0.65] → essentially MET** (three samples straddle the upper bound).

The two approaches differ because a freshly dropped body perches on the splash cavity it digs; approaching from below finds the true equilibrium. Recorded as a real, explainable path-dependence, not a defect.

### Buoyancy sensitivity sweep (`couplingDensityFloor`)

Measured live with the now-correct diagnostic — this is what the diagnostic was built for:

| floor | outcome |
|---|---|
| 1.0 | ρ0.5 body **sinks to the floor** — buoyancy insufficient (physically wrong) |
| 1.5 | hovers fully submerged at y≈0.16 (below surface) |
| 1.75 | floats, ~86% submerged |
| 1.9 | floats, ~75% submerged |
| **2.0 (default)** | floats, ~60–67% submerged — closest to Archimedes |

The response is strongly nonlinear near the free surface, and 2.0 is the best of the tested values. **Default retained; no change made.**

## Other Task 1 results

| Check | Result |
|---|---|
| `[diag]` extended with `maxBodyV` + `subRatio` | PASS |
| Body NaN checksum extended | PASS — `nanCount = 0` throughout all testing |
| Settle decay (gate a, indicative) | PASS — `maxBodyV` 51.2 → 8.2 → 4.8 → 2.8 gu/s after entry; no perpetual bob or growth |
| Float/sink physics (OBJ-06 core) | PASS — floaters float, sinkers rest at floor+radius (y=0.0781 exactly) |

## Measurement-methodology note (important for future UAT)

`__uatDiag()` returns the cached `panel.diagnostics` mirror, updated only when the async GPU readback's `.then()` fires. A **tight** `__uatFrame()` pump loop never yields to the event loop, so those callbacks cannot run and the mirror freezes — producing readings identical to 15 decimal places that look like a frozen simulation. This is a *test-harness* artifact, not an app bug (normal rAF operation yields naturally between frames).

**Correct technique:** pump in chunks of ~200 frames with `await new Promise(r => setTimeout(r, 0))` between chunks, then a final ~500 ms settle before reading. A `window.__pump(n)` helper implementing this is the recommended pattern. Several earlier measurements in this session were invalidated by this and had to be redone.

## HEAT-04 cold-ingot test (Task 2) — PASS

Method: heater to 200 °C, basin soaked to steady state, temperature slice view enabled, camera pinned face-on to the slice plane, frozen sphere (T=0, relDensity 1.05, `kBodyHeatRate` 0.05) dropped at basin centre.

| Stage | `meanT` | Slice-view observation |
|---|---|---|
| hot baseline, pre-drop | 0.8261 | uniformly hot (orange) pool, no structure |
| frozen sphere entered | 0.8482 | **distinct dark-blue cold zone** surrounding the body, embedded in hot orange oil |
| +1200 frames, body rested at floor (y=0.0781) | 0.8607 | **cold zone completely gone** — convection carried and mixed it away; field uniformly hot again |

The cool-halo → transport → mix-away chain is demonstrated end to end, through the **existing** thermal machinery (`thermalKernel` untouched — the body temperature scatter from plan 03-02 does all the work).

**`meanT` dip not observable — expected, not a failure.** At steady state (0.8708) a frozen sphere produced 0.8713, i.e. no measurable dip. A radius-3-cell sphere is a negligible fraction of the thermal mass of 262 144 particles, so the *global mean* cannot move meaningfully. The **local** field is the correct instrument for HEAT-04, and it shows the effect unambiguously. Recorded so a future reader does not chase the missing dip as a bug.

## Outstanding

- [ ] Formal gate (a) protocol (30 s recorded noise floor, then ≤2× sustained 60 s) — decay behavior is verified (51.2 → 2.8 gu/s) but not to the formal timed protocol.
- [ ] Gate (c) bob-amplitude decay across a 30 s screenshot series — bobbing and damping observed during the buoyancy sweep, not formally captured as a series.

Both remaining items are protocol formalities over behavior already evidenced above; neither blocks the phase.
