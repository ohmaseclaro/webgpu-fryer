import GUI from 'lil-gui';
import type { TimeControl } from '../controls/timeControl';

export interface PanelOptions {
  timeControl: TimeControl;
  /** Awaits renderer.computeAsync(initKernel) via TimeControl.reset (SIM-04). */
  reset: () => Promise<void>;
  /** CFL clamp factor uniform from the simulator (debug tunable). */
  cflFactorUniform: { value: number };
}

/**
 * lil-gui panel — the single GUI owner for the phase. GUI controls mutate
 * TimeControl state which the animation loop reads each frame.
 */
export function createPanel({ timeControl, reset, cflFactorUniform }: PanelOptions): GUI {
  const gui = new GUI({ title: 'Fritadeira' });

  gui.add(timeControl, 'paused').name('Pause');
  // Slow-mo only: smaller dt is strictly more stable; >1 disallowed this phase.
  gui.add(timeControl, 'timeScale', 0.05, 1, 0.01).name('Time scale');
  gui.add({ step: () => timeControl.requestStep() }, 'step').name('Step');
  gui.add({ reset: () => void reset() }, 'reset').name('Reset');

  const debug = gui.addFolder('Debug');
  debug.add(cflFactorUniform, 'value', 0.1, 1, 0.05).name('cflFactor');
  debug.close();

  return gui;
}
