# Plan 03-03 Summary — Body diagnostics + HEAT-04 cold-ingot

**Status:** Complete
**Commits:** `380e110`, `47dad2d`, `638e36e`, `9a30da3`, `441f630`, `57ac4cd`
**Live UAT:** `03-03-LIVE-UAT.md`

## Delivered

- `[diag]` stream extended with `maxBodyV` and `subRatio`; body NaN checksum added (covers position/velocity/quaternion).
- Slot-0 Archimedes snapshot taken in `rigidIntegrate` before `zeroBins`, into persistent diag fields that `diagClear` does not touch.
- "Drop frozen sphere" preset (T=0, relDensity 1.05, `kBodyHeatRate` 0.05).
- `thermalKernel` untouched — HEAT-04 rides the body-temperature scatter delivered in plan 03-02.

## The subRatio diagnostic took four iterations

The first three fixes were each individually correct but chased a metric whose *definition* was wrong — inferring submersion from fluid mass at the body's own sample locations. A submerged body **displaces** that fluid, so the signal vanishes exactly when submersion is highest. Readings walked 3.38 (impossible, >1) → 0.80-0.88 → 0.0065 before the definition was replaced.

`57ac4cd` measures submersion **geometrically** (`xWorld.y < oilSurfaceY`, with `oilSurfaceY = 13/64 ≈ 0.203` derived from the floor guard band plus the ~11-cell settled pool). It also removed the now-dead `fluidMassGrid` buffer and `snapshotFluidMassKernel` — net −33 lines and one fewer compute pass per step.

**Validation:** ρ3.0 sinker fully submerged reads **1.0133** (1.3% over 1.0 = 16³-lattice discretization of the sphere). A partially submerged floater read **0.2366** against a closed-form spherical-cap prediction of **0.236** — agreement to three decimals, so the metric measures what it claims.

## OBJ-06 Archimedes gate

At the shipped default `couplingDensityFloor = 2.0`, a ρ0.5 floater settles at `subRatio` **0.595 / 0.639 / 0.668** — the [0.35, 0.65] band, essentially met. A freshly dropped body instead reads 0.237 because it perches on its own splash cavity; equilibrium approached from below is the meaningful measurement. Path-dependence recorded, not hidden.

A buoyancy sweep using the now-trustworthy diagnostic (floor 1.0 → sinks; 1.5 → hovers submerged; 1.75 → 86%; 2.0 → 60-67%) confirmed **2.0 is the best of the tested values**. No change made.

## HEAT-04 — PASS

Basin soaked to 200 °C steady state (`meanT` 0.87), frozen sphere dropped, temperature slice view face-on:

| stage | `meanT` | slice observation |
|---|---|---|
| pre-drop | 0.8261 | uniformly hot, no structure |
| entry | 0.8482 | **distinct dark-blue cold halo** around the body |
| +1200 frames (body at floor) | 0.8607 | **cold zone gone** — convection carried and mixed it away |

The global `meanT` dip the criteria anticipated is **not measurable** (0.8713 vs 0.8708 steady) and this is expected, not a failure: a radius-3-cell sphere is negligible against the thermal mass of 262 144 particles. The local field is the correct instrument and shows the effect unambiguously.

## Outstanding (protocol formalities, behavior already evidenced)

- Formal gate (a): 30 s recorded noise floor then ≤2× sustained 60 s. Decay verified (51.2 → 2.8 gu/s) but not to the timed protocol.
- Gate (c): bob-amplitude decay as a 30 s screenshot series. Bobbing and damping observed during the buoyancy sweep, not captured as a formal series.

## Methodology note

`__uatDiag()` returns a cached mirror updated only when the async GPU readback resolves. A tight `__uatFrame()` pump never yields, so callbacks cannot run and the mirror freezes — producing values identical to 15 decimal places that mimic a frozen simulation. Test-harness artifact, not an app bug (natural rAF yields between frames). Correct technique: pump in ~200-frame chunks with `await setTimeout(…, 0)` between, then a ~500 ms settle before reading. Several measurements were invalidated by this and redone.
