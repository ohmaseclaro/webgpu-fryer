import GUI from 'lil-gui';
import Stats from 'stats-gl';
import type * as THREE from 'three/webgpu';
import type { TimeControl } from '../controls/timeControl';
import type {
  ThrowFeelKnobs,
  ThrowObjectSelection,
} from '../controls/throwControl';
import {
  CUSTOM_LABEL,
  PRESETS,
  cloneSpec,
  createDefaultCustomSpec,
  findPreset,
  type ObjectSpec,
  type ShapeType,
} from '../objects/presets';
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
  /** Thermal tunables (Debug → Thermal) — every non-physical constant a knob. */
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
  /**
   * Spawn an ObjectSpec at rest above the basin (Drop selected / Drop custom).
   * Caller spreads the spec into spawnBody (moisture + temperature included).
   */
  dropSpec: (spec: ObjectSpec) => void;
  /**
   * Throw-object selection (plan 04-03) — Shift-drag release spawns
   * selection.active. Shared mutable state with throwControl.
   */
  throwSelection: ThrowObjectSelection;
  /**
   * Aim-mapping feel knobs (research Open Question 2) — untuned starts;
   * tune live in UAT, record finals. Shared with throwControl.
   */
  throwFeel: ThrowFeelKnobs;
  /** Rigid tunables (Debug → Rigid). */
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
  /** Bubble tunables (plan 04-01/04-02) — Debug → Bubbles only. Per D-01 there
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
  /** REND-02 render-mode toggle + SSF tuning knobs (Debug → Surface). */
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
  /** Diagnostics mirror (Debug → Diagnostics) fed by the throttled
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
 * Sync throwSelection.active from the Objects dropdown source.
 * Presets are cloned so PRESETS stays immutable; Custom shares the builder.
 */
function applyThrowSource(
  throwSelection: ThrowObjectSelection,
  source: string,
  customSpec: ObjectSpec,
): void {
  if (source === CUSTOM_LABEL) {
    throwSelection.active = customSpec;
    return;
  }
  const preset = findPreset(source);
  if (preset) {
    throwSelection.active = cloneSpec(preset);
  }
}

/**
 * lil-gui panel + stats-gl HUD — the single GUI owner for the phase (UI-03).
 * Two-tier curation (UI-02): physical fryer controls at top level; every
 * solver internal lives in the collapsed Debug folder with sub-folders.
 * GUI folders/controllers are torn down by gui.destroy() in dispose().
 */
export function createPanel({
  renderer,
  timeControl,
  reset,
  cflFactorUniform,
  heaterTempUniform,
  thermal,
  particleColorModeUniform,
  dropSpec,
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

  // ── Physical tier (UI-02): fryer-recognizable controls only ──────────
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

  // REND-02: live surface/particle toggle — physical tier (how the oil LOOKS).
  const renderMode = { mode: surface.initialMode };
  gui
    .add(renderMode, 'mode', ['surface', 'particles'])
    .name('Render mode')
    .onChange((m: 'surface' | 'particles') => surface.setMode(m));

  const readouts = { simMs: 0, particles: initialParticleCount };
  gui.add(readouts, 'particles').name('particles').listen().disable();
  gui
    .add(readouts, 'simMs')
    .name(hasTimestampQuery ? 'sim ms' : 'sim ms (CPU)')
    .decimals(3)
    .listen()
    .disable();

  // ── Objects: preset dropdown + custom builder (OBJ-03 / OBJ-04) ────────
  const objectsFolder = gui.addFolder('Objects');

  const customSpec = createDefaultCustomSpec();
  const presetLabels = PRESETS.map((p) => p.label);
  const objectGui = {
    source: PRESETS[0]!.label,
  };
  // Seed throw selection from the default preset.
  applyThrowSource(throwSelection, objectGui.source, customSpec);

  objectsFolder
    .add(objectGui, 'source', [...presetLabels, CUSTOM_LABEL])
    .name('Object')
    .onChange((label: string) => {
      applyThrowSource(throwSelection, label, customSpec);
    });

  objectsFolder
    .add(
      {
        drop: () => {
          applyThrowSource(throwSelection, objectGui.source, customSpec);
          dropSpec(cloneSpec(throwSelection.active));
        },
      },
      'drop',
    )
    .name('Drop selected');

  // Custom builder — same ObjectSpec behind sliders (OBJ-04). min > 0 on
  // size/density prevents degenerate mass/inertia (threat T-04-10).
  const customFolder = objectsFolder.addFolder('Custom object');
  const customGui = {
    shape: 'sphere' as string,
    sizeX: customSpec.size.x,
    sizeY: customSpec.size.y,
    sizeZ: customSpec.size.z,
    relDensity: customSpec.relDensity,
    moisture: customSpec.moisture,
    temperature: customSpec.temperature,
  };

  const syncCustomFromGui = (): void => {
    customSpec.shapeType = (customGui.shape === 'box' ? 1 : 0) as ShapeType;
    customSpec.size.set(customGui.sizeX, customGui.sizeY, customGui.sizeZ);
    customSpec.relDensity = customGui.relDensity;
    customSpec.moisture = customGui.moisture;
    customSpec.temperature = customGui.temperature;
    // Selecting Custom (or editing while Custom is selected) drives throw.
    if (objectGui.source === CUSTOM_LABEL) {
      throwSelection.active = customSpec;
    }
  };

  customFolder
    .add(customGui, 'shape', ['sphere', 'box'])
    .name('Shape')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'sizeX', 0.5, 6, 0.1)
    .name('Size X (cells)')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'sizeY', 0.5, 6, 0.1)
    .name('Size Y (cells)')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'sizeZ', 0.5, 6, 0.1)
    .name('Size Z (cells)')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'relDensity', 0.1, 5, 0.05)
    .name('Density (ρ/ρ_oil)')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'moisture', 0, 1, 0.01)
    .name('Moisture')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(customGui, 'temperature', 0, 1, 0.01)
    .name('Temperature')
    .onChange(() => {
      syncCustomFromGui();
    });
  customFolder
    .add(
      {
        dropCustom: () => {
          syncCustomFromGui();
          objectGui.source = CUSTOM_LABEL;
          throwSelection.active = customSpec;
          dropSpec(cloneSpec(customSpec));
        },
      },
      'dropCustom',
    )
    .name('Drop custom');

  // ── Debug tier (collapsed): solver internals only (UI-02) ────────────
  const debugFolder = gui.addFolder('Debug');

  // Particle count + CFL first — primary perf levers, still Debug-only.
  const params = { particleCount: initialParticleCount };
  debugFolder
    .add(params, 'particleCount', MIN_PARTICLES, MAX_PARTICLES, 4096)
    .name('Particle count')
    .onChange((n: number) => {
      setParticleCount(n);
      readouts.particles = n;
    });
  debugFolder.add(cflFactorUniform, 'value', 0.1, 1, 0.05).name('cflFactor');

  const thermalFolder = debugFolder.addFolder('Thermal');
  thermalFolder.add(thermal.buoyancy, 'value', 0, 100, 1).name('buoyancy');
  thermalFolder.add(thermal.kHeat, 'value', 0, 10, 0.1).name('kHeat');
  thermalFolder.add(thermal.kCool, 'value', 0, 10, 0.1).name('kCool');
  // alpha capped at 10 = the alpha·dt ≤ 1/6 stability bound.
  thermalFolder.add(thermal.alpha, 'value', 0, 10, 0.1).name('alpha');
  thermalFolder.add(thermal.tempPicBlend, 'value', 0, 1, 0.01).name('tempPicBlend');
  thermalFolder.add(thermal.muHot, 'value', 0, 0.5, 0.005).name('muHot');
  thermalFolder
    .add(thermal.viscosityColdRatio, 'value', 1, 40, 1)
    .name('viscosityColdRatio');
  thermalFolder.add(thermal.muMax, 'value', 0, 2, 0.05).name('muMax');

  const rigidFolder = debugFolder.addFolder('Rigid');
  rigidFolder.add(rigid.throwSpeedClamp, 'value', 10, 150, 1).name('throwSpeedClamp');
  rigidFolder.add(rigid.restitution, 'value', 0, 1, 0.01).name('restitution');
  rigidFolder.add(rigid.kBodyDrag, 'value', 0, 5, 0.05).name('kBodyDrag');
  rigidFolder.add(rigid.kBodyHeatRate, 'value', 0, 5, 0.05).name('kBodyHeatRate');
  rigidFolder.add(rigid.oilSurfaceY, 'value', 0, 0.5, 0.001).name('oilSurfaceY');
  rigidFolder.add(rigid.pushStiffness, 'value', 0, 60, 1).name('pushStiffness');
  rigidFolder
    .add(rigid.couplingDensityFloor, 'value', 0, 4, 0.1)
    .name('couplingDensityFloor');
  // Aim-mapping feel (research Open Question 2) — untuned starting points.
  rigidFolder.add(throwFeel, 'k', 10, 200, 1).name('throwK');
  rigidFolder.add(throwFeel, 'thetaDeg', 0, 90, 1).name('throwTheta°');
  rigidFolder.add(throwFeel, 'originHeight', 0.4, 1.0, 0.01).name('throwOriginY');

  const surfaceFolder = debugFolder.addFolder('Surface');
  surfaceFolder
    .add(surface.fluidSurface.spriteRadiusUniform, 'value', 0.002, 0.02, 0.0005)
    .name('spriteRadius');
  surfaceFolder
    .add(surface.fluidSurface.depthThresholdRatioUniform, 'value', 1, 20, 0.5)
    .name('depthThreshold (xR)');
  surfaceFolder
    .add(surface.fluidSurface.muRatioUniform, 'value', 0, 6, 0.1)
    .name('mu (xR)');
  surfaceFolder
    .add(surface.fluidSurface, 'blurFilterSize', 1, 30, 1)
    .name('blurFilterSize');
  const ssf = { scale: surface.fluidSurface.ssfScale };
  surfaceFolder
    .add(ssf, 'scale', 0.25, 2, 0.05)
    .name('ssfScale')
    .onChange((s: number) => surface.fluidSurface.setScale(s));
  surfaceFolder
    .add(surface.fluidSurface.absorptionDensityUniform, 'value', 0, 5, 0.05)
    .name('absorptionDensity');
  surfaceFolder
    .add(surface.fluidSurface.refractionStrengthUniform, 'value', 0, 0.5, 0.005)
    .name('refractionStrength');

  // Bubbles — Debug only. No user-facing bubbling dial (D-01).
  // riseSpeed max 24 = tunneling bound (Pitfall 3).
  const bubblesFolder = debugFolder.addFolder('Bubbles');
  bubblesFolder.add(bubbles.emissionRate, 'value', 0, 5, 0.05).name('emissionRate');
  bubblesFolder.add(bubbles.tBoil, 'value', 0, 1, 0.001).name('tBoil');
  bubblesFolder
    .add(bubbles.bubbleRadius, 'value', 0.001, 0.03, 0.0005)
    .name('bubbleRadius');
  bubblesFolder.add(bubbles.bubbleLife, 'value', 0.5, 5, 0.1).name('bubbleLife');
  bubblesFolder.add(bubbles.riseSpeed, 'value', 0, 24, 0.5).name('riseSpeed');
  bubblesFolder
    .add(bubbles.moisturePerBubble, 'value', 0.0001, 0.01, 0.0001)
    .name('moisturePerBubble');
  bubblesFolder.add(bubbles.microRate, 'value', 0, 0.5, 0.005).name('microRate');
  bubblesFolder
    .add(bubbles.microTempThreshold, 'value', 0, 1, 0.001)
    .name('microTempThreshold');

  const diagnosticsFolder = debugFolder.addFolder('Diagnostics');
  diagnosticsFolder.add(velocityView, 'visible').name('Velocity field');
  diagnosticsFolder.add(tempSliceView, 'visible').name('Temperature slice');
  const colors = { mode: 'velocity' };
  diagnosticsFolder
    .add(colors, 'mode', ['velocity', 'temperature'])
    .name('Particle colors')
    .onChange((m: string) => {
      particleColorModeUniform.value = m === 'temperature' ? 1 : 0;
    });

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
  diagnosticsFolder.add(diagnostics, 'maxV').decimals(4).listen().disable();
  diagnosticsFolder.add(diagnostics, 'nanCount').listen().disable();
  diagnosticsFolder.add(diagnostics, 'comHeight').decimals(4).listen().disable();
  diagnosticsFolder.add(diagnostics, 'meanT').decimals(4).listen().disable();
  diagnosticsFolder.add(diagnostics, 'maxBodyV').decimals(4).listen().disable();
  diagnosticsFolder.add(diagnostics, 'subRatio').decimals(4).listen().disable();
  diagnosticsFolder.add(diagnostics, 'bubbleCount').listen().disable();

  debugFolder.close();

  const dispose = (): void => {
    // gui.destroy() tears down every folder/controller (Objects, Custom,
    // Debug + Thermal/Rigid/Surface/Bubbles/Diagnostics) in one shot.
    gui.destroy();
    stats.dom.remove();
  };

  return { gui, stats, readouts, diagnostics, debugFolder, dispose };
}
