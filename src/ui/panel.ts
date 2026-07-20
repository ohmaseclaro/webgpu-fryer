import GUI from 'lil-gui';
import Stats from 'stats-gl';
import type * as THREE from 'three/webgpu';
import type { TimeControl } from '../controls/timeControl';
import type {
  ThrowFeelKnobs,
  ThrowObjectSelection,
} from '../controls/throwControl';
import type { FluidSurface } from '../render/fluidSurface';
import { MAX_PARTICLES, MIN_PARTICLES } from '../sim/mlsMpmSimulator';

export interface PanelOptions {
  renderer: THREE.WebGPURenderer;
  timeControl: TimeControl;
  /** Awaits renderer.computeAsync(initKernel) via TimeControl.reset (SIM-04). */
  reset: () => Promise<void>;
  /** CFL clamp factor uniform from the simulator (debug tunable). */
  cflFactorUniform: { value: number };
  /** Normalized heater target [0,1] — the °C dial writes (v − 20) / 180.
   * The Celsius mapping lives HERE, at the GUI boundary, never in a kernel. */
  heaterTempUniform: { value: number };
  /** Thermal tunables (Debug folder) — every non-physical constant a knob. */
  thermal: {
    buoyancy: { value: number };
    kHeat: { value: number };
    kCool: { value: number };
    alpha: { value: number };
    tempPicBlend: { value: number };
    muHot: { value: number };
    viscosityColdRatio: { value: number };
    muMax: { value: number };
  };
  /** Particle color mode: 0 = velocity ramp, 1 = temperature ramp (HEAT-05). */
  particleColorModeUniform: { value: number };
  /** Rigid-body drop actions (plan 03-01 + 03-03 frozen + 03-04 boxes). */
  objects: {
    dropFloater: () => void;
    dropSinker: () => void;
    /** HEAT-04: T=0 slow sinker with low kBodyHeatRate (cool halo persists). */
    dropFrozenSphere: () => void;
    /** Plan 03-04: box roster (shapeType 1) — floater / sinker. */
    dropBoxFloater: () => void;
    dropBoxSinker: () => void;
  };
  /**
   * Throw-object selector (plan 03-05 OBJ-01) — Shift-drag release spawns
   * with these params. Shared mutable state with throwControl.
   */
  throwSelection: ThrowObjectSelection;
  /**
   * Aim-mapping feel knobs (research Open Question 2) — untuned starts;
   * tune live in UAT, record finals. Shared with throwControl.
   */
  throwFeel: ThrowFeelKnobs;
  /** Rigid tunables (knob discipline — every non-physical constant a knob). */
  rigid: {
    throwSpeedClamp: { value: number };
    restitution: { value: number };
    /** Reserve fluid drag on bodies — DEFAULT 0 (mixing already is drag). */
    kBodyDrag: { value: number };
    /** Body heat-uptake rate (HEAT-04). */
    kBodyHeatRate: { value: number };
    /** Flat oil-surface Y for Archimedes subRatio diag (normalized). */
    oilSurfaceY: { value: number };
    /** g2p particle-vs-body pushout stiffness (Task 3 penetration guard). */
    pushStiffness: { value: number };
    /** Coupling-density floor for light bodies (0 = pure mass-weighted). */
    couplingDensityFloor: { value: number };
  };
  /** Bubble tunables (plan 04-01/04-02) — Debug folder only. Per D-01 there
   * is NO user-facing bubbling dial; bubbling is an output of temperature +
   * object moisture. microRate/microTempThreshold are Debug tuning knobs. */
  bubbles: {
    emissionRate: { value: number };
    tBoil: { value: number };
    bubbleRadius: { value: number };
    bubbleLife: { value: number };
    riseSpeed: { value: number };
    moisturePerBubble: { value: number };
    microRate: { value: number };
    microTempThreshold: { value: number };
  };
  /** REND-02 render-mode toggle + SSF tuning knobs (Debug folder). */
  surface: {
    initialMode: 'surface' | 'particles';
    setMode: (m: 'surface' | 'particles') => void;
    fluidSurface: FluidSurface;
  };
  /** Device has 'timestamp-query': sim ms comes from GPU timestamps; otherwise
   * the frame loop feeds CPU timing and the readout is labeled honestly. */
  hasTimestampQuery: boolean;
  initialParticleCount: number;
  /** Applies the new count to sim + views and respawns (main.ts wiring). */
  setParticleCount: (n: number) => void;
  /** Velocity-arrow debug view (REND-03); toggled via its `visible` flag. */
  velocityView: THREE.Object3D;
  /** Grid-temperature slice heatmap (HEAT-05); toggled via its `visible` flag
   * — a hidden mesh costs ~0, unlike SSF passes, so `visible` is fine here. */
  tempSliceView: THREE.Object3D;
}

export interface Panel {
  gui: GUI;
  /** stats-gl HUD (FPS/CPU/GPU/CPT panels). Call stats.update() each frame. */
  stats: Stats;
  /** Live readouts mutated by the frame loop; lil-gui listens. */
  readouts: { simMs: number; particles: number };
  /** Diagnostics mirror (Debug folder read-only fields) fed by the throttled
   * GPU readback in main.ts. */
  diagnostics: {
    maxV: number;
    nanCount: number;
    comHeight: number;
    meanT: number;
    maxBodyV: number;
    /** Slot-0 submergedMass/bodyMass (Archimedes settle check). */
    subRatio: number;
    /** Live bubbles with life > 0 (BUBL-03 evidence). */
    bubbleCount: number;
  };
  /** Debug folder — later tasks add toggles/readouts here. */
  debugFolder: GUI;
  /** Tear down lil-gui + stats DOM (device-loss / recovery re-boot). */
  dispose: () => void;
}

/**
 * lil-gui panel + stats-gl HUD — the single GUI owner for the phase (UI-03).
 * GUI controls mutate TimeControl/simulator state which the animation loop
 * reads each frame.
 */
export function createPanel({
  renderer,
  timeControl,
  reset,
  cflFactorUniform,
  heaterTempUniform,
  thermal,
  particleColorModeUniform,
  objects,
  throwSelection,
  throwFeel,
  rigid,
  bubbles,
  surface,
  hasTimestampQuery,
  initialParticleCount,
  setParticleCount,
  velocityView,
  tempSliceView,
}: PanelOptions): Panel {
  // UI-03 HUD: FPS, CPU, GPU (render-pass ms) and CPT (compute-pass ms) panels.
  const stats = new Stats({ trackGPU: true, trackCPT: true });
  void stats.init(renderer);
  document.body.appendChild(stats.dom);

  const gui = new GUI({ title: 'Fritadeira' });

  gui.add(timeControl, 'paused').name('Pause');
  // Slow-mo only: smaller dt is strictly more stable; >1 disallowed this phase.
  gui.add(timeControl, 'timeScale', 0.05, 1, 0.01).name('Time scale');
  gui.add({ step: () => timeControl.requestStep() }, 'step').name('Step');
  gui.add({ reset: () => void reset() }, 'reset').name('Reset');

  // HEAT-01: the physical-tier temperature dial. Writes a normalized uniform
  // read by the thermal kernel every step — immediate response, no restart.
  const heater = { oilTempC: 20 };
  gui
    .add(heater, 'oilTempC', 20, 200, 1)
    .name('Oil temperature (°C)')
    .onChange((v: number) => {
      heaterTempUniform.value = (v - 20) / 180;
    });

  const readouts = { simMs: 0, particles: initialParticleCount };

  // SIM-02 machinery: runtime particle count. setParticleCount applies the
  // restDensity correction and triggers a clean respawn at the new count.
  const params = { particleCount: initialParticleCount };
  gui
    .add(params, 'particleCount', MIN_PARTICLES, MAX_PARTICLES, 4096)
    .name('Particle count')
    .onChange((n: number) => {
      setParticleCount(n);
      readouts.particles = n;
    });

  // REND-02: live surface/particle toggle — promoted to the physical tier
  // (02-04): switching how the oil LOOKS is a primary control, not a debug
  // aid. Drives the main.ts frame-loop branch (particle mode = zero SSF cost).
  const renderMode = { mode: surface.initialMode };
  gui
    .add(renderMode, 'mode', ['surface', 'particles'])
    .name('Render mode')
    .onChange((m: 'surface' | 'particles') => surface.setMode(m));

  gui.add(readouts, 'particles').name('particles').listen().disable();
  gui
    .add(readouts, 'simMs')
    .name(hasTimestampQuery ? 'sim ms' : 'sim ms (CPU)')
    .decimals(3)
    .listen()
    .disable();

  // OBJ (plan 03-01 + 03-03 + 03-04 + 03-05): drop buttons stay; throw
  // selector drives Shift-drag spawn-on-release (research Pattern 6).
  const objectsFolder = gui.addFolder('Objects');
  objectsFolder.add(objects, 'dropFloater').name('Drop floater (ρ 0.5)');
  objectsFolder.add(objects, 'dropSinker').name('Drop sinker (ρ 3.0)');
  objectsFolder.add(objects, 'dropFrozenSphere').name('Drop frozen sphere');
  objectsFolder.add(objects, 'dropBoxFloater').name('Drop box (floater ρ 0.5)');
  objectsFolder.add(objects, 'dropBoxSinker').name('Drop box (sinker ρ 3.0)');

  // Throw-object selector (plan 03-05 OBJ-01): shape / density / temperature.
  // lil-gui string enums write back into the shared selection object.
  const throwGui = {
    shape: throwSelection.shape as string,
    relDensity: String(throwSelection.relDensity),
    temperature: throwSelection.temperature as string,
  };
  objectsFolder
    .add(throwGui, 'shape', ['sphere', 'box'])
    .name('Throw shape')
    .onChange((v: string) => {
      throwSelection.shape = v as ThrowObjectSelection['shape'];
    });
  objectsFolder
    .add(throwGui, 'relDensity', {
      'floater 0.5': '0.5',
      'neutral 1.0': '1',
      'sinker 3.0': '3',
    })
    .name('Throw density')
    .onChange((v: string) => {
      throwSelection.relDensity = Number(v);
    });
  objectsFolder
    .add(throwGui, 'temperature', ['ambient', 'frozen'])
    .name('Throw temp')
    .onChange((v: string) => {
      throwSelection.temperature = v as ThrowObjectSelection['temperature'];
    });

  const debugFolder = gui.addFolder('Debug');

  // Rigid-body tunables (03-01 + 03-02 coupling knobs).
  debugFolder.add(rigid.throwSpeedClamp, 'value', 10, 150, 1).name('throwSpeedClamp');
  debugFolder.add(rigid.restitution, 'value', 0, 1, 0.01).name('restitution');
  debugFolder.add(rigid.kBodyDrag, 'value', 0, 5, 0.05).name('kBodyDrag');
  debugFolder.add(rigid.kBodyHeatRate, 'value', 0, 5, 0.05).name('kBodyHeatRate');
  debugFolder.add(rigid.oilSurfaceY, 'value', 0, 0.5, 0.001).name('oilSurfaceY');
  debugFolder.add(rigid.pushStiffness, 'value', 0, 60, 1).name('pushStiffness');
  debugFolder.add(rigid.couplingDensityFloor, 'value', 0, 4, 0.1).name('couplingDensityFloor');

  // Aim-mapping feel (research Open Question 2) — untuned starting points;
  // orchestrator tunes live in UAT and records finals.
  debugFolder.add(throwFeel, 'k', 10, 200, 1).name('throwK');
  debugFolder.add(throwFeel, 'thetaDeg', 0, 90, 1).name('throwTheta°');
  debugFolder.add(throwFeel, 'originHeight', 0.4, 1.0, 0.01).name('throwOriginY');

  debugFolder
    .add(surface.fluidSurface.spriteRadiusUniform, 'value', 0.002, 0.02, 0.0005)
    .name('spriteRadius');
  // Narrow-range filter coupling knobs (research Open Question 2): the
  // thresholds are expressed in particle radii, so they track spriteRadius.
  debugFolder
    .add(surface.fluidSurface.depthThresholdRatioUniform, 'value', 1, 20, 0.5)
    .name('depthThreshold (xR)');
  debugFolder
    .add(surface.fluidSurface.muRatioUniform, 'value', 0, 6, 0.1)
    .name('mu (xR)');
  debugFolder
    .add(surface.fluidSurface, 'blurFilterSize', 1, 30, 1)
    .name('blurFilterSize');
  const ssf = { scale: surface.fluidSurface.ssfScale };
  debugFolder
    .add(ssf, 'scale', 0.25, 2, 0.05)
    .name('ssfScale')
    .onChange((s: number) => surface.fluidSurface.setScale(s));
  // Golden-oil look knobs (research A6 — artistic, verified visually).
  debugFolder
    .add(surface.fluidSurface.absorptionDensityUniform, 'value', 0, 5, 0.05)
    .name('absorptionDensity');
  debugFolder
    .add(surface.fluidSurface.refractionStrengthUniform, 'value', 0, 0.5, 0.005)
    .name('refractionStrength');

  debugFolder.add(velocityView, 'visible').name('Velocity field');
  debugFolder.add(tempSliceView, 'visible').name('Temperature slice');
  debugFolder.add(cflFactorUniform, 'value', 0.1, 1, 0.05).name('cflFactor');

  // HEAT-05: particle heatmap toggle — writes the color-mode uniform, never
  // rebuilds the material.
  const colors = { mode: 'velocity' };
  debugFolder
    .add(colors, 'mode', ['velocity', 'temperature'])
    .name('Particle colors')
    .onChange((m: string) => {
      particleColorModeUniform.value = m === 'temperature' ? 1 : 0;
    });

  // Thermal tunables (PITFALLS #15 manifest discipline: every non-physical
  // constant a knob). alpha capped at 10 = the alpha·dt ≤ 1/6 stability bound.
  debugFolder.add(thermal.buoyancy, 'value', 0, 100, 1).name('buoyancy');
  debugFolder.add(thermal.kHeat, 'value', 0, 10, 0.1).name('kHeat');
  debugFolder.add(thermal.kCool, 'value', 0, 10, 0.1).name('kCool');
  debugFolder.add(thermal.alpha, 'value', 0, 10, 0.1).name('alpha');
  debugFolder.add(thermal.tempPicBlend, 'value', 0, 1, 0.01).name('tempPicBlend');
  debugFolder.add(thermal.muHot, 'value', 0, 0.5, 0.005).name('muHot');
  debugFolder.add(thermal.viscosityColdRatio, 'value', 1, 40, 1).name('viscosityColdRatio');
  debugFolder.add(thermal.muMax, 'value', 0, 2, 0.05).name('muMax');

  // Bubbles (plan 04-01/04-02) — Debug only. No user-facing bubbling dial (D-01).
  // riseSpeed max 24 = tunneling bound (Pitfall 3): above that a bubble
  // moves >0.4 cell/step and can skip the free-surface pop band.
  const bubblesFolder = debugFolder.addFolder('Bubbles');
  bubblesFolder.add(bubbles.emissionRate, 'value', 0, 5, 0.05).name('emissionRate');
  bubblesFolder.add(bubbles.tBoil, 'value', 0, 1, 0.001).name('tBoil');
  bubblesFolder.add(bubbles.bubbleRadius, 'value', 0.001, 0.03, 0.0005).name('bubbleRadius');
  bubblesFolder.add(bubbles.bubbleLife, 'value', 0.5, 5, 0.1).name('bubbleLife');
  bubblesFolder.add(bubbles.riseSpeed, 'value', 0, 24, 0.5).name('riseSpeed');
  bubblesFolder
    .add(bubbles.moisturePerBubble, 'value', 0.0001, 0.01, 0.0001)
    .name('moisturePerBubble');
  // Micro-bubble shimmer (BUBL-01) — structural cap is MICRO_POOL, not these.
  bubblesFolder.add(bubbles.microRate, 'value', 0, 0.5, 0.005).name('microRate');
  bubblesFolder
    .add(bubbles.microTempThreshold, 'value', 0, 1, 0.001)
    .name('microTempThreshold');

  // SIM-03 diagnostics mirror — read-only, fed by the ~2/s GPU readback.
  const diagnostics = {
    maxV: 0,
    nanCount: 0,
    comHeight: 0,
    meanT: 0,
    maxBodyV: 0,
    subRatio: 0,
    bubbleCount: 0,
  };
  debugFolder.add(diagnostics, 'maxV').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'nanCount').listen().disable();
  debugFolder.add(diagnostics, 'comHeight').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'meanT').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'maxBodyV').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'subRatio').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'bubbleCount').listen().disable();
  debugFolder.close();

  const dispose = (): void => {
    gui.destroy();
    stats.dom.remove();
  };

  return { gui, stats, readouts, diagnostics, debugFolder, dispose };
}
