import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import WebGPU from 'three/addons/capabilities/WebGPU.js';
import { TimeControl } from './controls/timeControl';
import { createBasin } from './render/basin';
import { createParticleView } from './render/particleView';
import { MlsMpmSimulator } from './sim/mlsMpmSimulator';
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
  scene.add(createParticleView(sim));

  // SIM-03: fixed-timestep controller — hitches become brief slow-motion.
  const timeControl = new TimeControl();

  // SIM-04/SIM-05: pause / time scale / step / reset + debug tunables.
  createPanel({
    timeControl,
    reset: () => timeControl.reset(renderer, sim.initKernel),
    cflFactorUniform: sim.cflFactorUniform,
  });

  if (import.meta.env.DEV) {
    // Numeric camera-bounds probe for live UAT (dev server only).
    (window as unknown as Record<string, unknown>).__uatCamera = () => ({
      distance: camera.position.distanceTo(controls.target),
      polar: controls.getPolarAngle(),
      maxPolar: controls.maxPolarAngle,
    });
    (window as unknown as Record<string, unknown>).__uatTime = () => ({
      paused: timeControl.paused,
      timeScale: timeControl.timeScale,
    });
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  renderer.setAnimationLoop(() => {
    controls.update();
    // The controller grants 0-2 fixed steps per frame; each granted step sets
    // the dt uniform and runs the 5-kernel chain via sim.step. main.ts stays
    // the sole renderer.compute caller (research responsibility map).
    timeControl.update((dt) => sim.step(renderer, dt));
    renderer.render(scene, camera);
    // trackTimestamp requires draining the query pool; HUD readout arrives in plan 01-03.
    if (renderer.hasFeature('timestamp-query')) {
      void renderer.resolveTimestampsAsync(THREE.TimestampQuery.COMPUTE);
      void renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER);
    }
  });
}

main().catch((err: unknown) => {
  console.error(err);
  showOverlay('Failed to start', String(err));
});
