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
  pow,
  select,
  step,
  struct,
  uint,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';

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
const REST_DENSITY = 1.5;
const GRAVITY = -96;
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
  /** Particles whose position/velocity contains NaN — must be 0. */
  nanCount: number;
  /** Center-of-mass height in normalized [0,1] units — flat trend = no drift. */
  comHeight: number;
  /** Mean particle temperature, normalized [0,1] ≡ 20–200 °C (HEAT-01 evidence). */
  meanT: number;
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

    // WebGPU only has int atomics: encode floats as fixed-point i32.
    const encodeFixedPoint = (f32: Kernel) => int(f32.mul(FIXED_POINT_MULTIPLIER));
    const decodeFixedPoint = (i32: Kernel) => float(i32).div(FIXED_POINT_MULTIPLIER);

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
    })()
      .compute(NUM_PARTICLES, [WORKGROUP_SIZE, 1, 1])
      .setName('diagReduceKernel');

    this.setParticleCount(DEFAULT_PARTICLE_COUNT);
  }

  /** Decode a getArrayBufferAsync readback of diagAttribute (i32 layout). */
  decodeDiagnostics(buffer: ArrayBuffer): DiagSample {
    const ints = new Int32Array(buffer);
    return {
      maxV: ints[0] / DIAG_SPEED_SCALE,
      nanCount: ints[1],
      comHeight: ints[2] / DIAG_HEIGHT_SCALE / this.numParticles,
      meanT: ints[3] / DIAG_HEIGHT_SCALE / this.numParticles,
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
    // the plan 01-04 budget sweep.
    this.restDensityUniform.value = 1.5 * (count / 32768);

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

  /** One sim step: the MLS-MPM chain (+ thermal grid step) at the given dt (seconds). */
  step(renderer: THREE.WebGPURenderer, dt: number): void {
    this.dtUniform.value = dt;
    renderer.compute(this.clearGridKernel);
    renderer.compute(this.p2g1Kernel);
    renderer.compute(this.p2g2Kernel);
    renderer.compute(this.updateGridKernel);
    renderer.compute(this.thermalKernel);
    renderer.compute(this.g2pKernel);
  }
}
