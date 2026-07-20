# Known Physics Deviations

Deliberate or accepted departures from ideal physics, with mechanism and rationale. PROJECT.md ranks physical fidelity first, so anything here is a place that ranking was traded — recorded so it is visible rather than discovered later.

---

## D-1 — Light bodies float higher than ideal Archimedes (`couplingDensityFloor`)

**Status:** accepted for v1, mechanism understood, cost measured
**Discovered:** plan 03-02 (buoyancy under-delivery), quantified in 03-03 live UAT, mechanism refined by the Phase 3 verifier
**Affects:** OBJ-06 (float/sink by density)

### What happens

A ρ0.5 floater settles at **~0.60–0.67 submerged** where ideal Archimedes predicts **0.50**. Sinkers and neutral bodies are unaffected in any visible way.

### Why the floor exists

Pure mass-share momentum exchange delivers only ~25% of the buoyant force a light body needs, so a ρ0.5 sphere **sank to the floor** — qualitatively wrong. `couplingDensityFloorUniform` (default **2.0**) raises the density used for the *exchange* sample mass `mS`, restoring enough momentum delivery for light bodies to float at all.

Measured sweep (using the geometric Archimedes diagnostic, validated to 3 decimals against closed-form spherical-cap geometry):

| floor | ρ0.5 body outcome |
|---|---|
| 1.0 | **sinks to the floor** — qualitatively wrong |
| 1.5 | hovers fully submerged below the surface |
| 1.75 | floats, ~86% submerged |
| **2.0 (shipped)** | floats, ~60–67% submerged — closest to Archimedes of the tested values |

### The mechanism (verifier's refinement — the code comment understates this)

The comment at `mlsMpmSimulator.ts:322` describes the floor as affecting only the exchange weight. It does more than that: the inflated `mS` is also deposited into the **grid mass channel that p2g2's EOS reads**, so the fluid around a ρ0.5 body responds to roughly **4× fictitious mass**. That extra displaced-mass pressure is precisely why the body rides high.

Momentum conservation is *not* broken — `solidScatter` and `solidGather` share one `solidSample()` emitter, so the gather references exactly the `vSample` the scatter deposited, equal-and-opposite by construction. And true `invMass` is kept separate for gravity and inertia. The "no hand-coded forces / emergent buoyancy" claim survives: there is no buoyancy term anywhere in `rigidIntegrate` (verified by full read). What is distorted is the *local fluid density* a light body presents to the EOS.

### Why accepted for v1

- The stated requirement (OBJ-06: "objects float or sink according to density") **is met** — float/sink is correctly differentiated and the deviation is in equilibrium depth, not behavior class.
- Every alternative tested makes physics **worse**, not better: lowering the floor makes light bodies sink outright.
- A surgical fix — scatter *true* mass into the EOS channel while exchanging *floored* mass — would break the shared-emitter equality that guarantees momentum conservation. Not a change to make casually late in a milestone.

### If revisited

The promising direction is decoupling the two roles the floor currently plays: keep true mass in the grid density channel (so the EOS sees real displacement) and apply the floor only to the impulse weight, then re-derive an equal-and-opposite gather against the modified scatter. That is a coupling-core redesign and wants its own phase with the settle/Archimedes gates as its acceptance criteria — the geometric diagnostic built in 03-03 is exactly the instrument for it.

---

## D-2 — Splash speed saturates; splash *mass* is the scaling signal

**Status:** inherent to the solver, documented, not a defect
**Affects:** OBJ-05 (splash scales with entry velocity/angle/mass)

Fluid `maxV` saturates at the CFL cap (24 gu/s) for any realistic entry, so it cannot be used to measure splash magnitude — this was anticipated as research Pitfall 4. Displaced fluid mass (peak `comHeight` rise) is the correct proxy and does scale: 10× entry velocity → 6.5× displaced mass, with the required non-inversion property holding (a hard entry never splashes smaller than a gentle one).

Sub-linear scaling is physical rather than a limitation: with fluid velocity clamped, additional entry momentum necessarily goes into displaced mass instead of raw speed.
