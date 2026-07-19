import GUI from 'lil-gui';
import Stats from 'stats-gl';
import type * as THREE from 'three/webgpu';
import type { TimeControl } from '../controls/timeControl';
import { MAX_PARTICLES, MIN_PARTICLES } from '../sim/mlsMpmSimulator';

export interface PanelOptions {
  renderer: THREE.WebGPURenderer;
  timeControl: TimeControl;
  /** Awaits renderer.computeAsync(initKernel) via TimeControl.reset (SIM-04). */
  reset: () => Promise<void>;
  /** CFL clamp factor uniform from the simulator (debug tunable). */
  cflFactorUniform: { value: number };
  /** Device has 'timestamp-query': sim ms comes from GPU timestamps; otherwise
   * the frame loop feeds CPU timing and the readout is labeled honestly. */
  hasTimestampQuery: boolean;
  initialParticleCount: number;
  /** Applies the new count to sim + views and respawns (main.ts wiring). */
  setParticleCount: (n: number) => void;
  /** Velocity-arrow debug view (REND-03); toggled via its `visible` flag. */
  velocityView: THREE.Object3D;
}

export interface Panel {
  gui: GUI;
  /** stats-gl HUD (FPS/CPU/GPU/CPT panels). Call stats.update() each frame. */
  stats: Stats;
  /** Live readouts mutated by the frame loop; lil-gui listens. */
  readouts: { simMs: number; particles: number };
  /** Diagnostics mirror (Debug folder read-only fields) fed by the throttled
   * GPU readback in main.ts. */
  diagnostics: { maxV: number; nanCount: number; comHeight: number };
  /** Debug folder — later tasks add toggles/readouts here. */
  debugFolder: GUI;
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
  hasTimestampQuery,
  initialParticleCount,
  setParticleCount,
  velocityView,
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

  gui.add(readouts, 'particles').name('particles').listen().disable();
  gui
    .add(readouts, 'simMs')
    .name(hasTimestampQuery ? 'sim ms' : 'sim ms (CPU)')
    .decimals(3)
    .listen()
    .disable();

  const debugFolder = gui.addFolder('Debug');
  debugFolder.add(velocityView, 'visible').name('Velocity field');
  debugFolder.add(cflFactorUniform, 'value', 0.1, 1, 0.05).name('cflFactor');

  // SIM-03 diagnostics mirror — read-only, fed by the ~2/s GPU readback.
  const diagnostics = { maxV: 0, nanCount: 0, comHeight: 0 };
  debugFolder.add(diagnostics, 'maxV').decimals(4).listen().disable();
  debugFolder.add(diagnostics, 'nanCount').listen().disable();
  debugFolder.add(diagnostics, 'comHeight').decimals(4).listen().disable();
  debugFolder.close();

  return { gui, stats, readouts, diagnostics, debugFolder };
}
