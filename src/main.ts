import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import WebGPU from 'three/addons/capabilities/WebGPU.js';
import { DT, TimeControl } from './controls/timeControl';
import {
  createThrowControl,
  type ThrowFeelKnobs,
  type ThrowObjectSelection,
} from './controls/throwControl';
import { createBasin } from './render/basin';
import { createBodyView } from './render/bodyView';
import { createBubbleView } from './render/bubbleView';
import { FluidSurface } from './render/fluidSurface';
import { createParticleView } from './render/particleView';
import { createTempSliceView } from './render/tempSliceView';
import { createVelocityView } from './render/velocityView';
import { GRID_SIZE, MlsMpmSimulator } from './sim/mlsMpmSimulator';
import { createPanel } from './ui/panel';

// Sim domain is normalized [0,1]^3; the basin center sits at ~(0.5, 0.3, 0.5).
const BASIN_CENTER = new THREE.Vector3(0.5, 0.3, 0.5);

// --- Resilience constants (viewport / frame-error / device-loss recovery) ---
/** Minimum CSS pixel size passed to setSize / fluidSurface.resize — never 0. */
const VIEWPORT_MIN = 1;
/** Safe size used when booting against a degenerate (0×0) pane so WebGPU
 * never initializes empty textures (D1). Real dimensions replace this via
 * ResizeObserver once the layout becomes valid. */
const BOOT_FALLBACK_W = 640;
const BOOT_FALLBACK_H = 360;
/** Projection-matrix aspect when height is unusable — never NaN (D2). */
const ASPECT_FALLBACK = 16 / 9;
/** Consecutive frame-body throws before escalating to full recovery (D5). */
const FRAME_ERROR_ESCALATE_AFTER = 10;
/** Minimum gap between identical frame-error console logs (ms). */
const FRAME_ERROR_LOG_INTERVAL_MS = 2000;
/** Bounded exponential backoff between recovery attempts (D6): 250→500→1s→2s→4s,
 * then capped. Retries forever — never give up. */
const RECOVERY_BACKOFF_START_MS = 250;
const RECOVERY_BACKOFF_CAP_MS = 8000;
/** D9 (watchdog): layout poll independent of the rendering lifecycle.
 * 500ms is low enough to self-heal within ~1s of a missed RO/resize, and
 * matches the ~1/sec clamp browsers already apply to backgrounded timers —
 * no benefit to polling faster in the throttled panes this exists for. */
const VIEWPORT_WATCHDOG_MS = 500;
/** D9 (watchdog): consecutive dirty ticks with no frame consuming pendingResize
 * before the watchdog applies the viewport itself (rAF fully suspended). */
const VIEWPORT_WATCHDOG_FORCE_AFTER = 3;

function showOverlay(title: string, detail?: HTMLElement | string): void {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  const heading = document.createElement('h1');
  heading.textContent = title;
  overlay.appendChild(heading);
  if (detail instanceof HTMLElement) {
    overlay.appendChild(detail);
  } else if (detail) {
    const p = document.createElement('p');
    p.textContent = detail;
    overlay.appendChild(p);
  }
  document.body.appendChild(overlay);
}

/** Non-blocking status toast — self-cleared on successful re-boot (D6). */
function showStatusBanner(message: string): HTMLElement {
  let el = document.querySelector('.status-banner') as HTMLElement | null;
  if (!el) {
    el = document.createElement('div');
    el.className = 'status-banner';
    document.body.appendChild(el);
  }
  el.textContent = message;
  return el;
}

function clearStatusBanner(): void {
  document.querySelector('.status-banner')?.remove();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Single clamped viewport authority (D1/D2/D3). Reads the layout viewport
 * (documentElement, then window.inner*) — NOT the canvas client box, because
 * renderer.setSize stamps CSS width/height onto the canvas and that would be
 * circular (a 640×360 boot fallback would forever mask a later real size).
 * Optional `host` (body / parent) is preferred when it reports a positive box
 * (embedded panes / flex hosts that are not the full window).
 * `valid` is false when either dimension is < 1 or non-finite.
 */
function readViewport(host?: HTMLElement | null): {
  w: number;
  h: number;
  valid: boolean;
} {
  let rawW = 0;
  let rawH = 0;
  if (host) {
    rawW = host.clientWidth;
    rawH = host.clientHeight;
  }
  if (!(rawW >= 1 && rawH >= 1)) {
    rawW = document.documentElement.clientWidth || window.innerWidth || 0;
    rawH = document.documentElement.clientHeight || window.innerHeight || 0;
  }
  const valid =
    Number.isFinite(rawW) && Number.isFinite(rawH) && rawW >= 1 && rawH >= 1;
  if (!valid) {
    return { w: VIEWPORT_MIN, h: VIEWPORT_MIN, valid: false };
  }
  return {
    w: Math.max(VIEWPORT_MIN, Math.floor(rawW)),
    h: Math.max(VIEWPORT_MIN, Math.floor(rawH)),
    valid: true,
  };
}

function aspectFor(w: number, h: number): number {
  if (!(h >= 1) || !(w >= 1) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return ASPECT_FALLBACK;
  }
  return w / h;
}

interface Session {
  /** Tear down GPU + DOM + observers. Idempotent. */
  dispose: () => void;
  /** Settles when the context is dead and a re-boot is required. */
  fatal: Promise<string>;
}

/**
 * Build one full simulation session. Never calls renderer.init() against 0×0:
 * degenerate viewports boot at BOOT_FALLBACK_* then resize up when valid (D1).
 * main.ts remains the sole renderer.compute / renderer.render caller.
 */
async function boot(): Promise<Session> {
  let fatalFired = false;
  let disposed = false;
  let resolveFatal!: (reason: string) => void;
  const fatal = new Promise<string>((resolve) => {
    resolveFatal = resolve;
  });

  const signalFatal = (reason: string): void => {
    if (disposed || fatalFired) return;
    fatalFired = true;
    console.warn(`[resilience] fatal: ${reason} — scheduling recovery`);
    resolveFatal(reason);
  };

  // Prefer live layout; fall back to a safe non-zero size so init is valid.
  const bootVp = readViewport(document.body);
  const initW = bootVp.valid ? bootVp.w : BOOT_FALLBACK_W;
  const initH = bootVp.valid ? bootVp.h : BOOT_FALLBACK_H;

  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    trackTimestamp: true,
    requiredLimits: { maxStorageBuffersInVertexStage: 1 },
  });
  renderer.setPixelRatio(window.devicePixelRatio);
  // Clamped — never 0×0 into WebGPU (D1).
  renderer.setSize(initW, initH);
  await renderer.init();
  document.body.appendChild(renderer.domElement);

  const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
  if (device) {
    // D6: device loss → automatic recovery (sleep/wake, driver reset, reclaim).
    void device.lost.then((info) => {
      console.error(`GPU device lost (${info.reason}): ${info.message}`);
      signalFatal(`device-lost:${info.reason}`);
    });
    // D7: poisoned pipelines surface here; escalate to full rebuild.
    device.onuncapturederror = (event: GPUUncapturedErrorEvent) => {
      console.error('[resilience] uncaptured GPU error:', event.error);
      signalFatal('uncapturederror');
    };
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14161a);

  const camera = new THREE.PerspectiveCamera(
    40,
    aspectFor(initW, initH),
    0.01,
    10,
  );
  camera.position.set(1.9, 1.4, 2.1);

  // UI-01: bounded orbit — no pan, zoom clamped, can never look up from under the floor.
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(BASIN_CENTER);
  controls.minDistance = 1;
  controls.maxDistance = 3;
  controls.maxPolarAngle = Math.PI * 0.4;
  controls.enablePan = false;
  controls.update();

  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
  scene.add(new THREE.HemisphereLight(0xbdc7d4, 0x3a3126, 0.8));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(2.5, 4, 1.5);
  scene.add(sun);

  scene.add(createBasin());

  const sim = new MlsMpmSimulator();
  await sim.init(renderer); // deterministic GPU init pass (after renderer.init())
  const particleView = createParticleView(sim);
  scene.add(particleView.points);

  // Rigid bodies (plan 03-01): instanced mesh reading the GPU body buffer.
  // Lives in the MAIN scene, so it renders in BOTH modes with no per-frame
  // update — particle mode draws the scene directly, surface mode draws it
  // into sceneRT, which gives submerged bodies refraction/occlusion for free.
  const bodyView = createBodyView(sim);
  scene.add(bodyView);

  // Plan 04-01: vapor bubbles — MAIN scene so fluidSurface.render draws them
  // into sceneRT and the composite refracts + Beer-Lambert-absorbs them for
  // free (zero SSF changes). Also means dispose's scene.traverse frees the
  // geometry/material with no new dispose code (Pattern 9).
  const bubbleView = createBubbleView(sim);
  scene.add(bubbleView);
  bubbleView.visible = false; // revealed by grace timer when emission is possible
  // Grace timer for zero-cost idle (Pattern 6): no GPU readback. When
  // emission is possible, keep advecting for at least one max bubble life
  // so in-flight bubbles finish rising/popping.
  let bubblesLiveUntil = 0;

  // REND-03: velocity-arrow debug view (default hidden, Debug folder toggle).
  const velocityView = createVelocityView(sim);
  scene.add(velocityView);

  // HEAT-05: grid-temperature slice heatmap (default hidden, Debug toggle).
  const tempSliceView = createTempSliceView(sim);
  scene.add(tempSliceView);

  // REND-01: environment for oil reflections — RoomEnvironment PMREM
  // (zero-asset). On failure (research A7) fall back to the composite's
  // procedural gradient by passing null.
  let envTexture: THREE.Texture | null = null;
  try {
    const pmremGen = new THREE.PMREMGenerator(renderer);
    envTexture = pmremGen.fromScene(new RoomEnvironment()).texture;
    pmremGen.dispose();
  } catch (err) {
    console.warn('RoomEnvironment PMREM failed — gradient env fallback', err);
  }

  // REND-01/REND-02: screen-space fluid surface. The mode toggle is a
  // frame-loop BRANCH (research Pattern 6): particle mode renders the scene
  // straight to screen and encodes ZERO SSF passes.
  const fluidSurface = new FluidSurface(sim, envTexture);
  fluidSurface.resize(initW, initH);
  type RenderMode = 'surface' | 'particles';
  const renderMode = { mode: 'surface' as RenderMode };
  const setRenderMode = (m: RenderMode): void => {
    renderMode.mode = m;
    // In surface mode the raw points never render; SSF owns the fluid look.
    particleView.points.visible = m === 'particles';
  };
  setRenderMode(renderMode.mode);

  // SIM-03: fixed-timestep controller — hitches become brief slow-motion.
  const timeControl = new TimeControl();

  // Pitfall 6: Safari may lack timestamp-query — honest CPU-timing fallback.
  const hasTimestampQuery = renderer.hasFeature('timestamp-query');

  // Reset = fluid respawn + body clear + bubble clear (plan 03-01 / 04-01):
  // compose the extra dispatches AROUND TimeControl.reset — its signature
  // (one ComputeNode) stays untouched. BOTH reset call sites (panel Reset
  // button and the particle-count respawn below) go through this, so stale
  // bodies/bubbles never survive into fresh oil (research Pitfall 5).
  const resetAll = async (): Promise<void> => {
    await timeControl.reset(renderer, sim.initKernel);
    await sim.clearBodies(renderer);
    await sim.clearBubbles(renderer);
    bubblesLiveUntil = 0;
    bubbleView.visible = false;
  };

  // SIM-02 machinery: apply a runtime count to sim + view, then respawn so the
  // new count starts from the deterministic lattice (restDensity already
  // corrected inside setParticleCount — oil level stays put).
  const applyParticleCount = (n: number): void => {
    sim.setParticleCount(n);
    (particleView.points.geometry as THREE.InstancedBufferGeometry).instanceCount =
      sim.numParticles;
    fluidSurface.setParticleCount(sim.numParticles);
    void resetAll();
  };

  // OBJ drop helper (plan 03-01): sphere of radius 3 grid cells released at
  // rest from the basin center, above the oil. relDensity is the GUI dial.
  const dropBody = (relDensity: number, temperature = 0): void => {
    sim.spawnBody(renderer, {
      position: new THREE.Vector3(0.5, 0.75, 0.5),
      velocity: new THREE.Vector3(),
      shapeParams: new THREE.Vector4(3 / GRID_SIZE, 0, 0, 0),
      relDensity,
      temperature,
    });
  };

  // Plan 03-04: box with half-extents ~3.5 grid cells (normalized /64) —
  // within the research ~3–4 cell band; cube so inertia is isotropic on
  // axes and tumbling still reads via off-center fluid torque.
  const BOX_HALF = 3.5 / GRID_SIZE;
  const dropBox = (relDensity: number): void => {
    sim.spawnBody(renderer, {
      position: new THREE.Vector3(0.5, 0.75, 0.5),
      velocity: new THREE.Vector3(),
      shapeType: 1,
      shapeParams: new THREE.Vector4(BOX_HALF, BOX_HALF, BOX_HALF, 0),
      relDensity,
    });
  };

  // HEAT-04 frozen-sphere preset (plan 03-03): T_body = 0 in a hot basin is
  // a strong relative cold zone (no negative T — [0,1.05] clamp untouched).
  // kBodyHeatRate = 0.05 (10× below the 0.5 default) so the cool halo /
  // descending plume persists ~10 s+ for slice-view evidence; orchestrator
  // tunes live if needed. relDensity 1.05 = slow sinker through the slice.
  const FROZEN_BODY_HEAT_RATE = 0.05;
  const dropFrozenSphere = (): void => {
    sim.kBodyHeatRateUniform.value = FROZEN_BODY_HEAT_RATE;
    dropBody(1.05, 0);
  };

  // Plan 03-05 OBJ-01: throw-object selector + feel knobs (Open Question 2 —
  // untuned starts; live UAT records finals). Shared mutable state with
  // throwControl + panel.
  const throwSelection: ThrowObjectSelection = {
    shape: 'sphere',
    relDensity: 1.0,
    temperature: 'ambient',
  };
  const throwFeel: ThrowFeelKnobs = {
    k: 90, // full-canvas-height drag → throwSpeedClamp default (untuned)
    thetaDeg: 45, // research θ ≈ 45° (untuned)
    originHeight: 0.75, // research ≈ 0.75 (untuned)
  };

  /** Spawn-on-release from Shift-drag aim (plan 03-05). Velocity already
   * clamped at the mapping; spawn helper uses selected shape/density/temp. */
  const throwBody = (origin: THREE.Vector3, velocityGu: THREE.Vector3): void => {
    const frozen = throwSelection.temperature === 'frozen';
    if (frozen) {
      sim.kBodyHeatRateUniform.value = FROZEN_BODY_HEAT_RATE;
    }
    const temperature = frozen ? 0 : sim.heaterTempUniform.value;
    if (throwSelection.shape === 'box') {
      sim.spawnBody(renderer, {
        position: origin,
        velocity: velocityGu,
        shapeType: 1,
        shapeParams: new THREE.Vector4(BOX_HALF, BOX_HALF, BOX_HALF, 0),
        relDensity: throwSelection.relDensity,
        temperature,
      });
    } else {
      sim.spawnBody(renderer, {
        position: origin,
        velocity: velocityGu,
        shapeParams: new THREE.Vector4(3 / GRID_SIZE, 0, 0, 0),
        relDensity: throwSelection.relDensity,
        temperature,
      });
    }
  };

  // UI-03 + SIM-04/SIM-05: HUD, pause / time scale / step / reset,
  // particle-count slider + readouts, debug tunables.
  const panel = createPanel({
    renderer,
    timeControl,
    reset: resetAll,
    cflFactorUniform: sim.cflFactorUniform,
    heaterTempUniform: sim.heaterTempUniform,
    thermal: {
      buoyancy: sim.buoyancyUniform,
      kHeat: sim.kHeatUniform,
      kCool: sim.kCoolUniform,
      alpha: sim.alphaUniform,
      tempPicBlend: sim.tempPicBlendUniform,
      muHot: sim.muHotUniform,
      viscosityColdRatio: sim.viscosityColdRatioUniform,
      muMax: sim.muMaxUniform,
    },
    particleColorModeUniform: particleView.colorModeUniform,
    objects: {
      dropFloater: () => dropBody(0.5),
      dropSinker: () => dropBody(3.0),
      dropFrozenSphere,
      dropBoxFloater: () => dropBox(0.5),
      dropBoxSinker: () => dropBox(3.0),
    },
    throwSelection,
    throwFeel,
    rigid: {
      throwSpeedClamp: sim.throwSpeedClampUniform,
      restitution: sim.restitutionUniform,
      kBodyDrag: sim.kBodyDragUniform,
      kBodyHeatRate: sim.kBodyHeatRateUniform,
      oilSurfaceY: sim.oilSurfaceYUniform,
      pushStiffness: sim.pushStiffnessUniform,
      couplingDensityFloor: sim.couplingDensityFloorUniform,
    },
    bubbles: {
      emissionRate: sim.emissionRateUniform,
      tBoil: sim.tBoilUniform,
      bubbleRadius: sim.bubbleRadiusUniform,
      bubbleLife: sim.bubbleLifeUniform,
      riseSpeed: sim.bubbleRiseUniform,
      moisturePerBubble: sim.moisturePerBubbleUniform,
      microRate: sim.microBubbleRateUniform,
      microTempThreshold: sim.microTempThresholdUniform,
    },
    surface: {
      initialMode: renderMode.mode,
      setMode: setRenderMode,
      fluidSurface,
    },
    hasTimestampQuery,
    initialParticleCount: sim.numParticles,
    setParticleCount: applyParticleCount,
    velocityView,
    tempSliceView,
  });

  // Plan 03-05: Shift-drag aim + preview arc. Must dispose() on device-loss
  // recovery (listeners/arc mesh would otherwise leak across re-boots).
  const throwControl = createThrowControl({
    canvas: renderer.domElement,
    camera,
    controls,
    scene,
    basinCenter: BASIN_CENTER,
    getThrowSpeedClamp: () => sim.throwSpeedClampUniform.value,
    feel: throwFeel,
    selection: throwSelection,
    onThrow: throwBody,
  });

  // --- Viewport sizing: coalesce ResizeObserver + window resize to 1/frame (D3/D8) ---
  let appliedW = initW;
  let appliedH = initH;
  let renderable = bootVp.valid; // D4: suspend while degenerate
  let pendingResize = true; // re-measure once canvas is in the DOM

  const applyViewport = (): void => {
    // Body/host size — never the canvas (setSize makes canvas size circular).
    const vp = readViewport(document.body);
    if (!vp.valid) {
      renderable = false;
      return;
    }
    renderable = true;
    if (vp.w === appliedW && vp.h === appliedH) return;
    appliedW = vp.w;
    appliedH = vp.h;
    camera.aspect = aspectFor(vp.w, vp.h);
    camera.updateProjectionMatrix();
    renderer.setSize(vp.w, vp.h);
    // Pitfall 7: every SSF render target resizes through this one entry point.
    fluidSurface.resize(vp.w, vp.h);
  };

  const markResizeDirty = (): void => {
    pendingResize = true;
  };

  const resizeObserver = new ResizeObserver(markResizeDirty);
  resizeObserver.observe(renderer.domElement);
  resizeObserver.observe(document.body);
  window.addEventListener('resize', markResizeDirty);

  // D9 (watchdog): ResizeObserver / window.resize are delivered by the
  // browser rendering lifecycle, which throttled/occluded/background panes
  // can suspend — leaving appliedW/H stale while body.client* is already
  // correct. setInterval keeps firing (clamped ~1/s in background) and only
  // sets the dirty flag; apply still goes through the coalesced frame path
  // unless rAF itself is also dead (see unservicedTicks force path below).
  let frameInFlight = false;
  let unservicedDirtyTicks = 0;
  const viewportWatchdog = window.setInterval(() => {
    const vp = readViewport(document.body);
    const sizeMismatch = vp.w !== appliedW || vp.h !== appliedH;
    const needsResume = !renderable && vp.valid;
    if (sizeMismatch || needsResume) {
      markResizeDirty();
    }

    if (!pendingResize) {
      unservicedDirtyTicks = 0;
      return;
    }

    // Frame path normally clears pendingResize; if it stays set across ticks,
    // rAF is suspended and nothing will ever consume the flag.
    unservicedDirtyTicks++;
    if (
      unservicedDirtyTicks >= VIEWPORT_WATCHDOG_FORCE_AFTER &&
      !frameInFlight
    ) {
      // Safe: no frame is executing concurrently, so mid-frame realloc is
      // impossible. Clear the flag so a later resumed frame does not double-apply.
      pendingResize = false;
      unservicedDirtyTicks = 0;
      applyViewport();
    }
  }, VIEWPORT_WATCHDOG_MS);

  if (import.meta.env.DEV) {
    // Numeric camera-bounds probe for live UAT (dev server only).
    (window as unknown as Record<string, unknown>).__uatCamera = () => ({
      distance: camera.position.distanceTo(controls.target),
      polar: controls.getPolarAngle(),
      maxPolar: controls.maxPolarAngle,
    });
    // Camera pin for deterministic UAT screenshots (stray real-mouse orbits
    // otherwise leak into CDP-driven sessions). OrbitControls clamps apply.
    (window as unknown as Record<string, unknown>).__uatCameraSet = (
      px: number,
      py: number,
      pz: number,
      tx: number,
      ty: number,
      tz: number,
    ) => {
      camera.position.set(px, py, pz);
      controls.target.set(tx, ty, tz);
      controls.update();
    };
    (window as unknown as Record<string, unknown>).__uatTime = () => ({
      paused: timeControl.paused,
      timeScale: timeControl.timeScale,
    });
    (window as unknown as Record<string, unknown>).__uatDiag = () => ({
      ...panel.diagnostics,
    });
    (window as unknown as Record<string, unknown>).__uatRenderMode = (m: RenderMode) => {
      setRenderMode(m);
      return renderMode.mode;
    };
    // Direct SSF knob access for live UAT (thickness debug view, perf-ladder
    // steps: ssfScale / thicknessDivisor / blurFilterSize etc.).
    (window as unknown as Record<string, unknown>).__uatFluidSurface = fluidSurface;
    (window as unknown as Record<string, unknown>).__uatRenderer = renderer;
    (window as unknown as Record<string, unknown>).__uatHud = () => ({
      simMs: panel.readouts.simMs,
      renderMs: lastRenderMs,
      particles: panel.readouts.particles,
      hasTimestampQuery,
      restDensity: sim.restDensityUniform.value,
      simNumParticles: sim.numParticles,
      activeBodyCount: sim.activeBodyCount,
    });
    // Deterministic body spawn probe (plan 03-01 UAT — same pattern as
    // __uatFrame): spawns via the GPU spawn kernel, before the GUI exists.
    // radius in GRID CELLS (default 3), velocity in grid-units/s.
    (window as unknown as Record<string, unknown>).__uatSpawnBody = (opts?: {
      x?: number;
      y?: number;
      z?: number;
      vx?: number;
      vy?: number;
      vz?: number;
      radius?: number;
      relDensity?: number;
      temperature?: number;
      moisture?: number;
    }) => {
      const o = opts ?? {};
      sim.spawnBody(renderer, {
        position: new THREE.Vector3(o.x ?? 0.5, o.y ?? 0.75, o.z ?? 0.5),
        velocity: new THREE.Vector3(o.vx ?? 0, o.vy ?? 0, o.vz ?? 0),
        shapeParams: new THREE.Vector4((o.radius ?? 3) / GRID_SIZE, 0, 0, 0),
        relDensity: o.relDensity ?? 1,
        temperature: o.temperature ?? 0,
        moisture: o.moisture ?? 0,
      });
      return sim.activeBodyCount;
    };
    // Body-state readback (dev-only UAT evidence; production rendering reads
    // the buffer via positionNode with zero readback). WGSL struct layout:
    // 112 bytes/slot — position@0 … alive@104, moisture@108 (appended last
    // into existing padding — offsets 0..104 unchanged).
    (window as unknown as Record<string, unknown>).__uatBodyState = async (slot = 0) => {
      const buffer = await renderer.getArrayBufferAsync(
        sim.bodyBuffer.value as THREE.StorageBufferAttribute,
      );
      const f = new Float32Array(buffer);
      const iv = new Int32Array(buffer);
      const base = slot * 28;
      return {
        position: [f[base], f[base + 1], f[base + 2]],
        quaternion: [f[base + 4], f[base + 5], f[base + 6], f[base + 7]],
        velocity: [f[base + 8], f[base + 9], f[base + 10]],
        active: iv[base + 26],
        moisture: f[base + 27],
      };
    };
  }

  // SIM-03 diagnostics (research Pattern 7): every ~30 frames (with a ~0.45s
  // floor so 120 Hz displays still sample ~2/s), clear + reduce into the tiny
  // stats buffer, then fire a NON-blocking readback — only these ~16 bytes
  // ever cross to the CPU, never particle buffers. Seed of the project-wide
  // async-readback pattern.
  let diagFrame = 0;
  let diagLastSample = 0;
  let diagInFlight = false;
  // GPU render-pass ms (REND-02 evidence: particle mode must match the
  // Phase 1 baseline — SSF passes truly skipped, not hidden).
  let lastRenderMs = 0;
  const sampleDiagnostics = (): void => {
    renderer.compute(sim.diagClearKernel);
    renderer.compute(sim.diagReduceKernel);
    diagInFlight = true;
    renderer
      .getArrayBufferAsync(sim.diagAttribute)
      .then((buffer) => {
        const d = sim.decodeDiagnostics(buffer);
        panel.diagnostics.maxV = d.maxV;
        panel.diagnostics.nanCount = d.nanCount;
        panel.diagnostics.comHeight = d.comHeight;
        panel.diagnostics.meanT = d.meanT;
        panel.diagnostics.maxBodyV = d.maxBodyV;
        panel.diagnostics.subRatio = d.subRatio;
        panel.diagnostics.bubbleCount = d.bubbleCount;
        console.log(
          `[diag] maxV=${d.maxV.toFixed(4)} nanCount=${d.nanCount} comHeight=${d.comHeight.toFixed(4)} meanT=${d.meanT.toFixed(4)} maxBodyV=${d.maxBodyV.toFixed(4)} subRatio=${d.subRatio.toFixed(4)} bubbleCount=${d.bubbleCount}`,
        );
      })
      .finally(() => {
        diagInFlight = false;
      });
  };

  // One granted fixed step: the full chain via sim.step (clearGrid → p2g1 →
  // solidScatter → p2g2 → updateGrid → thermal → solidGather → g2p), then
  // rigidIntegrate last, then grace-timer-gated bubbleAdvect (plan 04-01).
  // Rigid bodies integrate inside granted fixed steps only — pause/slow-mo/
  // single-step apply to bodies for free. Zero-cost idle path (research
  // Pitfall 6 / Pattern 6): with activeBodyCount === 0 no coupling/rigid
  // kernel is dispatched AT ALL (CPU branches); bubbleAdvect is skipped
  // entirely when the grace timer has expired — measured Phase 3 idle
  // baseline must not regress.
  const simStep = (dt: number): void => {
    sim.step(renderer, dt);
    if (sim.activeBodyCount > 0) sim.stepBodies(renderer);

    // Pattern 6: emission possible ⇒ refresh grace window; dispatch advect
    // only while bubbles could still be alive. No readback.
    // Micro seeder (04-02): genuine CPU skip when rate === 0 — the kernel is
    // not dispatched at all (Pitfall 7). microRate > 0 also keeps the grace
    // timer alive so bubbleAdvect runs while shimmer particles can exist.
    const now = performance.now();
    const microRate = sim.microBubbleRateUniform.value as number;
    const emissionPossible = sim.activeBodyCount > 0 || microRate > 0;
    if (emissionPossible) {
      // Grace covers object bubbleLife (2 s) which is ≥ micro life (1.5 s).
      bubblesLiveUntil = now + (sim.bubbleLifeUniform.value as number) * 1000;
    }
    if (microRate > 0) {
      renderer.compute(sim.microBubbleSeedKernel);
    }
    const bubblesLive = now < bubblesLiveUntil;
    bubbleView.visible = bubblesLive;
    if (bubblesLive) renderer.compute(sim.bubbleAdvectKernel);
  };

  // D5: contain frame throws; escalate after FRAME_ERROR_ESCALATE_AFTER consecutive.
  let consecutiveFrameErrors = 0;
  let lastFrameErrorLog = 0;

  const frame = (): void => {
    // D9 (watchdog): gate last-resort applyViewport so it never races a live frame.
    frameInFlight = true;
    try {
      if (pendingResize) {
        pendingResize = false;
        unservicedDirtyTicks = 0;
        applyViewport();
      }

      // D4: keep the loop alive but skip expensive GPU work while degenerate.
      if (!renderable) {
        consecutiveFrameErrors = 0;
        return;
      }

      controls.update();
      // The controller grants 0-2 fixed steps per frame.
      const cpuSimStart = performance.now();
      timeControl.update(simStep);
      if (!hasTimestampQuery) {
        // Approximate (encode-side) timing, honestly labeled "sim ms (CPU)".
        panel.readouts.simMs = performance.now() - cpuSimStart;
      }
      diagFrame++;
      if (diagFrame >= 30 && !diagInFlight && performance.now() - diagLastSample >= 450) {
        diagFrame = 0;
        diagLastSample = performance.now();
        sampleDiagnostics();
      }
      // REND-02 frame-loop branch: particle mode = plain scene render, zero
      // SSF pass cost; surface mode = sceneRT → depth sprites → composite.
      if (renderMode.mode === 'surface') {
        fluidSurface.render(renderer, scene, camera);
      } else {
        renderer.render(scene, camera);
      }
      panel.stats.update();
      // UI-03 sim-ms readout: drain the compute query pool and surface the GPU
      // compute-pass time (research-verified r185 API).
      if (hasTimestampQuery) {
        void renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE).then(() => {
          panel.readouts.simMs = renderer.info.compute.timestamp;
        });
        void renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER).then(() => {
          lastRenderMs = renderer.info.render.timestamp;
        });
      }
      consecutiveFrameErrors = 0;
    } catch (err) {
      consecutiveFrameErrors++;
      const now = performance.now();
      if (now - lastFrameErrorLog >= FRAME_ERROR_LOG_INTERVAL_MS) {
        console.error(
          `[resilience] frame error (${consecutiveFrameErrors} consecutive):`,
          err,
        );
        lastFrameErrorLog = now;
      }
      if (consecutiveFrameErrors >= FRAME_ERROR_ESCALATE_AFTER) {
        signalFatal('consecutive-frame-errors');
      }
    } finally {
      frameInFlight = false;
    }
  };
  renderer.setAnimationLoop(frame);

  if (import.meta.env.DEV) {
    // Manual frame pump for UAT on browsers whose rAF is suspended (hidden
    // window — Safari smoke with the desktop Space not displayed). Drives the
    // exact same frame body the animation loop uses.
    (window as unknown as Record<string, unknown>).__uatFrame = frame;
    // Deterministic paused stepping (03-02 determinism spot-check): run N
    // exact fixed steps through the SAME simStep the controller grants.
    // Paused-only so it never races the live loop.
    (window as unknown as Record<string, unknown>).__uatStep = (n = 1) => {
      if (!timeControl.paused) return 'not paused';
      for (let i = 0; i < n; i++) simStep(DT);
      return n;
    };
    // Direct simulator access for ad-hoc UAT (diag kernel dispatch etc.).
    (window as unknown as Record<string, unknown>).__uatSim = sim;
  }

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    renderer.setAnimationLoop(null);
    window.clearInterval(viewportWatchdog);
    resizeObserver.disconnect();
    window.removeEventListener('resize', markResizeDirty);
    if (device) {
      device.onuncapturederror = null;
    }
    // Plan 03-05: tear down Shift/pointer listeners + arc before controls/
    // scene so device-loss recovery cannot leak them across re-boots.
    throwControl.dispose();
    panel.dispose();
    fluidSurface.dispose();
    envTexture?.dispose();
    controls.dispose();
    // Drop scene GPU resources (geometries / materials) before the renderer.
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (mat) {
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    });
    renderer.dispose();
    renderer.domElement.remove();
  };

  return { dispose, fatal };
}

/**
 * Supervisor: boot → run until fatal → dispose → backoff → re-boot, forever.
 * Transient boot failures also retry with the same backoff (D6).
 */
async function supervise(): Promise<void> {
  let backoffMs = RECOVERY_BACKOFF_START_MS;

  for (;;) {
    let session: Session | null = null;
    try {
      session = await boot();
      // Successful boot — reset backoff and clear any recovery toast.
      backoffMs = RECOVERY_BACKOFF_START_MS;
      clearStatusBanner();
      const reason = await session.fatal;
      showStatusBanner(`GPU context lost (${reason}) — recovering…`);
    } catch (err) {
      console.error('[resilience] boot failed:', err);
      showStatusBanner(
        `Failed to start — retrying in ${(backoffMs / 1000).toFixed(1)}s…`,
      );
    } finally {
      try {
        session?.dispose();
      } catch (disposeErr) {
        console.error('[resilience] dispose error:', disposeErr);
      }
    }

    await sleep(backoffMs);
    backoffMs = Math.min(backoffMs * 2, RECOVERY_BACKOFF_CAP_MS);
  }
}

async function main(): Promise<void> {
  // SIM-06: gate on WebGPU before constructing anything renderer-related.
  if (WebGPU.isAvailable() === false) {
    showOverlay('This simulation requires WebGPU', WebGPU.getErrorMessage());
    return;
  }
  await supervise();
}

main().catch((err: unknown) => {
  console.error(err);
  showOverlay('Failed to start', String(err));
});
