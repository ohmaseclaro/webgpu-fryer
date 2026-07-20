import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  Loop as _Loop,
  Return,
  array as _array,
  atomicAdd,
  atomicLoad,
  atomicMax,
  atomicStore,
  clamp,
  cross,
  float,
  hash,
  instanceIndex,
  instancedArray as _instancedArray,
  int,
  ivec3,
  mat3 as _mat3,
  max,
  min,
  mix,
  normalize,
  pow,
  select,
  step,
  struct,
  uint,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { qMul, quatConjugate, rotateByQuat, sdfGradLocal, sdfLocal } from './sdf';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

// @types/three@0.185.1 TSL typings lag the r185 runtime API (struct-typed
// instancedArray, mat3(0)/mat3(9 scalars), object-form Loop, array().element()).
// All four forms are used verbatim by the official webgpu_compute_particles_fluid
// example, so loosen the types at this boundary only.
const instancedArray = _instancedArray as unknown as (...args: unknown[]) => TslNode;
const mat3 = _mat3 as unknown as (...args: unknown[]) => TslNode;
const Loop = _Loop as unknown as (...args: unknown[]) => void;
const array = _array as unknown as (...args: unknown[]) => TslNode;

// MLS-MPM simulator ported from the official three.js r185 example
// `webgpu_compute_particles_fluid` (which follows matsuoka-601/WebGPU-Ocean),
// with runtime-count guards from holtsetio/flow.
//
// Unit system (official example, adopted wholesale — do NOT mix with flow's
// grid-unit constants): positions normalized [0,1]^3, gridPos = position *
// GRID_SIZE, dt in seconds, particle velocities stored in grid units/second.

export const GRID_SIZE = 64;
export const MAX_PARTICLES = 262144; // 8192 * 32 pre-allocated buffer capacity
export const MIN_PARTICLES = 8192; // runtime slider floor
export const NUM_PARTICLES = 32768; // restDensity reference count (official example default)
/** Measured 60fps particle budget on the target Mac (plan 01-04 sweep — see
 * BUDGET.md): every tested count up to the full pre-allocated buffer holds
 * 60fps (worst-case sim step 9.1ms p90 vs the 13.3ms 20%-headroom bound), so
 * the budget cap is MAX_PARTICLES — the allocation, not the GPU. */
export const DEFAULT_PARTICLE_COUNT = 262144;

// 1e6, not the official example's 1e7: at 262144 particles (restDensity 12,
// ~11 particles/cell) the encoded velocity-momentum sums exceed i32 range
// during the energetic spawn collapse (|v| -> CFL cap 24; 24e7 x ~10
// contributions > 2.1e9), leaving a permanently CFL-pinned jittering rest
// state (research Pitfall 4). Measured in plan 01-04: at 1e7 rest maxV pins
// at 23-24 and the oil level drops (comHeight 0.032 vs the 0.042 trend);
// halving contributions (cflFactor 0.2) restores both, confirming overflow.
// 1e6 gives 10x headroom (+/-2147 decoded); quantization (1e-6) stays orders
// of magnitude below the ~8.5 grid-units/s rest noise floor.
const FIXED_POINT_MULTIPLIER = 1e6;
const STIFFNESS = 50;
// Recalibrated in plan 03-02 (coordinator-approved reopening of the Phase 1
// invariant): restDensity at the 262144 default is now ≈ the spawn-lattice
// density (262144 / ~90.8k spawn cells ≈ 2.89, rounded to 3.0 so the spawn
// sits a hair BELOW rest and settles gently). The old value (12 at 262k,
// scaled from the official example's 1.5@32768) never matched any physical
// state: the spawn was at ρ/ρ0 ≈ 0.24 → zero EOS pressure → free-fall
// collapse into a ~2.5-cell puddle at 2.6× compression — too shallow to
// submerge any coupling test body (measured via grid mass columns in 03-02).
// At 3.0 the same 262144 particles settle into an ~11-cell pool (surface
// ≈ y=13 cells), deep enough for r=3-cell bodies to float/sink visibly.
// Depths beyond ~14 cells (restDensity ≤ 2.4) were measured UNSTABLE at
// the fixed particle budget: per-particle EOS impulses scale with
// column-weight/ρ, and the rest state rides the CFL cap (maxV pinned
// 22-24, persistent sloshing) — 11 cells is the deepest calm point.
const REST_DENSITY = 3.0; // at DEFAULT_PARTICLE_COUNT — see setParticleCount
/** Gravity in grid-units/s² — shared by particles, rigidIntegrate, AND the
 * aim preview arc (plan 03-05 / research Pitfall 2). Export so the CPU
 * parabola divides the SAME constant the integrator uses. */
export const GRAVITY = -96;
const WORKGROUP_SIZE = 64;
// CFL clamp factor (research Pattern 3 + Pitfall 4): bounds particle speed to
// CFL_FACTOR * cellSize / dt. Hitch / fixed-point-overflow insurance neither
// reference implementation has. Debug-tunable via the plan 01-02 GUI panel.
const CFL_FACTOR = 0.4;

// Basin geometry in grid cells: fluid occupies cells [2, 62]; the guard band
// (<2 and >=62 per axis) is the wall/floor. The basin mesh inner faces sit on
// the same 2/64 and 62/64 planes. Keep band + clamp + wall force consistent
// (research Pitfall 7 — never change one of them independently).
const WALL_CELLS = 2;
const CORNER_RADIUS_CELLS = 3; // rounded interior corners of the fryer tub

const CELL_COUNT = GRID_SIZE * GRID_SIZE * GRID_SIZE;

/** Hard cap on rigid bodies (threat T-03-01: pre-allocated buffers, slot
 * recycling — spawn is O(1), throw spam can never allocate). */
export const MAX_BODIES = 8;

/** Bubble secondary-particle pool (plan 04-01 / research Pattern 1). Cap is a
 * compile-time constant — never a GUI knob (threat T-04-01). Split into a
 * micro region [0, MICRO_POOL) and an object region [MICRO_POOL, MAX): clean
 * oil can never boil no matter how the rate knob is set; eruption can never
 * be starved by shimmer. Object emission writes [MICRO_POOL, MAX); the
 * micro seeder (04-02) writes only [0, MICRO_POOL). */
export const MAX_BUBBLES = 4096;
const MICRO_POOL = 256;
const OBJECT_POOL = MAX_BUBBLES - MICRO_POOL;
/** Micro-bubble seeder thread count (plan 04-02 / Pattern 4). Far cheaper
 * than a branch in the 262144-cell thermalKernel, and CPU-skippable at rate 0. */
const MICRO_SEED_THREADS = 1024;
/** Micro-bubble radius, normalized (~0.3 cell) — sparkle, not boil. */
const MICRO_RADIUS = 0.3 / GRID_SIZE;
/** Micro-bubble lifetime, seconds — short so shimmer does not accumulate. */
const MICRO_LIFE = 1.5;

/** Solid-sample lattice per body (research Pattern 3): a fixed 16³ lattice
 * over the body's local AABB. 8 bodies × 4096 = 32768 threads per coupling
 * pass — smaller than any p2g pass (threat T-03-04: bounded dispatch). */
const BODY_LATTICE = 16;
const SAMPLES_PER_BODY = BODY_LATTICE * BODY_LATTICE * BODY_LATTICE; // 4096

// Body-bin fixed-point scales (research Pitfall 3 — Phase 1's overflow bug,
// coupling edition; the arithmetic is documented, not vibes):
// - impulse: worst per-sample |m_s·Δv| ≈ 1.9 · 48 ≈ 91 (m_s ≤ ~1.9 for the
//   ρ3 sinker at 262k particles; |ṽ − v_s| ≤ 2·cflMax = 48 since BOTH the
//   scattered v_s and the mixed grid velocity live under the CFL cap 24).
//   Σ over ~2100 live samples ≈ 1.9e5; ×1e3 = 1.9e8 → ~11× i32 headroom.
// - torque: lever arms ≤ ~8 grid units → per-sample ≤ 91·8 ≈ 730,
//   Σ ≈ 1.5e6; ×1e2 = 1.5e8 → similar headroom.
// - heat: |ΔT| ≤ 1.05 → Σ ≈ 2100·1.9·1.05 ≈ 4.2e3; ×1e3 = 4.2e6 → huge.
// - submergedMass: Σ m_s = body mass ≤ ~4.1e3; ×1e3 = 4.1e6 → huge.
// Verified by the determinism spot-check (integer atomics keep identical
// runs bit-identical; run-to-run divergence = overflow).
const BODY_IMPULSE_SCALE = 1e3;
const BODY_TORQUE_SCALE = 1e2;
const BODY_HEAT_SCALE = 1e3;
const BODY_MASS_SCALE = 1e3;

/** CPU-side spawn parameters (research Pattern 2). Mass/inertia are computed
 * HERE analytically and cross to the GPU as uniforms — never a buffer upload. */
export interface BodySpawnOptions {
  /** Center of mass, normalized [0,1] world. */
  position: THREE.Vector3;
  /** Initial velocity, GRID-UNITS/s (same convention as particles). */
  velocity?: THREE.Vector3;
  /** Angular velocity, rad/s, world frame. */
  omega?: THREE.Vector3;
  /** 0 = sphere, 1 = box. */
  shapeType?: 0 | 1;
  /** Normalized units: sphere radius in .x; box half-extents in .xyz. */
  shapeParams?: THREE.Vector4;
  /** ρ_body / ρ_oil — the float/sink dial. */
  relDensity?: number;
  /** Normalized [0,1], same scale as fluid T. */
  temperature?: number;
  /** Water reserve [0,1] — drives vapor emission (BUBL-02/03). Default 0. */
  moisture?: number;
}

// Diagnostics fixed-point scales (research Pattern 7). Speeds are CFL-bounded
// to ~cflFactor/dt ≈ 24 grid units/s, so ×1e4 stays far under i32 range.
// Heights are in [0,1]; ×4096 keeps the MAX_PARTICLES sum (262144 × 4096 ≈
// 1.07e9) under the i32 max of ~2.15e9.
const DIAG_SPEED_SCALE = 1e4;
const DIAG_HEIGHT_SCALE = 4096;

/** Decoded diagnostics sample (SIM-03 objective stability numbers). */
export interface DiagSample {
  /** Max particle speed in grid units/s. */
  maxV: number;
  /** Particles whose position/velocity contains NaN — must be 0. Also covers
   * live-body position/velocity/quaternion (Security Domain / T-03-05). */
  nanCount: number;
  /** Center-of-mass height in normalized [0,1] units — flat trend = no drift. */
  comHeight: number;
  /** Mean particle temperature, normalized [0,1] ≡ 20–200 °C (HEAT-01 evidence). */
  meanT: number;
  /** Max live-body speed in grid units/s (03-03 settle evidence; 0 when idle). */
  maxBodyV: number;
  /** Slot-0 submergedMass / bodyMass (Archimedes check; 0 when slot 0 idle). */
  subRatio: number;
  /** Live bubbles with life > 0 (BUBL-03 evidence; appended diag index 7). */
  bubbleCount: number;
}

// Spawn region (FIXED at every particle count — research Pattern 2 / Pitfall 2):
// the basin interior's lower ~45%. Only the lattice density changes with the
// runtime count; the spawned volume never does, so restDensity ∝ count keeps
// the settled oil level identical at every budget setting.
const SPAWN_MIN = (WALL_CELLS + 1) / GRID_SIZE;
const SPAWN_WIDTH = (GRID_SIZE - 2 * (WALL_CELLS + 1)) / GRID_SIZE;
const INTERIOR_HEIGHT = (GRID_SIZE - 2 * WALL_CELLS) / GRID_SIZE;
const SPAWN_HEIGHT = 0.45 * INTERIOR_HEIGHT;

type Kernel = TslNode;

export class MlsMpmSimulator {
  readonly particleBuffer: Kernel;

  /** Decoded grid buffer (vec4: xyz = velocity, w = mass), written by
   * updateGrid each step. Consumed by the velocity debug view (REND-03). */
  readonly cellBufferFloat: Kernel;

  /** Current active particle count (CPU-known; mirror of numParticlesUniform). */
  numParticles = DEFAULT_PARTICLE_COUNT;

  readonly numParticlesUniform = uniform(DEFAULT_PARTICLE_COUNT, 'uint');
  readonly dtUniform = uniform(1 / 60);
  readonly stiffnessUniform = uniform(STIFFNESS);
  readonly restDensityUniform = uniform(REST_DENSITY);
  readonly gravityUniform = uniform(new THREE.Vector3(0, GRAVITY, 0));
  readonly cflFactorUniform = uniform(CFL_FACTOR);

  // --- Thermal uniforms (plan 02-01). Units are normalized T in [0,1] ≡
  // 20–200 °C — Celsius NEVER crosses into a kernel (research Pitfall 2: a
  // 200-scale value through the 1e6 fixed-point encode re-creates the plan
  // 01-04 i32 overflow). The °C mapping lives only at the GUI boundary.
  /** Heater target, normalized: GUI writes (°C − 20) / 180. */
  readonly heaterTempUniform = uniform(0);
  // Tuned in plan 02-02 (empirical convection pass, criteria a–f): buoyancy
  // 40 + strong symmetric BCs (kHeat 6 / kCool 6) + low diffusion (alpha 1)
  // give sustained Rayleigh–Bénard cells at dial 200 °C — meanT plateaus
  // ~0.87 (gradient maintained, not uniform-hot), plume speeds cruise 6–11
  // grid-units/s (< half the CFL cap 24). Weaker cooling or higher alpha
  // washes the cells out (bulk goes near-isothermal); buoyancy ≥ 60 with
  // weak BCs over-mixes (plan 02-02 iteration log).
  /** Boussinesq lift, grid-units/s² per unit T (research Pitfall 4: keep plumes ≤ ~12/s). */
  readonly buoyancyUniform = uniform(40);
  /** Heater-floor relaxation rate, /s. */
  readonly kHeatUniform = uniform(6);
  /** Free-surface cooling rate, /s — NOT optional: heater-only BCs asymptote
   * to a uniform-hot basin and convection dies (research Pitfall 5). */
  readonly kCoolUniform = uniform(6);
  /** Grid heat diffusion. Stability bound alpha·dt ≤ 1/6 → alpha ≤ 10 at dt = 1/60.
   * Kept low: diffusion smears the thermal boundary layers the cells feed on. */
  readonly alphaUniform = uniform(1);
  /** PIC blend for the FLIP temperature gather (research Pitfall 9). */
  readonly tempPicBlendUniform = uniform(0.05);
  /** mu(T) = min(muHot · ratio^(1−T), muMax) — the Phase-1-prepared p2g2 hook. */
  readonly muHotUniform = uniform(0.05);
  readonly viscosityColdRatioUniform = uniform(20);
  /** Cold-end stability cap on the explicit viscous stress (research Pitfall 3). */
  readonly muMaxUniform = uniform(1.0);

  // Spawn-lattice uniforms so the GPU init kernel adapts to the runtime count
  // while the spawn volume stays fixed (see SPAWN_* constants).
  private readonly latticeNxUniform = uniform(1, 'int');
  private readonly latticeNzUniform = uniform(1, 'int');
  private readonly latticeSpacingUniform = uniform(new THREE.Vector3());

  /** Post-thermal grid temperature (float per cell), written by thermalKernel
   * each step. Consumed by g2p and (later plans) the temperature slice view. */
  readonly gridTempNew: Kernel;

  // --- Rigid bodies (plan 03-01) ---------------------------------------
  /** GPU body state (struct instancedArray, MAX_BODIES slots). Consumed by
   * bodyView's positionNode (zero readback) and the rigid kernels. */
  readonly bodyBuffer: Kernel;
  /** Per-body atomic accumulation bins (8 i32 channels) — the coupling
   * reaction lands here in plan 03-02; allocated + cleared now. */
  readonly binsBuffer: Kernel;
  /** 1-thread spawn kernel — writes exactly one slot from uniforms.
   * NEVER writeBuffer/needsUpdate the body attribute from CPU (Pitfall 5:
   * the CPU array is stale the moment the GPU integrates; uploading it
   * clobbers every other body's state). */
  readonly spawnKernel: Kernel;
  /** MAX_BODIES-thread clear: active=0, invMass=0, bins zeroed. Composed
   * into the reset path by main.ts (alongside initKernel). */
  readonly clearBodiesKernel: Kernel;
  /** CPU high-water mark of occupied slots. main.ts skips ALL rigid/coupling
   * dispatches when 0 — the mandatory zero-cost idle path (Pitfall 6). */
  activeBodyCount = 0;

  private readonly rigidIntegrateKernel: Kernel;
  /** Coupling pass 1 (plan 03-02): body mass+momentum+temp → grid atomics.
   * Dispatched between p2g1 and p2g2 (CPU-skipped at activeBodyCount 0). */
  private readonly solidScatterKernel: Kernel;
  /** Coupling pass 2 (plan 03-02): mixed grid state → per-body bins.
   * Dispatched after thermalKernel, before g2p (CPU-skipped at 0). */
  private readonly solidGatherKernel: Kernel;
  /** Uniform mirror of activeBodyCount (bounds the g2p pushout loop, 03-02). */
  readonly activeBodyCountUniform = uniform(0, 'int');

  /** Body speed cap, grid-units/s (Pitfall 4 — derived from geometry, never
   * vibes): 90 gu/s = 1.5 cells/substep at dt = 1/60, so a sphere of radius
   * ≥ 2.5 cells still overlaps its previous footprint every substep — the
   * 03-02 coupling can never be outrun by a legal throw. */
  readonly throwSpeedClampUniform = uniform(90);
  /** Rigid-contact restitution (basin walls + body-body, plan 03-04). Bounce
   * belongs to rigid contacts ONLY — the fluid exchange is inelastic mixing. */
  readonly restitutionUniform = uniform(0.15);
  /** Reserve body drag, /s — DEFAULT 0: the mass-weighted mixing already IS
   * the drag. This is the PITFALLS #8-sanctioned stability reserve, only
   * turned if the 03-03 settle gates demand it. */
  readonly kBodyDragUniform = uniform(0);
  /** Body heat-uptake rate, /s (HEAT-04): T_body relaxes toward the gathered
   * fluid temperature at this rate. Modest default; tuned in 03-03 (frozen
   * presets use a LOW rate = thermal mass, so the cool halo persists). */
  readonly kBodyHeatRateUniform = uniform(0.5);
  /** Archimedes diag: flat oil-surface height in normalized [0,1] world Y.
   * A solid sample counts as submerged when xWorld.y < oilSurfaceY.
   * Default 13/64: floor guard band is WALL_CELLS=2, settled pool depth is
   * ~11 cells (REST_DENSITY 3.0 @ 262144 — see top-of-file comment), so the
   * free surface sits at cell y≈13 → 13/GRID_SIZE. comHeight≈0.098 is the
   * mass-weighted midpoint (EOS compression stacks mass lower than the
   * geometric mid), not the surface. Flat-plane approximation: ignores local
   * waves and the body's own depression — correct for the rest-pool
   * Archimedes gate; not a slosh-accurate free-surface tracker. */
  readonly oilSurfaceYUniform = uniform(13 / GRID_SIZE);
  /** g2p particle-vs-body pushout stiffness, /s per unit penetration (plan
   * 03-02 Task 3): velocity correction along the SDF gradient — the exact
   * clampToRoundedBox predictive pattern, never a position teleport. The
   * correction acts through the NEXT substep's scattered momentum (g2p
   * re-gathers velocity every step), which the body's node mass dilutes —
   * measured: 20 plateaus at ~235 interior particles for a resting ρ3
   * sinker; 40 holds deep-interior at ZERO with ~30 residents in the
   * outermost 1-cell B-spline blur skin (steady, invisible). */
  readonly pushStiffnessUniform = uniform(40);
  /** Coupling-density floor (research stiffening fallback, continuous form).
   * Light bodies EXCHANGE with the grid at max(relDensity, floor)·restDensity
   * while gravity/inertia use the true mass. Pure mass-weighted mixing
   * delivers only the body's node-mass share of the fluid's pressure
   * momentum — a ρ0.5 floater receives ~25% of Archimedes and can never
   * float (measured: grounded at every calibration). Raising the exchange
   * mass moves the sampled scheme toward its hard-BC limit (the research's
   * documented fallback) WITHOUT any directional force: mixing conserves
   * momentum for ANY exchange mass, and buoyancy still arises solely from
   * the fluid's pressure field. Bodies at relDensity ≥ floor are untouched.
   * 0 = pure mass-weighted exchange (the knob's off position). */
  readonly couplingDensityFloorUniform = uniform(2.0);

  // --- Bubbles (plan 04-01) — secondary particles, one-way (D-02) --------
  /** GPU bubble pool. Consumed by bubbleView's positionNode (zero readback). */
  readonly bubbleBuffer: Kernel;
  /** Ring counters: [0]=micro region, [1]=object region. Count 2, not 1
   * (r185 1-element struct buffer is unindexable — same constraint as diag). */
  readonly bubbleCounters: Kernel;
  /** Advect + free-surface pop. Object emission rides solidGather; micro
   * emission is microBubbleSeedKernel. Public so main.ts can grace-timer-
   * gate the dispatch (Pattern 6). */
  readonly bubbleAdvectKernel: Kernel;
  /** 1024-thread heater-band seeder writing only the micro pool region
   * (plan 04-02 / BUBL-01). CPU-skipped when microBubbleRateUniform === 0. */
  readonly microBubbleSeedKernel: Kernel;
  /** Zero every slot's life + both counters + frame seed. */
  readonly clearBubblesKernel: Kernel;

  /** Emission rate, bubbles/second/sample at moisture=1 and drive=1.
   * Conservative default — Debug knob goes up, never needs to come down. */
  readonly emissionRateUniform = uniform(0.5);
  /** Water boiling point in normalized T: (100−20)/180 ≈ 0.444. Driving
   * term is identically zero below this — cold-oil objects cannot bubble. */
  readonly tBoilUniform = uniform(0.444);
  /** Eruption bubble radius, normalized units (~0.5 cell). */
  readonly bubbleRadiusUniform = uniform(0.5 / GRID_SIZE);
  /** Bubble lifetime, seconds (research A3 starting point). */
  readonly bubbleLifeUniform = uniform(2.0);
  /** Buoyant rise, grid-units/s. Calibrated against measured plume speeds
   * (6–11 gu/s), NOT SI Stokes — sim gravity is ~22× weaker. Bound < ~24
   * gu/s so bubbles cannot tunnel past the free-surface pop band. */
  readonly bubbleRiseUniform = uniform(16);
  /** Moisture quantum removed per emitted bubble — BUBL-03 fade IS
   * conservation: moisture decreases by exactly emitted × this. */
  readonly moisturePerBubbleUniform = uniform(0.001);
  /** Per-step hash seed — MANDATORY: hash(instanceIndex) alone is fixed per
   * thread and would emit from the same lattice points forever. */
  readonly frameSeedUniform = uniform(0, 'int');
  /** Micro-bubble nucleation rate, bubbles/second/thread (plan 04-02).
   * Default 0.1: plan 04-04 live sweep on clean 200 °C oil found a steady-state
   * cliff — rates <=0.05 settle to bubbleCount 0 (no shimmer at all), 0.1 ->
   * ~90-110 (the user-accepted faint shimmer, well under the 256 MICRO_POOL
   * cap), 0.2 -> saturated ~255. The previous 0.02 default shipped ZERO
   * clean-oil micro-bubbles, failing BUBL-01; 0.1 reproduces the accepted look.
   * Set to 0 for a genuine zero-cost CPU skip (Pitfall 7). Debug only. */
  readonly microBubbleRateUniform = uniform(0.1);
  /** Micro nucleation temperature gate, normalized T. Default = tBoil
   * (0.444 ≡ 100 °C) so cold oil produces no shimmer. Debug only. */
  readonly microTempThresholdUniform = uniform(0.444);

  private readonly spawnSlotUniform = uniform(0, 'int');
  private readonly spawnPosUniform = uniform(new THREE.Vector3());
  private readonly spawnVelUniform = uniform(new THREE.Vector3());
  private readonly spawnOmegaUniform = uniform(new THREE.Vector3());
  private readonly spawnInvMassUniform = uniform(0);
  private readonly spawnInvInertiaUniform = uniform(new THREE.Vector3());
  private readonly spawnShapeTypeUniform = uniform(0, 'int');
  private readonly spawnShapeParamsUniform = uniform(new THREE.Vector4());
  private readonly spawnRelDensityUniform = uniform(1);
  private readonly spawnTemperatureUniform = uniform(0);
  private readonly spawnMoistureUniform = uniform(0);

  /** CPU mirror of slot occupancy — spawn bookkeeping only (slots never
   * deactivate on the GPU this phase; reset clears both sides). */
  private readonly slotActive: boolean[] = new Array<boolean>(MAX_BODIES).fill(false);
  /** Monotonic spawn counter: when all slots are live, recycle the oldest. */
  private spawnRing = 0;

  readonly initKernel: Kernel;
  /** Tiny clear pass for the diagnostics stats buffer (run before diagReduce). */
  readonly diagClearKernel: Kernel;
  /** Reduction over active particles into the ~16-byte stats buffer. */
  readonly diagReduceKernel: Kernel;
  /** Storage attribute of the stats buffer — the ONLY buffer that ever
   * crosses to the CPU (via renderer.getArrayBufferAsync, throttled). */
  readonly diagAttribute: THREE.StorageBufferAttribute;
  private readonly clearGridKernel: Kernel;
  private readonly p2g1Kernel: Kernel;
  private readonly p2g2Kernel: Kernel;
  private readonly updateGridKernel: Kernel;
  private readonly thermalKernel: Kernel;
  private readonly g2pKernel: Kernel;

  constructor() {
    // --- Buffers (official example, exact) -------------------------------
    const particleStruct = struct({
      position: { type: 'vec3' },
      velocity: { type: 'vec3' },
      C: { type: 'mat3' },
      // Normalized T in [0,1] ≡ 20–200 °C, carried on particles (Lagrangian
      // advection is free and diffusion-free — Stomakhin 2014 / research Pattern 3).
      temperature: { type: 'float' },
    });
    this.particleBuffer = instancedArray(MAX_PARTICLES, particleStruct);

    const cellStruct = struct({
      x: { type: 'int', atomic: true },
      y: { type: 'int', atomic: true },
      z: { type: 'int', atomic: true },
      mass: { type: 'int', atomic: true },
      temp: { type: 'int', atomic: true }, // mass-weighted T scatter (5th channel)
    });
    const cellBuffer = instancedArray(CELL_COUNT, cellStruct);
    const cellBufferFloat = instancedArray(CELL_COUNT, 'vec4'); // decoded velocity + mass
    this.cellBufferFloat = cellBufferFloat;
    // Grid temperature, two stages: P2G-decoded (pre heat step) and
    // post-thermal (diffusion + BCs). g2p gathers BOTH for the FLIP delta.
    const gridTempP2G = instancedArray(CELL_COUNT, 'float');
    const gridTempNew = instancedArray(CELL_COUNT, 'float');
    this.gridTempNew = gridTempNew;

    // --- Rigid-body state + bins buffers (plan 03-01) ---------------------
    //
    // UNIT CONVENTION (research Pitfall 2 — stated here, at the interface,
    // and binding on every body/coupling kernel):
    //   - positions normalized [0,1]
    //   - ALL velocities grid-units/s
    //   - lever arms grid units (r = (x − pos)·GRID_SIZE)
    //   - ω rad/s against grid-unit arms
    //   - gravity −96 grid-units/s² everywhere
    //   - divide by GRID_SIZE exactly once, at position advection.
    const bodyStruct = struct({
      position: { type: 'vec3' }, // normalized [0,1], center of mass
      quaternion: { type: 'vec4' }, // body→world rotation, xyzw
      velocity: { type: 'vec3' }, // GRID-UNITS/s — same convention as particles
      omega: { type: 'vec3' }, // rad/s, world frame
      invMass: { type: 'float' }, // 1/mass in fluid-particle-mass units; 0 while inactive
      invInertiaLocal: { type: 'vec3' }, // diagonal local-frame inverse inertia
      shapeType: { type: 'int' }, // 0 sphere, 1 box (2 capsule, 3 cylinder — Phase 4)
      shapeParams: { type: 'vec4' }, // radius / half-extents, normalized units
      relDensity: { type: 'float' }, // ρ_body/ρ_oil — the float/sink dial
      temperature: { type: 'float' }, // normalized [0,1], same scale as fluid T
      // Field named `alive`, not `active` — `active` is a RESERVED KEYWORD
      // in WGSL and fails shader-module creation (found live in 03-01 UAT).
      alive: { type: 'int' }, // 0 = free slot
      // LAST field — lands at @108 inside existing 112 B padding so every
      // prior offset (incl. alive@104 / __uatBodyState base+26) is unchanged.
      moisture: { type: 'float' }, // water reserve [0,1]; BUBL-02/03
    });
    this.bodyBuffer = instancedArray(MAX_BODIES, bodyStruct);

    // Per-body coupling bins: 8 atomic i32 channels (fixed-point encoded
    // with their own scales — see BODY_*_SCALE arithmetic above) + one
    // raw count channel for vapor emission (plan 04-01, not fixed-point).
    const binsStruct = struct({
      impulseX: { type: 'int', atomic: true },
      impulseY: { type: 'int', atomic: true },
      impulseZ: { type: 'int', atomic: true },
      angImpX: { type: 'int', atomic: true },
      angImpY: { type: 'int', atomic: true },
      angImpZ: { type: 'int', atomic: true },
      heat: { type: 'int', atomic: true },
      submergedMass: { type: 'int', atomic: true },
      bubblesEmitted: { type: 'int', atomic: true },
    });
    this.binsBuffer = instancedArray(MAX_BODIES, binsStruct);

    const zeroBins = (slot: Kernel): void => {
      const bin = this.binsBuffer.element(slot);
      atomicStore(bin.get('impulseX'), 0);
      atomicStore(bin.get('impulseY'), 0);
      atomicStore(bin.get('impulseZ'), 0);
      atomicStore(bin.get('angImpX'), 0);
      atomicStore(bin.get('angImpY'), 0);
      atomicStore(bin.get('angImpZ'), 0);
      atomicStore(bin.get('heat'), 0);
      atomicStore(bin.get('submergedMass'), 0);
      atomicStore(bin.get('bubblesEmitted'), 0);
    };

    // Bubble pool (plan 04-01 / research Pattern 1): 32 B/slot, life<=0 = free.
    // No stored velocity — terminal rise is instantaneous at this scale.
    const bubbleStruct = struct({
      position: { type: 'vec3' }, // normalized [0,1] — project-wide convention
      radius: { type: 'float' }, // normalized units; 1 cell = 1/GRID_SIZE
      life: { type: 'float' }, // seconds remaining; <= 0 == free slot
    });
    this.bubbleBuffer = instancedArray(MAX_BUBBLES, bubbleStruct);
    this.bubbleCounters = instancedArray(
      2,
      struct({ next: { type: 'int', atomic: true } }),
    );

    /** Ring allocation: never fails; saturating overwrite is the documented cap. */
    const allocBubble = (counterIdx: number, base: number, size: number): TslNode => {
      // atomicAdd returns AtomicFunctionNode; cast through Kernel like decodeFixedPoint.
      const ticket = atomicAdd(
        this.bubbleCounters.element(counterIdx).get('next'),
        int(1),
      ) as Kernel;
      return int(ticket).mod(int(size)).add(int(base));
    };

    // WebGPU only has int atomics: encode floats as fixed-point i32.
    const encodeFixedPoint = (f32: Kernel) => int(f32.mul(FIXED_POINT_MULTIPLIER));
    const decodeFixedPoint = (i32: Kernel) => float(i32).div(FIXED_POINT_MULTIPLIER);
    // Body-bin decode at the channel's own scale (see BODY_*_SCALE).
    const decodeBin = (i32: Kernel, scale: number): Kernel => float(i32).div(scale);

    const cellPtrOf = (cellX: Kernel) =>
      cellX.x
        .mul(int(GRID_SIZE * GRID_SIZE))
        .add(cellX.y.mul(int(GRID_SIZE)))
        .add(cellX.z);

    const particleGuard = () => {
      If(instanceIndex.greaterThanEqual(uint(this.numParticlesUniform)), () => {
        Return();
      });
    };

    // Quadratic B-spline weights shared by p2g1/p2g2/g2p.
    const bsplineWeights = (cellDiff: Kernel) => {
      const w0 = float(0.5).mul(float(0.5).sub(cellDiff)).mul(float(0.5).sub(cellDiff));
      const w1 = float(0.75).sub(cellDiff.mul(cellDiff));
      const w2 = float(0.5).mul(float(0.5).add(cellDiff)).mul(float(0.5).add(cellDiff));
      return array([w0, w1, w2]).toConst('weights');
    };

    // --- initKernel: deterministic jittered lattice (research Pattern 4) --
    // Fills the basin interior's lower ~45% (x/z inside the wall band, y from
    // the floor up). Doubles as the Reset path (plan 01-02) and respawns at
    // any runtime count via the lattice uniforms (plan 01-03).
    const posMin = WALL_CELLS / GRID_SIZE;
    const posMax = (GRID_SIZE - WALL_CELLS) / GRID_SIZE;

    this.initKernel = Fn(() => {
      particleGuard();

      const nx = this.latticeNxUniform;
      const nz = this.latticeNzUniform;
      const i = int(instanceIndex).mod(nx);
      const k = int(instanceIndex).div(nx).mod(nz);
      const j = int(instanceIndex).div(nx.mul(nz));
      const jitter = vec3(
        hash(instanceIndex),
        hash(instanceIndex.add(uint(1301))),
        hash(instanceIndex.add(uint(2707))),
      )
        .sub(0.5)
        .mul(0.8);
      const latticePos = vec3(float(i), float(j), float(k)).add(0.5).add(jitter);
      const position = vec3(SPAWN_MIN).add(latticePos.mul(this.latticeSpacingUniform)).toVar();

      const particle = this.particleBuffer.element(instanceIndex);
      particle.get('position').assign(clamp(position, vec3(posMin), vec3(posMax)));
      particle.get('velocity').assign(vec3(0));
      particle.get('C').assign(mat3(0));
      particle.get('temperature').assign(0); // ambient — reset = cold oil
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('initKernel');

    // --- 1. clearGrid ----------------------------------------------------
    this.clearGridKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(CELL_COUNT)), () => {
        Return();
      });
      atomicStore(cellBuffer.element(instanceIndex).get('x'), 0);
      atomicStore(cellBuffer.element(instanceIndex).get('y'), 0);
      atomicStore(cellBuffer.element(instanceIndex).get('z'), 0);
      atomicStore(cellBuffer.element(instanceIndex).get('mass'), 0);
      atomicStore(cellBuffer.element(instanceIndex).get('temp'), 0);
    })()
      .compute(CELL_COUNT, [WORKGROUP_SIZE, 1, 1])
      .setName('clearGridKernel');

    // --- 2. p2g1: scatter mass + APIC momentum (fixed-point atomicAdd) ----
    this.p2g1Kernel = Fn(() => {
      particleGuard();

      const particlePosition = this.particleBuffer
        .element(instanceIndex)
        .get('position')
        .toConst('particlePosition');
      const particleVelocity = this.particleBuffer
        .element(instanceIndex)
        .get('velocity')
        .toConst('particleVelocity');
      const C = this.particleBuffer.element(instanceIndex).get('C').toConst('C');
      const particleTemp = this.particleBuffer
        .element(instanceIndex)
        .get('temperature')
        .toConst('particleTemp');

      const gridPosition = particlePosition.mul(GRID_SIZE).toVar();
      const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
      const cellDiff = gridPosition.fract().sub(0.5).toConst('cellDiff');
      const weights = bsplineWeights(cellDiff);

      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const cellDist = vec3(cellX).add(0.5).sub(gridPosition).toConst('cellDist');
            const Q = C.mul(cellDist);

            const massContrib = weight; // particle mass = 1.0
            const velContrib = massContrib.mul(particleVelocity.add(Q)).toConst('velContrib');
            const cell = cellBuffer.element(cellPtrOf(cellX));

            atomicAdd(cell.get('x'), encodeFixedPoint(velContrib.x));
            atomicAdd(cell.get('y'), encodeFixedPoint(velContrib.y));
            atomicAdd(cell.get('z'), encodeFixedPoint(velContrib.z));
            atomicAdd(cell.get('mass'), encodeFixedPoint(massContrib));
            // T scatter: weight·T ≤ 1 per contribution — same magnitude as
            // mass, inside Phase 1's measured 10× fixed-point headroom.
            atomicAdd(cell.get('temp'), encodeFixedPoint(weight.mul(particleTemp)));
          });
        });
      });
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('p2g1Kernel');

    // --- 3. p2g2: density -> EOS pressure + viscous stress scatter --------
    this.p2g2Kernel = Fn(() => {
      particleGuard();

      const particlePosition = this.particleBuffer
        .element(instanceIndex)
        .get('position')
        .toConst('particlePosition');
      const gridPosition = particlePosition.mul(GRID_SIZE).toVar();

      const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
      const cellDiff = gridPosition.fract().sub(0.5).toConst('cellDiff');
      const weights = bsplineWeights(cellDiff);

      const density = float(0).toVar('density');
      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const cell = cellBuffer.element(cellPtrOf(cellX));
            const mass = decodeFixedPoint(atomicLoad(cell.get('mass')));
            density.addAssign(mass.mul(weight));
          });
        });
      });

      const volume = float(1).div(density);
      // EOS: max(0, (rho/rho0)^5 - 1) * stiffness — the max() prevents
      // negative-pressure clumping.
      const pressure = max(
        0.0,
        pow(density.div(this.restDensityUniform), 5.0).sub(1).mul(this.stiffnessUniform),
      ).toConst('pressure');
      const stress = mat3(
        pressure.negate(),
        0,
        0,
        0,
        pressure.negate(),
        0,
        0,
        0,
        pressure.negate(),
      ).toVar('stress');
      const dudv = this.particleBuffer.element(instanceIndex).get('C').toConst('C');

      // Viscosity(T) — the Phase-1-prepared hook (HEAT-03): exponential
      // interpolation from muHot·ratio at T=0 to muHot at T=1, capped at
      // muMax (cold-end explicit-stress stability, research Pitfall 3).
      const particleTemp = this.particleBuffer
        .element(instanceIndex)
        .get('temperature')
        .toConst('particleTemp');
      const mu = min(
        this.muHotUniform.mul(pow(this.viscosityColdRatioUniform, float(1).sub(particleTemp))),
        this.muMaxUniform,
      ).toConst('mu');
      const strain = dudv.add(dudv.transpose());
      stress.addAssign(strain.mul(mu));
      const eq16Term0 = volume.mul(-4).mul(stress).mul(this.dtUniform);

      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const cellDist = vec3(cellX).add(0.5).sub(gridPosition).toConst('cellDist');
            const momentum = eq16Term0.mul(weight).mul(cellDist).toConst('momentum');

            const cell = cellBuffer.element(cellPtrOf(cellX));
            atomicAdd(cell.get('x'), encodeFixedPoint(momentum.x));
            atomicAdd(cell.get('y'), encodeFixedPoint(momentum.y));
            atomicAdd(cell.get('z'), encodeFixedPoint(momentum.z));
          });
        });
      });
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('p2g2Kernel');

    // --- 4. updateGrid: decode atomics, normalize, free-slip wall BCs -----
    this.updateGridKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(CELL_COUNT)), () => {
        Return();
      });

      const cell = cellBuffer.element(instanceIndex);
      const mass = decodeFixedPoint(atomicLoad(cell.get('mass'))).toConst();
      If(mass.lessThanEqual(0), () => {
        // Zero the decoded buffer for empty cells — without this, cells the
        // fluid has ever visited keep stale velocity/mass and the velocity
        // debug view (REND-03) shows phantom arrows. The sim itself never
        // gathers from empty cells (their neighborhoods always have mass).
        cellBufferFloat.element(instanceIndex).assign(vec4(0));
        gridTempP2G.element(instanceIndex).assign(0); // stale-cell hygiene
        Return();
      });

      const vx = decodeFixedPoint(atomicLoad(cell.get('x'))).div(mass).toVar();
      const vy = decodeFixedPoint(atomicLoad(cell.get('y'))).div(mass).toVar();
      const vz = decodeFixedPoint(atomicLoad(cell.get('z'))).div(mass).toVar();

      // Decode mass-weighted T; Boussinesq buoyancy on vy BEFORE the store
      // (T_ref = ambient = 0 — the uniform-T lift component is absorbed by
      // the EOS pressure at equilibrium).
      const tCell = decodeFixedPoint(atomicLoad(cell.get('temp'))).div(mass).toConst('tCell');
      vy.addAssign(this.buoyancyUniform.mul(tCell).mul(this.dtUniform));
      gridTempP2G.element(instanceIndex).assign(tCell);

      const x = int(instanceIndex).div(int(GRID_SIZE * GRID_SIZE));
      const y = int(instanceIndex).div(int(GRID_SIZE)).mod(int(GRID_SIZE));
      const z = int(instanceIndex).mod(int(GRID_SIZE));

      // Free-slip: zero the normal velocity component inside the wall guard
      // band (<WALL_CELLS / >=GRID_SIZE-WALL_CELLS per axis).
      If(
        x.lessThan(int(WALL_CELLS)).or(x.greaterThan(int(GRID_SIZE - WALL_CELLS - 1))),
        () => {
          vx.assign(0);
        },
      );
      If(
        y.lessThan(int(WALL_CELLS)).or(y.greaterThan(int(GRID_SIZE - WALL_CELLS - 1))),
        () => {
          vy.assign(0);
        },
      );
      If(
        z.lessThan(int(WALL_CELLS)).or(z.greaterThan(int(GRID_SIZE - WALL_CELLS - 1))),
        () => {
          vz.assign(0);
        },
      );

      cellBufferFloat.element(instanceIndex).assign(vec4(vx, vy, vz, mass));
    })()
      .compute(CELL_COUNT, [WORKGROUP_SIZE, 1, 1])
      .setName('updateGridKernel');

    // --- 4b. thermalKernel: grid heat step (diffusion + heater + cooling) --
    // Runs between updateGrid and g2p. Rayleigh–Bénard needs BOTH boundary
    // conditions: hot floor AND free-surface cooling — heater-only asymptotes
    // to a uniform-hot basin, the vertical gradient vanishes, and convection
    // dies (research critical finding, Pitfall 5).
    this.thermalKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(CELL_COUNT)), () => {
        Return();
      });

      const mass = cellBufferFloat.element(instanceIndex).w;
      If(mass.lessThanEqual(0), () => {
        // Empty cells write 0 — phantom-warm ghosts otherwise (Pitfall 8b).
        gridTempNew.element(instanceIndex).assign(0);
        Return();
      });

      const idx = int(instanceIndex);
      const y = idx.div(int(GRID_SIZE)).mod(int(GRID_SIZE));

      // Explicit 6-neighbor diffusion. Fluid cells are interior (wall band
      // guarantees x/y/z in [2,61]) so ±1 offsets never index off-grid.
      // Stability: alpha·dt ≤ 1/6 (alpha GUI-bounded ≤ 10 at dt = 1/60).
      const t = gridTempP2G.element(instanceIndex).toConst('t');
      const lap = gridTempP2G
        .element(idx.add(int(GRID_SIZE * GRID_SIZE)))
        .add(gridTempP2G.element(idx.sub(int(GRID_SIZE * GRID_SIZE))))
        .add(gridTempP2G.element(idx.add(int(GRID_SIZE))))
        .add(gridTempP2G.element(idx.sub(int(GRID_SIZE))))
        .add(gridTempP2G.element(idx.add(int(1))))
        .add(gridTempP2G.element(idx.sub(int(1))))
        .sub(t.mul(6))
        .toConst('lap');
      const tNew = t.add(lap.mul(this.alphaUniform).mul(this.dtUniform)).toVar('tNew');

      // Heater floor: first fluid layer relaxes toward the dial temperature.
      If(y.equal(int(WALL_CELLS)), () => {
        tNew.addAssign(this.heaterTempUniform.sub(tNew).mul(this.kHeatUniform).mul(this.dtUniform));
      });

      // Free surface: fluid cells with an empty +y neighbor relax toward
      // ambient (0) — maintains the gradient that drives convection cells.
      const massAbove = cellBufferFloat.element(idx.add(int(GRID_SIZE))).w;
      If(massAbove.lessThanEqual(0), () => {
        tNew.addAssign(tNew.negate().mul(this.kCoolUniform).mul(this.dtUniform));
      });

      gridTempNew.element(instanceIndex).assign(clamp(tNew, 0.0, 1.05));
    })()
      .compute(CELL_COUNT, [WORKGROUP_SIZE, 1, 1])
      .setName('thermalKernel');

    // --- 5. g2p: gather, rebuild C = 4B, gravity, advect, wall handling ---
    // Rounded-box container force (official example): the fryer tub interior
    // has walls on the 2/62-cell planes with rounded corners.
    const clampToRoundedBox = (pos: Kernel, box: Kernel, radius: Kernel) => {
      const result = pos.sub(0.5).toVar();
      const pp = step(box, result.abs()).mul(result.add(box.negate().mul(result.sign())));
      const ppLen = pp.length().toVar();
      const dist = ppLen.sub(radius);
      If(dist.greaterThan(0.0), () => {
        result.subAssign(pp.normalize().mul(dist).mul(1.3));
      });
      result.addAssign(0.5);
      return result;
    };

    this.g2pKernel = Fn(() => {
      particleGuard();

      const particlePosition = this.particleBuffer
        .element(instanceIndex)
        .get('position')
        .toVar('particlePosition');
      const gridPosition = particlePosition.mul(GRID_SIZE).toVar();
      const particleVelocity = vec3(0).toVar();

      const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
      const cellDiff = gridPosition.fract().sub(0.5).toConst('cellDiff');
      const weights = bsplineWeights(cellDiff);

      const B = mat3(0).toVar('B');
      const tNew = float(0).toVar('tNew');
      const tOld = float(0).toVar('tOld');
      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const cellDist = vec3(cellX).add(0.5).sub(gridPosition).toConst('cellDist');
            const ptr = cellPtrOf(cellX).toConst('ptr');

            const weightedVelocity = cellBufferFloat
              .element(ptr)
              .xyz.mul(weight)
              .toConst('weightedVelocity');
            const term = mat3(
              weightedVelocity.mul(cellDist.x),
              weightedVelocity.mul(cellDist.y),
              weightedVelocity.mul(cellDist.z),
            );
            B.addAssign(term);
            particleVelocity.addAssign(weightedVelocity);

            // FLIP temperature gather: post-thermal AND pre-thermal sums.
            tNew.addAssign(gridTempNew.element(ptr).mul(weight));
            tOld.addAssign(gridTempP2G.element(ptr).mul(weight));
          });
        });
      });

      this.particleBuffer.element(instanceIndex).get('C').assign(B.mul(4));

      // Temperature: FLIP delta (keeps gradients convection needs) with a
      // small PIC blend to bleed off per-particle noise (research Pitfall 9).
      const particleTemp = this.particleBuffer
        .element(instanceIndex)
        .get('temperature')
        .toConst('particleTemp');
      const tFlip = particleTemp.add(tNew.sub(tOld)).toConst('tFlip');
      this.particleBuffer
        .element(instanceIndex)
        .get('temperature')
        .assign(clamp(mix(tFlip, tNew, this.tempPicBlendUniform), 0.0, 1.05));

      // gravity
      particleVelocity.addAssign(this.gravityUniform.mul(this.dtUniform));

      // scale from grid units to normalized [0,1] for advection
      particleVelocity.divAssign(vec3(GRID_SIZE));

      // advect
      particlePosition.addAssign(particleVelocity.mul(this.dtUniform));

      // clamp position so no 3x3x3 neighborhood ever indexes off-grid
      particlePosition.assign(
        clamp(
          particlePosition,
          vec3(WALL_CELLS / GRID_SIZE),
          vec3((GRID_SIZE - WALL_CELLS) / GRID_SIZE),
        ),
      );

      // Soft force keeping particles inside the rounded-corner tub interior.
      // The soft surface sits 1 cell INSIDE the hard position clamp (official
      // example keeps the same strict ordering: soft faces at 3 cells, hard
      // clamp at 1). With both at the same 2-cell planes, corner-wedged
      // particles get a persistent diagonal push the hard clamp blocks them
      // from responding to — velocities ratchet to the CFL cap at rest
      // (found via the plan 01-03 diagnostics readback: maxV pinned at 24).
      const innerBox = vec3(
        (GRID_SIZE / 2 - (WALL_CELLS + 1) - CORNER_RADIUS_CELLS) / GRID_SIZE,
      );
      const innerRadius = float(CORNER_RADIUS_CELLS / GRID_SIZE);
      const posNext = particlePosition
        .add(particleVelocity.mul(this.dtUniform).mul(2.0))
        .toConst('posNext');
      const posNextClamped = clampToRoundedBox(posNext, innerBox, innerRadius);
      particleVelocity.addAssign(posNextClamped.sub(posNext));

      // back to grid units for storage
      particleVelocity.mulAssign(vec3(GRID_SIZE));

      // Particle-vs-body pushout (plan 03-02 Task 3): the penetration guard.
      // Uniform-bounded loop — zero bodies iterates ZERO times (Pitfall 6);
      // bounding-sphere early-out rejects ~95% of particles cheaply. If the
      // PREDICTED position lands inside the body SDF, add a velocity
      // correction along the world-rotated analytic gradient — the exact
      // clampToRoundedBox predictive pattern. Velocity correction, NEVER a
      // position teleport (teleports inject energy — research PITFALLS #9).
      // Runs BEFORE the CFL clamp so pushout velocities are bounded too.
      Loop(
        { start: int(0), end: this.activeBodyCountUniform, type: 'int', name: 'bi', condition: '<' },
        ({ bi }: Kernel) => {
          const body = this.bodyBuffer.element(bi);
          If(body.get('alive').equal(int(1)), () => {
            const sp = body.get('shapeParams');
            const rBound = select(
              body.get('shapeType').equal(int(0)),
              sp.x,
              sp.xyz.length(),
            ).toConst('rBound');
            // Predicted position, normalized units (velocity is grid-units/s
            // at this point — one lookahead conversion, no stored division).
            const predicted = particlePosition
              .add(particleVelocity.mul(this.dtUniform).div(GRID_SIZE))
              .toConst('predicted');
            const toBody = predicted.sub(body.get('position')).toConst('toBody');
            If(toBody.length().lessThan(rBound.add(2 / GRID_SIZE)), () => {
              const pLocal = rotateByQuat(quatConjugate(body.get('quaternion')), toBody);
              const d = sdfLocal(body.get('shapeType'), sp, pLocal).toConst('sdfD');
              If(d.lessThan(0), () => {
                const nWorld = rotateByQuat(
                  body.get('quaternion'),
                  sdfGradLocal(body.get('shapeType'), sp, pLocal),
                );
                particleVelocity.addAssign(
                  nWorld.mul(d.negate()).mul(GRID_SIZE).mul(this.pushStiffnessUniform),
                );
              });
            });
          });
        },
      );

      // CFL clamp, applied after ALL velocity contributions (gather, gravity,
      // wall spring): |v| <= cflFactor * cellSize / dt with cellSize = 1/64 in
      // normalized units. Velocities are stored in grid units, and
      // cellSize * GRID_SIZE = 1, so the bound is simply cflFactor / dt.
      const cflMaxSpeed = float(this.cflFactorUniform).div(this.dtUniform).toConst('cflMaxSpeed');
      const speed = particleVelocity.length().toConst('speed');
      If(speed.greaterThan(cflMaxSpeed), () => {
        particleVelocity.mulAssign(cflMaxSpeed.div(speed));
      });

      this.particleBuffer.element(instanceIndex).get('position').assign(particlePosition);
      this.particleBuffer.element(instanceIndex).get('velocity').assign(particleVelocity);
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('g2pKernel');

    // --- diagnostics: reduction into a tiny atomic stats buffer -----------
    // (research Pattern 7 — makes SIM-03's soak objectively measurable.)
    const diagStruct = struct({
      maxV: { type: 'int', atomic: true },
      nanCount: { type: 'int', atomic: true },
      heightSum: { type: 'int', atomic: true },
      // T ∈ [0,1.05]: 262144 × 4096 × 1.05 ≈ 1.13e9 < i32 max (same scale
      // argument as heightSum).
      tempSum: { type: 'int', atomic: true },
      // Max live-body speed (plan 03-02, settle evidence for 03-03) — same
      // snapshot semantics as maxV: reduced in diagReduce from the body
      // buffer at sample time. Speed ≤ throwSpeedClamp 90 × 1e4 ≪ i32 max.
      maxBodyV: { type: 'int', atomic: true },
      // Slot-0 Archimedes channels (plan 03-03): written by rigidIntegrate
      // BEFORE bins are zeroed, and deliberately NOT cleared by diagClear —
      // sampleDiagnostics clears then reduces, so these must survive clear
      // and carry the last-substep snapshot into the readback. Both at
      // BODY_MASS_SCALE so CPU subRatio = submergedMass / bodyMass.
      submergedMass: { type: 'int', atomic: true },
      bodyMass: { type: 'int', atomic: true },
      // Appended at index 7 — never reorder; decodeDiagnostics reads fixed indices.
      bubbleCount: { type: 'int', atomic: true },
    });
    // Count 2, not 1: r185's WGSLNodeBuilder.isCustomStruct declares a
    // 1-element struct buffer as a bare (unindexable) struct — .element(0)
    // then fails WGSL compilation ("cannot index type 'StructType'"). Two
    // elements force the array<struct> declaration; only element 0 is used.
    const diagBuffer = instancedArray(2, diagStruct);
    this.diagAttribute = diagBuffer.value as THREE.StorageBufferAttribute;

    this.diagClearKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(1)), () => {
        Return();
      });
      const d = diagBuffer.element(0);
      atomicStore(d.get('maxV'), 0);
      atomicStore(d.get('nanCount'), 0);
      atomicStore(d.get('heightSum'), 0);
      atomicStore(d.get('tempSum'), 0);
      atomicStore(d.get('maxBodyV'), 0);
      atomicStore(d.get('bubbleCount'), 0);
    })()
      .compute(1, [1, 1, 1])
      .setName('diagClearKernel');

    this.diagReduceKernel = Fn(() => {
      particleGuard();

      const particle = this.particleBuffer.element(instanceIndex);
      const position = particle.get('position').toConst('position');
      const velocity = particle.get('velocity').toConst('velocity');
      const speed = velocity.length().toConst('speed');
      const d = diagBuffer.element(0);

      // max |v| via fixed-point atomicMax
      atomicMax(d.get('maxV'), int(speed.mul(DIAG_SPEED_SCALE)));

      // NaN flag: NaN != NaN. One checksum covers position + velocity.
      const checksum = position.x
        .add(position.y)
        .add(position.z)
        .add(speed)
        .toConst('checksum');
      atomicAdd(d.get('nanCount'), select(checksum.notEqual(checksum), int(1), int(0)));

      // center-of-mass height: fixed-point sum of particle heights
      atomicAdd(d.get('heightSum'), int(position.y.mul(DIAG_HEIGHT_SCALE).add(0.5)));

      // mean temperature: fixed-point sum of particle T (HEAT-01 evidence)
      atomicAdd(
        d.get('tempSum'),
        int(particle.get('temperature').mul(DIAG_HEIGHT_SCALE).add(0.5)),
      );

      // Max live-body speed + body NaN checksum: threads 0..MAX_BODIES-1
      // double as the body reduction (instantaneous snapshot, consistent
      // with maxV above). NaN covers position/velocity/quaternion — the
      // Security Domain / T-03-05 extension (plan 03-03).
      If(instanceIndex.lessThan(uint(MAX_BODIES)), () => {
        const body = this.bodyBuffer.element(instanceIndex);
        If(body.get('alive').equal(int(1)), () => {
          const bodyPos = body.get('position').toConst('bodyPos');
          const bodyVel = body.get('velocity').toConst('bodyVel');
          const bodyQ = body.get('quaternion').toConst('bodyQ');
          atomicMax(
            d.get('maxBodyV'),
            int(bodyVel.length().mul(DIAG_SPEED_SCALE)),
          );
          const bodyChecksum = bodyPos.x
            .add(bodyPos.y)
            .add(bodyPos.z)
            .add(bodyVel.x)
            .add(bodyVel.y)
            .add(bodyVel.z)
            .add(bodyQ.x)
            .add(bodyQ.y)
            .add(bodyQ.z)
            .add(bodyQ.w)
            .toConst('bodyChecksum');
          atomicAdd(
            d.get('nanCount'),
            select(bodyChecksum.notEqual(bodyChecksum), int(1), int(0)),
          );
        });
      });

      // Live bubble count (plan 04-01 / Pattern 9): threads 0..MAX_BUBBLES-1
      // piggyback on the particle reduction (NUM_PARTICLES ≫ MAX_BUBBLES).
      If(instanceIndex.lessThan(uint(MAX_BUBBLES)), () => {
        const bubLife = this.bubbleBuffer.element(instanceIndex).get('life');
        atomicAdd(d.get('bubbleCount'), select(bubLife.greaterThan(0), int(1), int(0)));
      });
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('diagReduceKernel');

    // --- Rigid bodies: spawn/clear kernels (plan 03-01) -------------------
    // (Buffers are created near the top of the constructor — the diag
    // reduction, g2p pushout, and coupling kernels all read them.)

    // Spawn: 1 thread reads the spawn uniforms and writes EXACTLY that slot
    // (+ zeroes its bins). GPU-resident state discipline — the initKernel
    // pattern applied to bodies.
    this.spawnKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(1)), () => {
        Return();
      });
      const b = this.bodyBuffer.element(this.spawnSlotUniform);
      b.get('position').assign(this.spawnPosUniform);
      b.get('quaternion').assign(vec4(0, 0, 0, 1)); // identity, unit — NaN guard base
      b.get('velocity').assign(this.spawnVelUniform);
      b.get('omega').assign(this.spawnOmegaUniform);
      b.get('invMass').assign(this.spawnInvMassUniform);
      b.get('invInertiaLocal').assign(this.spawnInvInertiaUniform);
      b.get('shapeType').assign(this.spawnShapeTypeUniform);
      b.get('shapeParams').assign(this.spawnShapeParamsUniform);
      b.get('relDensity').assign(this.spawnRelDensityUniform);
      b.get('temperature').assign(this.spawnTemperatureUniform);
      b.get('alive').assign(int(1));
      b.get('moisture').assign(this.spawnMoistureUniform);
      zeroBins(this.spawnSlotUniform);
    })()
      .compute(1, [1, 1, 1])
      .setName('spawnKernel');

    // Clear: every slot inactive + bins zeroed. main.ts composes this into
    // the reset path around TimeControl.reset (both call sites).
    this.clearBodiesKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(MAX_BODIES)), () => {
        Return();
      });
      const b = this.bodyBuffer.element(instanceIndex);
      b.get('alive').assign(int(0));
      b.get('invMass').assign(0); // 0 while inactive (struct contract)
      b.get('moisture').assign(0);
      zeroBins(instanceIndex);
      // Slot-0: clear the persistent Archimedes snap (rigidIntegrate is
      // skipped at activeBodyCount 0, so it can't do this itself).
      If(instanceIndex.equal(uint(0)), () => {
        const d = diagBuffer.element(0);
        atomicStore(d.get('submergedMass'), 0);
        atomicStore(d.get('bodyMass'), 0);
      });
    })()
      .compute(MAX_BODIES, [MAX_BODIES, 1, 1])
      .setName('clearBodiesKernel');

    // --- solidScatter (plan 03-02): body → grid, the one-way half ---------
    // Thread → (body b, sample s): a fixed 16³ lattice over the body's local
    // AABB; samples outside the shape SDF Return early (a sphere keeps ~52%
    // of the lattice ≈ 2100 live samples). MUST dispatch between p2g1 and
    // p2g2 so the EOS density read sees body mass — that IS the displacement-
    // pressure mechanism and the sole source of emergent buoyancy (NEVER add
    // an explicit buoyancy force on bodies anywhere: it would double-count
    // the pressure gradient — research anti-pattern, code-review invariant).
    //
    // The temp scatter is NOT optional (research Pattern 3): once body mass
    // enters the mass channel, updateGrid's tempSum/mass would read
    // spuriously cold near any body without the matching temperature-mass —
    // and it IS the HEAT-04 cool-halo mechanism (Pattern 5): a cold body
    // drags nearby tCell toward 0, reducing Boussinesq lift → descending
    // cold plume via the existing convection, no thermalKernel change.
    // Shared per-sample prologue for solidScatter AND solidGather — one
    // emitter so the gather references EXACTLY the scattered v_s (the
    // exchange is equal-opposite by construction, research Pitfall 1).
    const solidSample = () => {
      const bodyIdx = int(instanceIndex).div(int(SAMPLES_PER_BODY)).toConst('bodyIdx');
      const s = int(instanceIndex).mod(int(SAMPLES_PER_BODY)).toConst('s');
      const b = this.bodyBuffer.element(bodyIdx);
      If(b.get('alive').equal(int(0)), () => {
        Return();
      });

      // Local AABB half-extents: sphere → vec3(r); box → half-extents.
      const sp = b.get('shapeParams').toConst('sp');
      const shapeType = b.get('shapeType').toConst('shapeType');
      const half = select(shapeType.equal(int(0)), vec3(sp.x), sp.xyz).toConst('half');

      // Lattice cell (si, sj, sk) in [0,16)³; sample at the cell center.
      const si = s.mod(int(BODY_LATTICE));
      const sj = s.div(int(BODY_LATTICE)).mod(int(BODY_LATTICE));
      const sk = s.div(int(BODY_LATTICE * BODY_LATTICE));
      const pLocal = vec3(float(si), float(sj), float(sk))
        .add(0.5)
        .div(BODY_LATTICE)
        .mul(half.mul(2))
        .sub(half)
        .toConst('pLocal');
      // Live-sample count differs by shape (plan 03-04 / research Pattern 3):
      // sphere keeps ~52% of the 16³ lattice (sdf < 0 inside the ball);
      // box keeps ~100% (the lattice AABB IS the box). Sample mass is still
      // m = ρ · restDensity · V_aabb / SAMPLES_PER_BODY — NOT / liveCount —
      // so a sphere's Σ mSTrue over live samples ≈ (π/6)·ρ·rest·V_aabb =
      // true sphere mass, while a box's nearly-full lattice sums to
      // ≈ ρ·rest·V_aabb = true box mass. Do NOT renormalize by live count
      // or a box that fills its AABB would double-count mass.
      // `d` is returned so solidGather can identify surface samples for
      // vapor nucleation (plan 04-01): d > −surfaceBand.
      const d = sdfLocal(shapeType, sp, pLocal).toConst('sdfD');
      If(d.greaterThanEqual(0), () => {
        Return();
      });

      // Two sample-mass definitions (do NOT conflate):
      //   mS     — exchange mass = max(relDensity, couplingDensityFloor) ·
      //            restDensity · V_aabb_cells / 4096. Inflated for light
      //            bodies so momentum delivery reaches the hard-BC limit
      //            (see couplingDensityFloorUniform). Used ONLY for impulse,
      //            torque, heat, and scatter massContrib.
      //   mSTrue — physical sample mass = relDensity · restDensity ·
      //            V_aabb_cells / 4096. Matches bodyMass from invMass.
      //            Used ONLY for the Archimedes submergedMass diagnostic
      //            (geometric: samples with xWorld.y < oilSurfaceY);
      //            Σ mSTrue over all live samples ≈ true body mass, so
      //            subRatio = Σ mSTrue_submerged / bodyMass ∈ [0, 1].
      const halfCells = half.mul(GRID_SIZE).toConst('halfCells');
      const vAabbCells = halfCells.x.mul(halfCells.y).mul(halfCells.z).mul(8).toConst('vAabbCells');
      const sampleMassScale = this.restDensityUniform
        .mul(vAabbCells)
        .div(SAMPLES_PER_BODY)
        .toConst('sampleMassScale');
      const mS = max(b.get('relDensity'), this.couplingDensityFloorUniform)
        .mul(sampleMassScale)
        .toConst('mS');
      const mSTrue = b.get('relDensity').mul(sampleMassScale).toConst('mSTrue');

      const xWorld = b
        .get('position')
        .add(rotateByQuat(b.get('quaternion'), pLocal))
        .toConst('xWorld');
      // Lever arm in GRID units (unit convention at the body struct).
      const rGrid = xWorld.sub(b.get('position')).mul(GRID_SIZE).toConst('rGrid');
      const vSample = b.get('velocity').add(cross(b.get('omega'), rGrid)).toVar('vSample');

      // CFL clamp on the sample velocity — load-bearing twice over:
      // (1) i32 overflow guard on the shared cell atomics (the plan-01-04 bug,
      //     body edition): interior body cells carry mass ≈ relDensity·
      //     restDensity ≈ 36 for the ρ3 sinker at 262k particles, so momentum
      //     at raw drop-entry speed (~74 gu/s) encodes to 36·74·1e6 ≈ 2.7e9 >
      //     i32 max 2.1e9 — a sign-flip kick. Clamped at cflMax (24 gu/s):
      //     (36 body + 12 fluid)·24·1e6 ≈ 1.2e9, ~1.9× headroom.
      // (2) consistency: grid velocities above the CFL cap cannot survive
      //     g2p's clamp anyway — the exchange lives in grid-representable
      //     velocity space (research Pitfall 4: imparted splash SPEED
      //     saturates at the CFL cap; splash MASS keeps scaling with body
      //     momentum, re-deposited every substep while the body is fast).
      const cflMaxSpeed = float(this.cflFactorUniform).div(this.dtUniform).toConst('cflMaxSpeed');
      const vLen = vSample.length().toConst('vLen');
      If(vLen.greaterThan(cflMaxSpeed), () => {
        vSample.mulAssign(cflMaxSpeed.div(vLen));
      });

      const bodyT = b.get('temperature').toConst('bodyT');
      return { b, bodyIdx, mS, mSTrue, xWorld, rGrid, vSample, bodyT, d };
    };

    this.solidScatterKernel = Fn(() => {
      const { mS, xWorld, vSample, bodyT } = solidSample();

      // EXACTLY p2g1's 3×3×3 scatter into the existing cellBuffer atomics
      // (bsplineWeights / encodeFixedPoint / cellPtrOf reused verbatim).
      const gridPosition = xWorld.mul(GRID_SIZE).toVar();
      const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
      const cellDiff = gridPosition.fract().sub(0.5).toConst('cellDiff');
      const weights = bsplineWeights(cellDiff);

      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const cell = cellBuffer.element(cellPtrOf(cellX));
            const massContrib = weight.mul(mS).toConst('massContrib');

            atomicAdd(cell.get('x'), encodeFixedPoint(massContrib.mul(vSample.x)));
            atomicAdd(cell.get('y'), encodeFixedPoint(massContrib.mul(vSample.y)));
            atomicAdd(cell.get('z'), encodeFixedPoint(massContrib.mul(vSample.z)));
            atomicAdd(cell.get('mass'), encodeFixedPoint(massContrib));
            atomicAdd(cell.get('temp'), encodeFixedPoint(massContrib.mul(bodyT)));
          });
        });
      });
    })()
      .compute(MAX_BODIES * SAMPLES_PER_BODY, [WORKGROUP_SIZE, 1, 1])
      .setName('solidScatterKernel');

    // --- solidGather (plan 03-02): grid → body reaction, the two-way close -
    // After thermalKernel (reads the post-BC mixed velocities and the
    // post-thermal temperature), before g2p. Gathers the mixed node state at
    // each live sample and accumulates the exact reaction to what
    // solidScatter deposited — momentum is conserved through the shared
    // nodes, same substep, by construction. Drag, displacement reaction,
    // buoyancy, float/sink, and bob all EMERGE from this exchange — no
    // hand-coded forces anywhere (research anti-pattern list).
    this.solidGatherKernel = Fn(() => {
      const { b, bodyIdx, mS, mSTrue, xWorld, rGrid, vSample, bodyT, d } = solidSample();

      // g2p's 3×3×3 B-spline gather over the decoded grid (velocity + mass)
      // and the post-thermal temperature field.
      const gridPosition = xWorld.mul(GRID_SIZE).toVar();
      const cellIndex = ivec3(gridPosition).sub(1).toConst('cellIndex');
      const cellDiff = gridPosition.fract().sub(0.5).toConst('cellDiff');
      const weights = bsplineWeights(cellDiff);

      const vMixed = vec3(0).toVar('vMixed');
      const tMixed = float(0).toVar('tMixed');
      const massMixed = float(0).toVar('massMixed');
      Loop({ start: 0, end: 3, type: 'int', name: 'gx', condition: '<' }, ({ gx }: Kernel) => {
        Loop({ start: 0, end: 3, type: 'int', name: 'gy', condition: '<' }, ({ gy }: Kernel) => {
          Loop({ start: 0, end: 3, type: 'int', name: 'gz', condition: '<' }, ({ gz }: Kernel) => {
            const weight = weights
              .element(gx)
              .x.mul(weights.element(gy).y)
              .mul(weights.element(gz).z);
            const cellX = cellIndex.add(ivec3(gx, gy, gz)).toConst();
            const ptr = cellPtrOf(cellX).toConst('ptr');
            const cellData = cellBufferFloat.element(ptr);
            vMixed.addAssign(cellData.xyz.mul(weight));
            tMixed.addAssign(gridTempNew.element(ptr).mul(weight));
            massMixed.addAssign(cellData.w.mul(weight));
          });
        });
      });

      // Reaction bins (fixed-point; scales + headroom documented at the
      // BODY_*_SCALE constants). Impulse references the SAME clamped v_s the
      // scatter deposited — equal-opposite through the shared nodes.
      const bin = this.binsBuffer.element(bodyIdx);
      const dImp = vMixed.sub(vSample).mul(mS).toConst('dImp');
      atomicAdd(bin.get('impulseX'), int(dImp.x.mul(BODY_IMPULSE_SCALE)));
      atomicAdd(bin.get('impulseY'), int(dImp.y.mul(BODY_IMPULSE_SCALE)));
      atomicAdd(bin.get('impulseZ'), int(dImp.z.mul(BODY_IMPULSE_SCALE)));
      const ang = cross(rGrid, dImp).toConst('ang');
      atomicAdd(bin.get('angImpX'), int(ang.x.mul(BODY_TORQUE_SCALE)));
      atomicAdd(bin.get('angImpY'), int(ang.y.mul(BODY_TORQUE_SCALE)));
      atomicAdd(bin.get('angImpZ'), int(ang.z.mul(BODY_TORQUE_SCALE)));
      atomicAdd(bin.get('heat'), int(mS.mul(tMixed.sub(bodyT)).mul(BODY_HEAT_SCALE)));

      // --- vapor nucleation (BUBL-02) — rides this existing 32768-thread
      // pass; ZERO new dispatches. Surface samples only, and only where
      // there is actually oil around the sample.
      const surfaceBand = float(1.5)
        .div(BODY_LATTICE)
        .mul(b.get('shapeParams').x)
        .toConst('surfaceBand');
      If(d.greaterThan(surfaceBand.negate()).and(massMixed.greaterThan(0)), () => {
        // Rate in bubbles/second/sample × dt so catch-up steps and slow-mo
        // are both automatically correct (Pitfall 2).
        const drive = max(float(0), tMixed.sub(this.tBoilUniform)).toConst('drive');
        // Cast through float: b.get() is loosely typed and .mul overload
        // resolution can pick a vec3 path without an explicit scalar cast.
        const pEmit = float(
          this.emissionRateUniform
            .mul(float(b.get('moisture') as Kernel))
            .mul(drive)
            .mul(this.dtUniform) as Kernel,
        ).toConst('pEmit');
        // frameSeedUniform is MANDATORY: hash(instanceIndex) alone is fixed
        // per thread and would emit from the same lattice points forever.
        If(
          hash(instanceIndex.add(uint(this.frameSeedUniform))).lessThan(pEmit),
          () => {
            const slot = allocBubble(1, MICRO_POOL, OBJECT_POOL);
            const bub = this.bubbleBuffer.element(slot);
            bub.get('position').assign(xWorld);
            bub.get('radius').assign(this.bubbleRadiusUniform);
            bub.get('life').assign(this.bubbleLifeUniform);
            // Depletion is EXACTLY emission — BUBL-03 causality (Pattern 3).
            atomicAdd(bin.get('bubblesEmitted'), int(1));
          },
        );
      });

      // Archimedes submergedMass (diag-only): geometric fraction below the
      // flat oil surface — NOT fluid-mass-at-sample. A submerged body
      // displaces fluid, so mass at the body's own samples is near zero
      // precisely when most submerged; that channel is self-defeating.
      // Accumulate mSTrue (true physical sample mass), NOT floored mS —
      // bodyMass is un-floored, so mixing the two made subRatio > 1
      // (measured 3.38 for ρ0.5 with floor 2.0 ≈ 4× inflation).
      // Caveat: oilSurfaceY is a flat plane; local waves and the depression
      // the body digs around itself are ignored. Fine for the rest-pool
      // settle gate — do not treat a slosh-time mismatch as a bug.
      If(xWorld.y.lessThan(this.oilSurfaceYUniform), () => {
        atomicAdd(bin.get('submergedMass'), int(mSTrue.mul(BODY_MASS_SCALE)));
      });
    })()
      .compute(MAX_BODIES * SAMPLES_PER_BODY, [WORKGROUP_SIZE, 1, 1])
      .setName('solidGatherKernel');

    // --- rigidIntegrate (03-01 ballistic + 03-02 coupling-bin decode +
    // 03-04 body-body contact) ------------------------------------------------
    // 1 workgroup, MAX_BODIES threads: bins decode → gravity → reserve drag
    // → speed clamp → basin contact → body-body → advection → quaternion.
    this.rigidIntegrateKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(MAX_BODIES)), () => {
        Return();
      });
      const b = this.bodyBuffer.element(instanceIndex);
      If(b.get('alive').equal(int(0)), () => {
        // Slot-0 idle: zero the persistent Archimedes snap so a despawned
        // floater doesn't leave a stale subRatio in the [diag] stream.
        If(instanceIndex.equal(uint(0)), () => {
          const d = diagBuffer.element(0);
          atomicStore(d.get('submergedMass'), 0);
          atomicStore(d.get('bodyMass'), 0);
        });
        Return();
      });

      // Start-of-kernel pose/vel snapshots for body-body contact (research
      // A8): other threads have not written back yet, so buffer reads are
      // the previous step's end state. 1-step-stale is fine at food-in-oil
      // speeds; upgrade path is a two-pass contact into bins (~½ day).
      const pos0 = b.get('position').toConst('pos0');
      const v0 = b.get('velocity').toConst('v0');

      const v = b.get('velocity').toVar('v');
      const pos = b.get('position').toVar('pos');
      const omega = b.get('omega').toVar('omega');
      const q = b.get('quaternion').toVar('q');

      // Coupling-bin decode (plan 03-02) — BEFORE gravity. The bins hold
      // this substep's Σ m_s·(ṽ − v_s) reaction gathered through the shared
      // grid nodes; impulse·invMass closes the two-way exchange. There is NO
      // explicit buoyancy or drag force on bodies ANYWHERE — buoyancy IS the
      // EOS pressure gradient reading the scattered body mass (adding a term
      // would double-count it), drag IS the mass-weighted node mixing
      // (research anti-pattern list; code-review invariant).
      const bin = this.binsBuffer.element(instanceIndex);
      const impulse = vec3(
        decodeBin(atomicLoad(bin.get('impulseX')), BODY_IMPULSE_SCALE),
        decodeBin(atomicLoad(bin.get('impulseY')), BODY_IMPULSE_SCALE),
        decodeBin(atomicLoad(bin.get('impulseZ')), BODY_IMPULSE_SCALE),
      ).toConst('impulse');
      v.addAssign(impulse.mul(b.get('invMass')));

      // ω += I_w⁻¹·angImp with I_w⁻¹ = R·diag(invInertiaLocal)·Rᵀ, applied
      // as rotate-to-local → scale → rotate-to-world (the same operator as
      // the 9-term mat3 built from q, with fewer nodes). The gyroscopic term
      // (ω × I·ω) is DELIBERATELY dropped — the standard real-time
      // simplification: explicitly integrating it injects energy for
      // non-spherical inertia, so dropping it removes an energy-injection
      // vector (research Pattern 3).
      const angImp = vec3(
        decodeBin(atomicLoad(bin.get('angImpX')), BODY_TORQUE_SCALE),
        decodeBin(atomicLoad(bin.get('angImpY')), BODY_TORQUE_SCALE),
        decodeBin(atomicLoad(bin.get('angImpZ')), BODY_TORQUE_SCALE),
      ).toConst('angImp');
      const angLocal = rotateByQuat(quatConjugate(q), angImp);
      omega.addAssign(rotateByQuat(q, angLocal.mul(b.get('invInertiaLocal'))));

      // Body heat uptake (HEAT-04): heat bin = Σ m_s·(T̃ − T_body), so
      // heat·invMass is the mass-normalized gathered ΔT; relax at
      // kBodyHeatRate (GUI knob — frozen presets use a LOW rate).
      const heat = decodeBin(atomicLoad(bin.get('heat')), BODY_HEAT_SCALE).toConst('heat');
      b.get('temperature').assign(
        clamp(
          b
            .get('temperature')
            .add(heat.mul(this.kBodyHeatRateUniform).mul(b.get('invMass')).mul(this.dtUniform)),
          0.0,
          1.05,
        ),
      );

      // Moisture depletion (BUBL-03): exactly emission × quantum — no parallel
      // decay timer (Pitfall 4). bubblesEmitted is a raw count, not fixed-point.
      const emitted = float(
        atomicLoad(bin.get('bubblesEmitted')) as Kernel,
      ).toConst('emitted');
      b.get('moisture').assign(
        max(float(0), b.get('moisture').sub(emitted.mul(this.moisturePerBubbleUniform))),
      );

      // Gravity: the SAME uniform the particles use (−96 grid-units/s²
      // — one gravity constant everywhere, Pitfall 2).
      v.addAssign(this.gravityUniform.mul(this.dtUniform));

      // Reserve drag — DEFAULT 0 (see kBodyDragUniform): the mixing already
      // IS the drag; this knob exists only as the sanctioned stability valve.
      v.mulAssign(float(1).sub(this.kBodyDragUniform.mul(this.dtUniform)));

      // Body speed clamp (throwSpeedClamp — see the uniform's derivation).
      const speed = v.length().toConst('speed');
      If(speed.greaterThan(this.throwSpeedClampUniform), () => {
        v.mulAssign(this.throwSpeedClampUniform.div(speed));
      });

      // Basin contact: the clampToRoundedBox geometry (wall band [2,62],
      // rounded corners) evaluated at the body BOUNDING SPHERE — the box is
      // shrunk by the bounding radius so the body SURFACE rests on the
      // cell-2/62 planes. Velocity reflection (restitution) plus a gentle
      // penetration-recovery spring — velocity correction, NEVER a position
      // teleport (energy injection, research anti-pattern).
      const sp = b.get('shapeParams');
      const rBound = select(
        b.get('shapeType').equal(int(0)),
        sp.x,
        sp.xyz.length(),
      ).toConst('rBound');
      const contactBox = vec3((GRID_SIZE / 2 - WALL_CELLS - CORNER_RADIUS_CELLS) / GRID_SIZE)
        .sub(rBound)
        .toConst('contactBox');
      const rel = pos.sub(0.5).toVar('rel');
      const pp = step(contactBox, rel.abs())
        .mul(rel.sub(contactBox.mul(rel.sign())))
        .toVar('pp');
      const dist = pp.length().sub(CORNER_RADIUS_CELLS / GRID_SIZE).toConst('dist');
      If(dist.greaterThan(0), () => {
        const n = pp.normalize().negate().toConst('n'); // inward normal
        const vn = v.dot(n).toConst('vn');
        If(vn.lessThan(0), () => {
          // Reflect the outward normal component: vn' = −restitution·vn.
          v.subAssign(n.mul(vn).mul(this.restitutionUniform.add(1)));
        });
        // Recovery spring in grid-units/s: closes residual penetration over
        // ~1 s (same gentle style as g2p's wall spring).
        v.addAssign(n.mul(dist.mul(GRID_SIZE)));
      });

      // Body-body contact (plan 03-04 / research Pattern 1 point 1): pairwise
      // bounding-sphere pushout across ≤28 pairs at MAX_BODIES=8. Each thread
      // updates ONLY its own velocity; the impulse is computed from shared
      // start-of-kernel poses/vels so both sides apply equal-opposite Δp
      // (momentum-conserving). Velocity corrections ONLY — no position
      // teleports (teleports inject energy; same invariant as g2p pushout
      // and basin contact). Low restitution via the shared restitution knob.
      const rSelf = rBound;
      const invMassSelf = b.get('invMass').toConst('invMassSelf');
      Loop(
        { start: int(0), end: int(MAX_BODIES), type: 'int', name: 'bj', condition: '<' },
        ({ bj }: Kernel) => {
          If(uint(bj).notEqual(instanceIndex), () => {
            const o = this.bodyBuffer.element(bj);
            If(o.get('alive').equal(int(1)), () => {
              const oSp = o.get('shapeParams');
              const rOther = select(
                o.get('shapeType').equal(int(0)),
                oSp.x,
                oSp.xyz.length(),
              ).toConst('rOther');
              const delta = pos0.sub(o.get('position')).toConst('bbDelta');
              const distBb = delta.length().toConst('bbDist');
              const pen = rSelf.add(rOther).sub(distBb).toConst('bbPen');
              If(pen.greaterThan(0).and(distBb.greaterThan(1e-6)), () => {
                const nBb = delta.div(distBb).toConst('bbN');
                // Relative approach along the center line from start-of-kernel
                // velocities (symmetric across the pair — both threads read
                // the same buffer values).
                const vRel = v0.sub(o.get('velocity')).dot(nBb).toConst('bbVRel');
                // Bounce when approaching + soft separation spring while
                // overlapping (velocity-level depenetration, mass-weighted).
                const bounce = select(
                  vRel.lessThan(0),
                  vRel.negate().mul(this.restitutionUniform.add(1)),
                  float(0),
                ).toConst('bbBounce');
                const sep = pen.mul(GRID_SIZE).toConst('bbSep'); // gu/s
                const jMag = bounce
                  .add(sep)
                  .div(invMassSelf.add(o.get('invMass')))
                  .toConst('bbJ');
                v.addAssign(nBb.mul(jMag.mul(invMassSelf)));
              });
            });
          });
        },
      );

      // Position advection — the ONLY division by GRID_SIZE in the body
      // path (unit convention at the struct definition).
      pos.addAssign(v.div(GRID_SIZE).mul(this.dtUniform));

      // Quaternion: q' = normalize(q + 0.5·dt·qMul((ω,0), q)). Unit init at
      // spawn + normalize every step = the NaN-drift guard (Security Domain).
      q.assign(normalize(q.add(qMul(vec4(omega, 0), q).mul(this.dtUniform).mul(0.5))));

      b.get('position').assign(pos);
      b.get('velocity').assign(v);
      b.get('quaternion').assign(q);
      b.get('omega').assign(omega);

      // Slot-0 submergedMass snapshot BEFORE bins are zeroed (plan 03-03
      // Archimedes channel). Written into the diag buffer's persistent
      // fields (diagClear does not touch them) so the next throttled
      // readback can form subRatio = submergedMass / bodyMass.
      If(instanceIndex.equal(uint(0)), () => {
        const d = diagBuffer.element(0);
        atomicStore(d.get('submergedMass'), atomicLoad(bin.get('submergedMass')));
        atomicStore(
          d.get('bodyMass'),
          int(float(1).div(b.get('invMass')).mul(BODY_MASS_SCALE).add(0.5)),
        );
      });

      // Bins consumed this substep — zero them for the next gather.
      zeroBins(instanceIndex);
    })()
      .compute(MAX_BODIES, [MAX_BODIES, 1, 1])
      .setName('rigidIntegrateKernel');

    // --- bubbleAdvect (plan 04-01 / Pattern 5): rise + free-surface pop ----
    // Straight-line, no Loop (Metal watchdog / T-04-02). Writes NOTHING back
    // into the fluid (D-02 / PITFALLS #13 — one-way secondary particles).
    this.bubbleAdvectKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(MAX_BUBBLES)), () => {
        Return();
      });
      const bub = this.bubbleBuffer.element(instanceIndex);
      const life = bub.get('life').toVar('life');
      If(life.lessThanEqual(0), () => {
        Return();
      }); // free slot — ~0 cost

      const pos = bub.get('position').toVar('pos');
      const cell = cellPtrOf(ivec3(pos.mul(GRID_SIZE))).toConst('cell');
      const cellData = cellBufferFloat.element(cell).toConst('cellData');

      // POP: no fluid mass here means the bubble broke the free surface
      // (identical test to thermalKernel free-surface cooling).
      If(cellData.w.lessThanEqual(0), () => {
        bub.get('life').assign(0);
        Return();
      });

      // Terminal velocity is instantaneous: fluid velocity + radius-scaled
      // rise. Calibrated against MEASURED plume speeds (6–11 gu/s), NOT SI
      // Stokes — sim gravity is ~22× weaker than physical (Pattern 5).
      const rise = this.bubbleRiseUniform.mul(
        bub.get('radius').div(this.bubbleRadiusUniform),
      );
      // vec3(0,1,0)*rise avoids TSL overload friction on vec3(0, scalar, 0).
      const v = cellData.xyz.add(vec3(0, 1, 0).mul(rise)).toConst('v');
      pos.addAssign(v.mul(this.dtUniform).div(GRID_SIZE));
      bub.get('position').assign(
        clamp(
          pos,
          vec3(WALL_CELLS / GRID_SIZE),
          vec3((GRID_SIZE - WALL_CELLS) / GRID_SIZE),
        ),
      );
      bub.get('life').assign(life.sub(this.dtUniform));

      // Counter hygiene: keep the monotonic ring counters bounded (thread 0).
      If(instanceIndex.equal(uint(0)), () => {
        const c0 = this.bubbleCounters.element(0).get('next');
        atomicStore(
          c0,
          int(atomicLoad(c0) as Kernel).mod(int(MICRO_POOL)),
        );
        const c1 = this.bubbleCounters.element(1).get('next');
        atomicStore(
          c1,
          int(atomicLoad(c1) as Kernel).mod(int(OBJECT_POOL)),
        );
      });
    })()
      .compute(MAX_BUBBLES, [WORKGROUP_SIZE, 1, 1])
      .setName('bubbleAdvectKernel');

    // --- microBubbleSeed (plan 04-02 / Pattern 4): faint heater-band shimmer --
    // NOT a branch in thermalKernel (Pitfall 7): 1024 threads, CPU-skipped at
    // rate 0. Allocates ONLY into the micro region via counter 0 — structural
    // cap so clean oil can never become a rolling boil (BUBL-01 / T-04-07).
    this.microBubbleSeedKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(MICRO_SEED_THREADS)), () => {
        Return();
      });

      // Hash → random interior cell on the heater floor (y = WALL_CELLS).
      // frameSeed is mandatory: without it every thread would always hit the
      // same cell forever (same pitfall as object nucleation).
      const microSeed = instanceIndex.add(uint(this.frameSeedUniform)).toConst('microSeed');
      const interior = float(GRID_SIZE - 2 * WALL_CELLS);
      const ix = int(hash(microSeed).mul(interior)).add(int(WALL_CELLS));
      const iz = int(hash(microSeed.add(uint(7919))).mul(interior)).add(int(WALL_CELLS));
      const iy = int(WALL_CELLS);
      const microCell = ix
        .mul(int(GRID_SIZE * GRID_SIZE))
        .add(iy.mul(int(GRID_SIZE)))
        .add(iz)
        .toConst('microCell');

      const microMass = cellBufferFloat.element(microCell).w.toConst('microMass');
      const microTemp = gridTempNew.element(microCell).toConst('microTemp');

      // Nucleate only in oil that is actually hot (mass present + above
      // boiling-analogue threshold). Cold oil → identically zero shimmer.
      If(
        microMass.greaterThan(0).and(microTemp.greaterThan(this.microTempThresholdUniform)),
        () => {
          // Per-second rate × dt so catch-up frames and slow-mo stay correct
          // (Pitfall 2). Separate hash salt from the cell pick so the gate
          // is not correlated with which cell was chosen.
          const microP = this.microBubbleRateUniform.mul(this.dtUniform).toConst('microP');
          If(hash(microSeed.add(uint(1337))).lessThan(microP), () => {
            // Counter 0, base 0, size MICRO_POOL — index is always in [0, 256).
            const slot = allocBubble(0, 0, MICRO_POOL);
            const bub = this.bubbleBuffer.element(slot);
            // Cell-center position in normalized [0,1] world.
            bub.get('position').assign(
              vec3(float(ix), float(iy), float(iz)).add(0.5).div(GRID_SIZE),
            );
            bub.get('radius').assign(float(MICRO_RADIUS));
            bub.get('life').assign(float(MICRO_LIFE));
          });
        },
      );
    })()
      .compute(MICRO_SEED_THREADS, [WORKGROUP_SIZE, 1, 1])
      .setName('microBubbleSeedKernel');

    // Clear: every bubble slot free + both counters + frame seed zeroed
    // (determinism spot-check must not regress — Pattern 9).
    this.clearBubblesKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(uint(MAX_BUBBLES)), () => {
        Return();
      });
      this.bubbleBuffer.element(instanceIndex).get('life').assign(0);
      If(instanceIndex.equal(uint(0)), () => {
        atomicStore(this.bubbleCounters.element(0).get('next'), 0);
        atomicStore(this.bubbleCounters.element(1).get('next'), 0);
      });
    })()
      .compute(MAX_BUBBLES, [WORKGROUP_SIZE, 1, 1])
      .setName('clearBubblesKernel');

    this.setParticleCount(DEFAULT_PARTICLE_COUNT);
  }

  /** Dispatch the rigid integrate kernel for one granted fixed step (after
   * g2p). The caller (main.ts, sole compute owner) MUST skip this entirely
   * when activeBodyCount === 0 — the zero-cost idle path (Pitfall 6).
   * dtUniform is already set by step(). */
  stepBodies(renderer: THREE.WebGPURenderer): void {
    renderer.compute(this.rigidIntegrateKernel);
  }

  /**
   * Spawn a rigid body into the next slot (first inactive, else recycle the
   * oldest — CPU ring counter). Computes mass = relDensity · restDensity ·
   * V_shape (V in grid-cell units) and the analytic inertia (sphere ⅖mr²;
   * box I_x = m(w_y²+w_z²)/12 per axis with w = full extents = 2·half —
   * equivalent to the research half-extent form m(h_y²+h_z²)/3), passes
   * everything via the spawn uniforms, and dispatches the 1-thread spawn
   * kernel.
   */
  spawnBody(renderer: THREE.WebGPURenderer, opts: BodySpawnOptions): void {
    // Slot policy: first inactive, else recycle oldest.
    let slot = this.slotActive.indexOf(false);
    if (slot < 0) slot = this.spawnRing % MAX_BODIES;
    this.spawnRing++;
    this.slotActive[slot] = true;
    this.activeBodyCount = this.slotActive.filter(Boolean).length;
    this.activeBodyCountUniform.value = this.activeBodyCount;

    const shapeType = opts.shapeType ?? 0;
    const shapeParams = opts.shapeParams ?? new THREE.Vector4(3 / GRID_SIZE, 0, 0, 0);
    const relDensity = opts.relDensity ?? 1;
    const restDensity = this.restDensityUniform.value as number;

    // Mass in fluid-particle-mass units: fluid mass per cell at rest =
    // restDensity, so mass = relDensity · restDensity · V (V in cells³).
    let mass: number;
    const inertia = new THREE.Vector3();
    if (shapeType === 0) {
      const r = shapeParams.x * GRID_SIZE; // grid cells
      mass = relDensity * restDensity * (4 / 3) * Math.PI * r ** 3;
      inertia.setScalar(0.4 * mass * r * r); // sphere: ⅖ m r²
    } else {
      const wx = 2 * shapeParams.x * GRID_SIZE; // full extents, grid cells
      const wy = 2 * shapeParams.y * GRID_SIZE;
      const wz = 2 * shapeParams.z * GRID_SIZE;
      mass = relDensity * restDensity * wx * wy * wz;
      inertia.set(
        (mass * (wy * wy + wz * wz)) / 12,
        (mass * (wx * wx + wz * wz)) / 12,
        (mass * (wx * wx + wy * wy)) / 12,
      );
    }

    this.spawnSlotUniform.value = slot;
    this.spawnPosUniform.value.copy(opts.position);
    this.spawnVelUniform.value.copy(opts.velocity ?? new THREE.Vector3());
    this.spawnOmegaUniform.value.copy(opts.omega ?? new THREE.Vector3());
    this.spawnInvMassUniform.value = 1 / mass;
    this.spawnInvInertiaUniform.value.set(1 / inertia.x, 1 / inertia.y, 1 / inertia.z);
    this.spawnShapeTypeUniform.value = shapeType;
    this.spawnShapeParamsUniform.value.copy(shapeParams);
    this.spawnRelDensityUniform.value = relDensity;
    this.spawnTemperatureUniform.value = opts.temperature ?? 0;
    this.spawnMoistureUniform.value = opts.moisture ?? 0;
    renderer.compute(this.spawnKernel);
  }

  /** Clear all bodies (GPU slots + CPU bookkeeping). Composed into the reset
   * path by main.ts alongside the fluid initKernel. */
  async clearBodies(renderer: THREE.WebGPURenderer): Promise<void> {
    this.slotActive.fill(false);
    this.spawnRing = 0;
    this.activeBodyCount = 0;
    this.activeBodyCountUniform.value = 0;
    await renderer.computeAsync(this.clearBodiesKernel);
  }

  /** Clear the bubble pool + ring counters + frame seed (plan 04-01).
   * Composed into resetAll beside clearBodies — without it Reset leaves
   * bubbles hanging in fresh cold oil. */
  async clearBubbles(renderer: THREE.WebGPURenderer): Promise<void> {
    this.frameSeedUniform.value = 0;
    await renderer.computeAsync(this.clearBubblesKernel);
  }

  /** Decode a getArrayBufferAsync readback of diagAttribute (i32 layout). */
  decodeDiagnostics(buffer: ArrayBuffer): DiagSample {
    const ints = new Int32Array(buffer);
    const submergedMass = ints[5] / BODY_MASS_SCALE;
    const bodyMass = ints[6] / BODY_MASS_SCALE;
    return {
      maxV: ints[0] / DIAG_SPEED_SCALE,
      nanCount: ints[1],
      comHeight: ints[2] / DIAG_HEIGHT_SCALE / this.numParticles,
      meanT: ints[3] / DIAG_HEIGHT_SCALE / this.numParticles,
      maxBodyV: ints[4] / DIAG_SPEED_SCALE,
      // Archimedes ratio (OBJ-06): at rest ≈ relDensity for a floater.
      // 0 when slot 0 is idle / bodyMass unset (avoids Inf in the log).
      subRatio: bodyMass > 0 ? submergedMass / bodyMass : 0,
      bubbleCount: ints[7],
    };
  }

  /**
   * Runtime particle count (SIM-02 machinery, research Pattern 2). Clamps to
   * [MIN_PARTICLES, MAX_PARTICLES] (buffers are pre-allocated at MAX — threat
   * T-01-04), updates the count uniform and per-particle kernel dispatches,
   * and applies the critical restDensity correction the official example
   * lacks. Caller must re-run the init kernel (Reset) to respawn cleanly.
   */
  setParticleCount(n: number): void {
    const count = Math.min(MAX_PARTICLES, Math.max(MIN_PARTICLES, Math.round(n)));
    this.numParticles = count;
    this.numParticlesUniform.value = count;

    // restDensity ∝ count with the FIXED spawn volume (research Pitfall 2):
    // keeps the settled oil level identical at every count — load-bearing for
    // the plan 01-04 budget sweep. Reference recalibrated in 03-02 (see
    // REST_DENSITY): 3.0 at the 262144 default = spawn-lattice density.
    this.restDensityUniform.value = REST_DENSITY * (count / DEFAULT_PARTICLE_COUNT);

    this.updateSpawnLattice(count);

    // r185: the backend re-derives the dispatch size from kernel.count on the
    // next dispatch, and the bounds-check uniform tracks it via onObjectUpdate
    // (flow's updateDispatchCount() no longer exists — not needed here).
    for (const kernel of [
      this.initKernel,
      this.p2g1Kernel,
      this.p2g2Kernel,
      this.g2pKernel,
      this.diagReduceKernel,
    ]) {
      kernel.count = count;
    }
  }

  /** Recompute the jittered-lattice dims for `n` particles in the fixed spawn volume. */
  private updateSpawnLattice(n: number): void {
    const latticeStep = Math.cbrt((SPAWN_WIDTH * SPAWN_WIDTH * SPAWN_HEIGHT) / n);
    const nx = Math.max(1, Math.round(SPAWN_WIDTH / latticeStep));
    const nz = nx;
    const ny = Math.ceil(n / (nx * nz));
    this.latticeNxUniform.value = nx;
    this.latticeNzUniform.value = nz;
    this.latticeSpacingUniform.value.set(SPAWN_WIDTH / nx, SPAWN_HEIGHT / ny, SPAWN_WIDTH / nz);
  }

  /** Run the deterministic GPU init pass. Call AFTER `await renderer.init()`. */
  async init(renderer: THREE.WebGPURenderer): Promise<void> {
    await renderer.computeAsync(this.initKernel);
  }

  /** One sim step at the given dt (seconds). Chain ordering (research
   * Pattern 3 — load-bearing, do not reorder):
   *   clearGrid → p2g1 → solidScatter → p2g2 → updateGrid →
   *   thermalKernel → solidGather → g2p
   *   (→ rigidIntegrate via stepBodies, from main.ts)
   * solidScatter MUST precede p2g2 (EOS density must see body mass — the
   * displacement-pressure mechanism); solidGather MUST follow updateGrid +
   * thermalKernel (it reads the mixed post-BC velocities and post-thermal
   * temps). updateGrid is UNTOUCHED: its mass normalization IS the
   * momentum-conserving coupling. Coupling dispatches are CPU-skipped at
   * activeBodyCount 0 (zero-cost idle, Pitfall 6). */
  step(renderer: THREE.WebGPURenderer, dt: number): void {
    this.dtUniform.value = dt;
    // Frame seed advances once per granted step so nucleation is stochastic
    // across time (Pitfall / Anti-Pattern: hash(instanceIndex) alone is fixed).
    this.frameSeedUniform.value = (this.frameSeedUniform.value as number) + 1;
    renderer.compute(this.clearGridKernel);
    renderer.compute(this.p2g1Kernel);
    if (this.activeBodyCount > 0) renderer.compute(this.solidScatterKernel);
    renderer.compute(this.p2g2Kernel);
    renderer.compute(this.updateGridKernel);
    renderer.compute(this.thermalKernel);
    if (this.activeBodyCount > 0) renderer.compute(this.solidGatherKernel);
    renderer.compute(this.g2pKernel);
  }
}
