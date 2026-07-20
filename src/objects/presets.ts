import * as THREE from 'three/webgpu';
import { GRID_SIZE } from '../sim/mlsMpmSimulator';

/**
 * Shape discriminant for spawnBody / SDF.
 * 0 = sphere, 1 = box. Capsule/cylinder are DEFERRED (D-03): formulas are
 * pre-documented in sdf.ts; adding a third shape is a purely additive change
 * to this union plus the ~5 call sites listed in 04-03-PLAN.md.
 */
export type ShapeType = 0 | 1;

/**
 * Parameter bundle for a throwable / droppable object.
 * Physics (mass, analytic inertia) are derived by spawnBody from
 * shapeType + size→shapeParams + relDensity — presets supply no physics.
 */
export interface ObjectSpec {
  label: string;
  shapeType: ShapeType;
  /**
   * Grid cells: sphere radius in `.x` (y/z unused); box half-extents in `.xyz`.
   */
  size: THREE.Vector3;
  /** ρ_body / ρ_oil — the float/sink dial. */
  relDensity: number;
  /** Water reserve [0,1] — drives vapor emission (BUBL-02/03). */
  moisture: number;
  /** Normalized [0,1] ≡ 20–200 °C; 0 = frozen / ambient. */
  temperature: number;
  /**
   * Optional per-preset body heat-uptake override. Frozen eruptors use a
   * low value so eruption ramps as the neighborhood warms past tBoil
   * (research Open Question 4). Applied to kBodyHeatRateUniform at spawn.
   */
  kBodyHeatRate?: number;
}

/** Default kBodyHeatRate when a spec does not override it. */
export const DEFAULT_BODY_HEAT_RATE = 0.5;

/**
 * Convert ObjectSpec.size (grid cells) → spawnBody shapeParams (normalized).
 */
export function shapeParamsFromSpec(spec: ObjectSpec): THREE.Vector4 {
  const s = spec.size;
  if (spec.shapeType === 0) {
    return new THREE.Vector4(s.x / GRID_SIZE, 0, 0, 0);
  }
  return new THREE.Vector4(
    s.x / GRID_SIZE,
    s.y / GRID_SIZE,
    s.z / GRID_SIZE,
    0,
  );
}

/**
 * Preset library (OBJ-03). Values are STARTING POINTS for live UAT tuning,
 * not measurements — only ρ0.5 and ρ3.0 are Phase-3-proven; the rest ride
 * the same shape-agnostic spawn path.
 */
export const PRESETS: readonly ObjectSpec[] = [
  {
    // Floater — proven at ρ0.5 in Phase 3.
    label: 'Bread cube',
    shapeType: 1,
    size: new THREE.Vector3(2.5, 2.5, 2.5),
    relDensity: 0.5,
    moisture: 0.2,
    temperature: 0,
  },
  {
    // Moist/frozen eruptor — slow sinker; eruption ramps as oil warms past tBoil.
    // kBodyHeatRate between the 0.05 halo default and 0.5 so the ramp is watchable.
    label: 'Frozen fry',
    shapeType: 1,
    size: new THREE.Vector3(1.2, 1.2, 4),
    relDensity: 1.05,
    moisture: 1.0,
    temperature: 0,
    kBodyHeatRate: 0.15,
  },
  {
    // Dense sinker — proven at ρ3.0 in Phase 3.
    label: 'Metal weight',
    shapeType: 0,
    size: new THREE.Vector3(3, 0, 0),
    relDensity: 3.0,
    moisture: 0,
    temperature: 0,
  },
  {
    // Mid case — moderate eruption.
    label: 'Potato chunk',
    shapeType: 1,
    size: new THREE.Vector3(2, 2, 2),
    relDensity: 1.1,
    moisture: 0.6,
    temperature: 0,
  },
  {
    // Near-neutral bobbing + vigorous eruption.
    label: 'Battered nugget',
    shapeType: 0,
    size: new THREE.Vector3(3, 0, 0),
    relDensity: 0.95,
    moisture: 0.8,
    temperature: 0,
  },
];

/** Label for the custom-builder entry in the Objects dropdown. */
export const CUSTOM_LABEL = 'Custom';

/** Look up a preset by label; undefined if missing or Custom. */
export function findPreset(label: string): ObjectSpec | undefined {
  return PRESETS.find((p) => p.label === label);
}

/** Shallow-clone a spec (fresh Vector3) so UI mutation cannot corrupt PRESETS. */
export function cloneSpec(spec: ObjectSpec): ObjectSpec {
  return {
    label: spec.label,
    shapeType: spec.shapeType,
    size: spec.size.clone(),
    relDensity: spec.relDensity,
    moisture: spec.moisture,
    temperature: spec.temperature,
    kBodyHeatRate: spec.kBodyHeatRate,
  };
}

/** Fresh custom-builder defaults (neutral sphere). */
export function createDefaultCustomSpec(): ObjectSpec {
  return {
    label: CUSTOM_LABEL,
    shapeType: 0,
    size: new THREE.Vector3(3, 3, 3),
    relDensity: 1.0,
    moisture: 0,
    temperature: 0,
  };
}
