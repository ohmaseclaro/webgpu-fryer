import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ObjectSpec } from '../objects/presets';
import { GRAVITY, GRID_SIZE } from '../sim/mlsMpmSimulator';

/**
 * Rest oil-surface height (normalized) for preview-arc termination only.
 * Named constant — NOT a GPU readback (plan 03-05 / research Pattern 6).
 * ≈0.30 basin-interior rest surface; independent of the Archimedes
 * oilSurfaceYUniform diag knob.
 */
export const OIL_SURFACE_Y = 0.3;

/** Basin wall band — matches WALL_CELLS=2 in mlsMpmSimulator (trim only). */
const WALL_MIN = 2 / GRID_SIZE;
const WALL_MAX = (GRID_SIZE - 2) / GRID_SIZE;

/**
 * Launch-origin clamp inset past the wall band (plan 03-05 / OBJ-02).
 * ~0.05 keeps a typical body radius inside walls at every camera azimuth;
 * radial 0.55 offset alone can land past WALL_MAX (measured z≈1.05).
 */
const ORIGIN_MARGIN = 0.05;
const ORIGIN_MIN = WALL_MIN + ORIGIN_MARGIN;
const ORIGIN_MAX = WALL_MAX - ORIGIN_MARGIN;

const ARC_SAMPLES = 32;
/** Sample spacing (s) — research Code Example "Trajectory preview". */
const ARC_DT = 0.06;

/**
 * World-space gravity from the SAME source + SAME division as rigidIntegrate
 * (research Pitfall 2): pos += (v/GRID_SIZE)·dt and v += GRAVITY·dt ⇒
 * G_WORLD = GRAVITY/GRID_SIZE = −1.5 normalized-units/s².
 */
const G_WORLD = GRAVITY / GRID_SIZE;

/**
 * Feel knobs (research Open Question 2) — structure is load-bearing; values
 * are untuned starting points for live UAT. Expose via Debug panel.
 */
export interface ThrowFeelKnobs {
  /**
   * Full-canvas-height drag → this many grid-units/s before clamp.
   * Untuned start: throwSpeedClamp default (90).
   */
  k: number;
  /** Elevation blend θ in degrees — research ≈ 45°. Untuned start. */
  thetaDeg: number;
  /** Launch origin Y (normalized) — research ≈ 0.75. Untuned start. */
  originHeight: number;
}

/**
 * Throw-object selection (plan 04-03): shared mutable active ObjectSpec.
 * Panel preset dropdown / custom builder write `active`; Shift-drag release
 * reads it. Replaces the ad-hoc shape/relDensity/temperature selector.
 */
export interface ThrowObjectSelection {
  /** Spec currently thrown by Shift-drag (preset or custom). */
  active: ObjectSpec;
}

export interface ThrowControlOptions {
  canvas: HTMLCanvasElement;
  camera: THREE.Camera;
  controls: OrbitControls;
  scene: THREE.Scene;
  basinCenter: THREE.Vector3;
  /** Live throwSpeedClamp (defense-in-depth clamp at the mapping). */
  getThrowSpeedClamp: () => number;
  feel: ThrowFeelKnobs;
  selection: ThrowObjectSelection;
  /**
   * Spawn with (origin normalized, v in grid-units/s). Caller spreads
   * selection.active into spawnBody (including moisture + temperature).
   */
  onThrow: (origin: THREE.Vector3, velocityGu: THREE.Vector3) => void;
}

export interface ThrowControl {
  /** Tear down listeners + arc mesh (device-loss recovery — must not leak). */
  dispose: () => void;
  feel: ThrowFeelKnobs;
  selection: ThrowObjectSelection;
}

/**
 * Shift-drag aim mode + slingshot mapping + CPU trajectory preview
 * (plan 03-05 / research Pattern 6, Pitfalls 2 & 8).
 *
 * Mode arbitration (Pitfall 8 four-combination matrix):
 *  (1) plain drag — Shift not down at pointerdown → handlers no-op; orbit works
 *  (2) shift-drag — keydown disables OrbitControls; pointerdown starts aim
 *  (3) shift-release mid-drag — setPointerCapture keeps aim; keyup leaves
 *      controls disabled until pointerup completes the throw (no camera jerk)
 *  (4) shift-press mid-orbit — keydown does NOT disable controls while a
 *      pointer is already down; aim never hijacks an in-progress orbit
 *
 * Aiming while paused is CPU-side and correct — the throw lands when time
 * resumes (research Pattern 6 / SIM-04). Leave that behavior.
 */
export function createThrowControl(opts: ThrowControlOptions): ThrowControl {
  const {
    canvas,
    camera,
    controls,
    scene,
    basinCenter,
    getThrowSpeedClamp,
    feel,
    selection,
    onThrow,
  } = opts;

  let disposed = false;
  let shiftHeld = false;
  /** Pointers currently down on the canvas (orbit or aim). */
  let pointersDown = 0;
  let aiming = false;
  let aimPointerId: number | null = null;
  const dragStart = new THREE.Vector2();
  const dragNow = new THREE.Vector2();

  // Scratch vectors for mapping / arc (avoid per-move alloc).
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const camForward = new THREE.Vector3();
  const elevDir = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const velocityGu = new THREE.Vector3();
  const vWorld = new THREE.Vector3();
  const tmpXZ = new THREE.Vector3();
  const arcPoint = new THREE.Vector3();

  // Preview arc — THREE.Line, visible ONLY while an aim drag is active.
  const arcPositions = new Float32Array(ARC_SAMPLES * 3);
  const arcGeometry = new THREE.BufferGeometry();
  arcGeometry.setAttribute(
    'position',
    new THREE.BufferAttribute(arcPositions, 3),
  );
  arcGeometry.setDrawRange(0, 0);
  const arcMaterial = new THREE.LineBasicMaterial({
    color: 0xffcc66,
    depthTest: true,
    transparent: true,
    opacity: 0.9,
  });
  const arcLine = new THREE.Line(arcGeometry, arcMaterial);
  arcLine.frustumCulled = false;
  arcLine.visible = false;
  scene.add(arcLine);

  const isShiftKey = (e: KeyboardEvent): boolean =>
    e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight';

  /**
   * Launch origin: basinCenter + normalize(cameraXZ − basinCenterXZ)·0.55,
   * y = originHeight (research Pattern 6). Clamp xz into the wall band so
   * sample 0 is never outside (OBJ-02: unclamped offset reaches ~1.05 →
   * arc trim leaves drawRangeCount=1 → preview never visible).
   */
  const computeOrigin = (out: THREE.Vector3): void => {
    tmpXZ.set(
      camera.position.x - basinCenter.x,
      0,
      camera.position.z - basinCenter.z,
    );
    if (tmpXZ.lengthSq() < 1e-8) {
      tmpXZ.set(0, 0, 1);
    } else {
      tmpXZ.normalize();
    }
    out.set(
      basinCenter.x + tmpXZ.x * 0.55,
      feel.originHeight,
      basinCenter.z + tmpXZ.z * 0.55,
    );
    out.x = THREE.MathUtils.clamp(out.x, ORIGIN_MIN, ORIGIN_MAX);
    out.z = THREE.MathUtils.clamp(out.z, ORIGIN_MIN, ORIGIN_MAX);
  };

  /**
   * Slingshot: v = k·(−dx·camRight + −dy·(camUp·cosθ + camForward·sinθ)).
   * dx/dy normalized by canvas height so k ≈ full-height-drag speed (gu/s).
   * Clamped to throwSpeedClamp at the mapping (threat T-03-10).
   */
  const computeVelocity = (dxPx: number, dyPx: number, out: THREE.Vector3): void => {
    camera.updateMatrixWorld();
    camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    // Camera looks down −Z in view space; world forward = −column 2.
    camForward.setFromMatrixColumn(camera.matrixWorld, 2).negate().normalize();

    const theta = (feel.thetaDeg * Math.PI) / 180;
    elevDir
      .copy(camUp)
      .multiplyScalar(Math.cos(theta))
      .addScaledVector(camForward, Math.sin(theta))
      .normalize();

    const h = Math.max(1, canvas.clientHeight);
    const ndx = dxPx / h;
    const ndy = dyPx / h;

    out
      .copy(camRight)
      .multiplyScalar(-ndx * feel.k)
      .addScaledVector(elevDir, -ndy * feel.k);

    const clamp = getThrowSpeedClamp();
    const speed = out.length();
    if (speed > clamp && speed > 1e-8) {
      out.multiplyScalar(clamp / speed);
    }
  };

  /**
   * CPU parabola (research Pitfall 2 / Code Example):
   *   p(t) = origin + (v/GRID_SIZE)·t + ½·G_WORLD·t²
   * Trim at OIL_SURFACE_Y or basin walls, whichever hits first.
   */
  const updateArc = (): void => {
    computeOrigin(origin);
    const dx = dragNow.x - dragStart.x;
    const dy = dragNow.y - dragStart.y;
    computeVelocity(dx, dy, velocityGu);
    vWorld.copy(velocityGu).divideScalar(GRID_SIZE);

    let count = 0;
    for (let i = 0; i < ARC_SAMPLES; i++) {
      const t = i * ARC_DT;
      arcPoint
        .copy(origin)
        .addScaledVector(vWorld, t);
      arcPoint.y += 0.5 * G_WORLD * t * t;

      // Trim: oil plane or basin walls (constant-based — no readback).
      if (
        i > 0 &&
        (arcPoint.y < OIL_SURFACE_Y ||
          arcPoint.x < WALL_MIN ||
          arcPoint.x > WALL_MAX ||
          arcPoint.z < WALL_MIN ||
          arcPoint.z > WALL_MAX)
      ) {
        break;
      }

      const o = count * 3;
      arcPositions[o] = arcPoint.x;
      arcPositions[o + 1] = arcPoint.y;
      arcPositions[o + 2] = arcPoint.z;
      count++;
    }

    (
      arcGeometry.getAttribute('position') as THREE.BufferAttribute
    ).needsUpdate = true;
    arcGeometry.setDrawRange(0, count);
    arcLine.visible = count >= 2;
  };

  const hideArc = (): void => {
    arcLine.visible = false;
    arcGeometry.setDrawRange(0, 0);
  };

  const endAim = (spawn: boolean): void => {
    if (!aiming) return;
    aiming = false;
    if (aimPointerId !== null && canvas.hasPointerCapture(aimPointerId)) {
      try {
        canvas.releasePointerCapture(aimPointerId);
      } catch {
        /* already released */
      }
    }
    aimPointerId = null;

    if (spawn) {
      computeOrigin(origin);
      const dx = dragNow.x - dragStart.x;
      const dy = dragNow.y - dragStart.y;
      computeVelocity(dx, dy, velocityGu);
      // Zero-length drag → still spawn at rest (gentle place via aim release).
      onThrow(origin.clone(), velocityGu.clone());
    }
    hideArc();

    // Restore orbit unless Shift is still held for the next aim.
    controls.enabled = !shiftHeld;
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (disposed || !isShiftKey(e) || e.repeat) return;
    shiftHeld = true;
    // Pitfall 8 combo (4): do NOT disable mid-orbit (pointer already down).
    if (!aiming && pointersDown === 0) {
      controls.enabled = false;
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (disposed || !isShiftKey(e)) return;
    shiftHeld = false;
    // Combo (3): mid-aim — leave controls disabled until pointerup.
    // No active drag — simply re-enable orbit.
    if (!aiming) {
      controls.enabled = true;
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (disposed) return;
    pointersDown++;
    // No-op unless Shift was down at pointerdown (Pattern 6).
    if (!shiftHeld || aiming) return;
    // Combo (4): if OrbitControls already owns this gesture we never get
    // here with shiftHeld from keydown-after-pointerdown without having
    // left controls enabled — still require shift at down for aim.
    aiming = true;
    aimPointerId = e.pointerId;
    dragStart.set(e.clientX, e.clientY);
    dragNow.copy(dragStart);
    controls.enabled = false;
    // Best-effort: NotFoundError if pointerId is no longer active (synthetic
    // UAT / race with release). Must not abort after aiming=true left
    // controls disabled — endAim/dispose restore; capture must not skip updateArc.
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best-effort */
    }
    updateArc();
    e.preventDefault();
    e.stopPropagation();
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (disposed || !aiming || e.pointerId !== aimPointerId) return;
    dragNow.set(e.clientX, e.clientY);
    updateArc();
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (disposed) return;
    if (pointersDown > 0) pointersDown--;
    if (aiming && e.pointerId === aimPointerId) {
      endAim(true);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // After a plain orbit ends: if Shift is still held, arm aim for the
    // next gesture (controls stay disabled until keyup).
    if (pointersDown === 0 && !aiming) {
      controls.enabled = !shiftHeld;
    }
  };

  const onPointerCancel = (e: PointerEvent): void => {
    if (disposed) return;
    if (pointersDown > 0) pointersDown--;
    if (aiming && e.pointerId === aimPointerId) {
      // Cancelled — do not spawn.
      endAim(false);
      return;
    }
    if (pointersDown === 0 && !aiming) {
      controls.enabled = !shiftHeld;
    }
  };

  // Permanent listeners (Pattern 6); aim path no-ops unless armed.
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (aiming) endAim(false);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    scene.remove(arcLine);
    arcGeometry.dispose();
    arcMaterial.dispose();
    // Ensure orbit is restored if we die mid-aim (device-loss path).
    controls.enabled = true;
  };

  return { dispose, feel, selection };
}
