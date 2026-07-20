import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import WebGPU from 'three/addons/capabilities/WebGPU.js';
import { DT, TimeControl } from './controls/timeControl';
import { createBasin } from './render/basin';
import { createBodyView } from './render/bodyView';
import { FluidSurface } from './render/fluidSurface';
import { createParticleView } from './render/particleView';
import { createTempSliceView } from './render/tempSliceView';
import { createVelocityView } from './render/velocityView';
import { GRID_SIZE, MlsMpmSimulator } from './sim/mlsMpmSimulator';
import { createPanel } from './ui/panel';

// Sim domain is normalized [0,1]^3; the basin center sits at ~(0.5, 0.3, 0.5).
const BASIN_CENTER = new THREE.Vector3(0.5, 0.3, 0.5);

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

async function main(): Promise<void> {
  // SIM-06: gate on WebGPU before constructing anything renderer-related.
  if (WebGPU.isAvailable() === false) {
    showOverlay('This simulation requires WebGPU', WebGPU.getErrorMessage());
    return;
  }

  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    trackTimestamp: true,
    requiredLimits: { maxStorageBuffersInVertexStage: 1 },
  });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  await renderer.init();
  document.body.appendChild(renderer.domElement);

  // Device-loss skeleton: log + message only. Full pipeline rebuild is Phase 4 scope.
  const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
  device?.lost.then((info) => {
    console.error(`GPU device lost (${info.reason}): ${info.message}`);
    showOverlay('GPU device lost — reload the page');
  });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14161a);

  const camera = new THREE.PerspectiveCamera(
    40,
    window.innerWidth / window.innerHeight,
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
  fluidSurface.resize(window.innerWidth, window.innerHeight);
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

  // Reset = fluid respawn + body clear (plan 03-01): compose the extra
  // clearBodies dispatch AROUND TimeControl.reset — its signature (one
  // ComputeNode) stays untouched. BOTH reset call sites (panel Reset button
  // and the particle-count respawn below) go through this, so stale bodies
  // never survive into fresh oil (research Pitfall 5).
  const resetAll = async (): Promise<void> => {
    await timeControl.reset(renderer, sim.initKernel);
    await sim.clearBodies(renderer);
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
    },
    rigid: {
      throwSpeedClamp: sim.throwSpeedClampUniform,
      restitution: sim.restitutionUniform,
      kBodyDrag: sim.kBodyDragUniform,
      kBodyHeatRate: sim.kBodyHeatRateUniform,
      submergedThreshold: sim.submergedThresholdUniform,
      pushStiffness: sim.pushStiffnessUniform,
      couplingDensityFloor: sim.couplingDensityFloorUniform,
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
    }) => {
      const o = opts ?? {};
      sim.spawnBody(renderer, {
        position: new THREE.Vector3(o.x ?? 0.5, o.y ?? 0.75, o.z ?? 0.5),
        velocity: new THREE.Vector3(o.vx ?? 0, o.vy ?? 0, o.vz ?? 0),
        shapeParams: new THREE.Vector4((o.radius ?? 3) / GRID_SIZE, 0, 0, 0),
        relDensity: o.relDensity ?? 1,
        temperature: o.temperature ?? 0,
      });
      return sim.activeBodyCount;
    };
    // Body-state readback (dev-only UAT evidence; production rendering reads
    // the buffer via positionNode with zero readback). WGSL struct layout:
    // 112 bytes/slot — position@0, quaternion@16, velocity@32, active@104.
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
      };
    };
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    // Pitfall 7: every SSF render target resizes through this one entry point.
    fluidSurface.resize(window.innerWidth, window.innerHeight);
  });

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
        console.log(
          `[diag] maxV=${d.maxV.toFixed(4)} nanCount=${d.nanCount} comHeight=${d.comHeight.toFixed(4)} meanT=${d.meanT.toFixed(4)} maxBodyV=${d.maxBodyV.toFixed(4)} subRatio=${d.subRatio.toFixed(4)}`,
        );
      })
      .finally(() => {
        diagInFlight = false;
      });
  };

  // One granted fixed step: the full chain via sim.step (clearGrid → p2g1 →
  // solidScatter → p2g2 → updateGrid → thermal → solidGather → g2p), then
  // rigidIntegrate last. Rigid bodies integrate inside granted fixed steps
  // only — pause/slow-mo/single-step apply to bodies for free. Zero-cost
  // idle path (research Pitfall 6): with activeBodyCount === 0 no coupling/
  // rigid kernel is dispatched AT ALL (CPU branches), so zero-body sim-ms
  // stays exactly at the Phase 2 baseline. main.ts stays the sole caller of
  // sim.step/stepBodies (research responsibility map).
  const simStep = (dt: number): void => {
    sim.step(renderer, dt);
    if (sim.activeBodyCount > 0) sim.stepBodies(renderer);
  };

  const frame = (): void => {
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
}

main().catch((err: unknown) => {
  console.error(err);
  showOverlay('Failed to start', String(err));
});
