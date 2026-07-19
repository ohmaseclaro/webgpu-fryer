import * as THREE from 'three/webgpu';
import {
  Fn as _Fn,
  clamp,
  cross,
  float,
  instanceIndex,
  int,
  mat3 as _mat3,
  mix,
  normalize,
  positionGeometry,
  select,
  smoothstep,
  step,
  vec3,
} from 'three/tsl';
import { GRID_SIZE, MlsMpmSimulator } from '../sim/mlsMpmSimulator';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;
// Same @types/three lag as mlsMpmSimulator.ts: mat3(vec3,vec3,vec3) and
// Fn destructured-args are r185 runtime API the typings miss.
const mat3 = _mat3 as unknown as (...args: unknown[]) => TslNode;
const Fn = _Fn as unknown as (fn: (args: TslNode[]) => TslNode) => TslNode;

// One arrow per every 2nd grid cell: 32^3 = 32768 instances over the 64^3 grid.
const DECIMATION = 2;
const VIEW_GRID = GRID_SIZE / DECIMATION;
const INSTANCE_COUNT = VIEW_GRID * VIEW_GRID * VIEW_GRID;

const CELL_SIZE = 1 / GRID_SIZE; // normalized units
const ARROW_MAX_LENGTH = 2 * CELL_SIZE; // full-speed arrow spans ~2 cells
const ARROW_THICKNESS = 0.3 * CELL_SIZE;
// Speed (grid units/s) mapped to full arrow length / hot color — same ramp as
// the points view.
const SPEED_FULL_SCALE = 30;

/**
 * flow's TSL lookAt basis (research Code Example "Velocity-arrow orientation",
 * ported verbatim): builds an orthonormal mat3 whose third column is the flow
 * direction, so a +z-extruded arrow points along the velocity.
 */
const calcLookAtMatrix = Fn(([target]: TslNode[]) => {
  const ww = normalize(vec3(target)).toVar();
  const uu = normalize(cross(ww, vec3(0, 0, 1))).negate().toVar();
  const vv = normalize(cross(uu, ww)).negate().toVar();
  return mat3(uu, vv, ww);
}).setLayout({
  name: 'calcLookAtMatrix',
  type: 'mat3',
  inputs: [{ name: 'direction', type: 'vec3' }],
});

/**
 * REND-03: instanced velocity-field arrows — pure consumer of the decoded
 * grid buffer (vec4: xyz velocity, w mass), zero readback. Empty cells scale
 * to 0 (no compaction needed). Toggled via `visible` from the Debug folder;
 * default off.
 */
export function createVelocityView(sim: MlsMpmSimulator): THREE.Mesh {
  // Elongated box extruded along +z: local z in [0,1], xy in [-0.5, 0.5].
  const box = new THREE.BoxGeometry(1, 1, 1);
  box.translate(0, 0, 0.5);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = box.index;
  for (const [name, attr] of Object.entries(box.attributes)) {
    geometry.setAttribute(name, attr as THREE.BufferAttribute);
  }
  geometry.instanceCount = INSTANCE_COUNT;

  const material = new THREE.MeshBasicNodeMaterial();

  // Decimated 32^3 -> 64^3 cell mapping from instanceIndex.
  const i = int(instanceIndex);
  const cx = i.div(int(VIEW_GRID * VIEW_GRID)).mul(int(DECIMATION));
  const cy = i.div(int(VIEW_GRID)).mod(int(VIEW_GRID)).mul(int(DECIMATION));
  const cz = i.mod(int(VIEW_GRID)).mul(int(DECIMATION));
  const cellPtr = cx
    .mul(int(GRID_SIZE * GRID_SIZE))
    .add(cy.mul(int(GRID_SIZE)))
    .add(cz);

  const cellData = (sim.cellBufferFloat as TslNode).element(cellPtr);
  const velocity = cellData.xyz;
  const mass = cellData.w;
  const speed = velocity.length();

  // Empty cells vanish: whole instance scales to 0 where mass ~ 0.
  const active = step(1e-4, mass);
  // NaN-safe direction: fall back to +y when the cell is (near-)still — the
  // arrow is already collapsed by lengthScale there.
  const direction = select(speed.greaterThan(1e-6), velocity.div(speed), vec3(0, 1, 0));

  const lengthScale = clamp(speed.div(SPEED_FULL_SCALE), 0.05, 1);
  const local = positionGeometry.mul(
    vec3(ARROW_THICKNESS, ARROW_THICKNESS, float(ARROW_MAX_LENGTH).mul(lengthScale)),
  );
  const cellCenter = vec3(float(cx), float(cy), float(cz)).add(0.5).div(GRID_SIZE);
  material.positionNode = (calcLookAtMatrix(direction) as TslNode)
    .mul(local)
    .mul(active)
    .add(cellCenter);

  // Same |v| ramp as the points view (cool -> hot).
  material.colorNode = mix(
    vec3(0.13, 0.32, 0.85),
    vec3(1.0, 0.45, 0.06),
    smoothstep(0.0, SPEED_FULL_SCALE, speed),
  );

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven objects (research Pitfall 5)
  mesh.visible = false; // toggled by the Debug folder checkbox
  return mesh;
}
