import * as THREE from 'three/webgpu';

/** Fixed simulation timestep in seconds (SIM-03). */
export const DT = 1 / 60;

/** Hard cap on catch-up steps per frame — a hitch becomes brief slow-motion. */
const MAX_STEPS_PER_FRAME = 2;

/** Never feed more than this much wall-clock time into the accumulator. */
const MAX_FRAME_DELTA = 0.1;

/**
 * Fixed-timestep controller (research Pattern 3, replaces the frame-tied dt of
 * both reference implementations — research Anti-Pattern 1 / Pitfall 1).
 *
 * Per frame it grants at most MAX_STEPS_PER_FRAME fixed steps of DT, each run
 * at effective dt = DT * timeScale, then drops any remaining backlog. Combined
 * with Timer.connect(document) (Page Visibility API — no giant delta after a
 * backgrounded tab) a frame hitch can only ever slow the sim down briefly,
 * never explode it.
 */
export class TimeControl {
  /** Pause gate: no sim steps are granted while true (SIM-04). */
  paused = false;

  /** Slow-motion factor in [0.05, 1] (SIM-05). Smaller dt is strictly MORE
   * stable, so slow-mo can never destabilize; >1 is disallowed this phase. */
  timeScale = 1;

  private readonly timer = new THREE.Timer();
  private accumulator = 0;
  private singleStepQueued = false;

  constructor() {
    // Page Visibility API hookup — verified r185 Timer API.
    this.timer.connect(document);
  }

  /** Queue exactly one fixed step at DT. Only acts while paused (SIM-05);
   * while running it is a no-op. */
  requestStep(): void {
    if (this.paused) this.singleStepQueued = true;
  }

  /**
   * SIM-04: restore the deterministic clean-oil state by re-running the GPU
   * init kernel — zero CPU upload (research Pattern 4). Works both paused and
   * running.
   */
  async reset(renderer: THREE.WebGPURenderer, initKernel: THREE.ComputeNode): Promise<void> {
    this.accumulator = 0;
    this.singleStepQueued = false;
    await renderer.computeAsync(initKernel);
  }

  /**
   * Advance the clock and invoke `stepFn` once per granted fixed step.
   * The caller (main.ts) owns the actual kernel dispatches.
   */
  update(stepFn: (dt: number) => void): void {
    this.timer.update();
    const delta = this.timer.getDelta();
    if (this.paused) {
      // Frozen exactly: zero compute dispatches unless a single step is queued.
      if (this.singleStepQueued) {
        this.singleStepQueued = false;
        stepFn(DT);
      }
      return;
    }

    this.accumulator += Math.min(delta, MAX_FRAME_DELTA);
    let steps = 0;
    while (this.accumulator >= DT && steps < MAX_STEPS_PER_FRAME) {
      this.accumulator -= DT;
      steps++;
      stepFn(DT * this.timeScale);
    }
    // Drop backlog beyond one step — hitch becomes slow-mo, never explosion.
    if (this.accumulator > DT) this.accumulator = 0;
  }
}
