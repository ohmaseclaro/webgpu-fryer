import * as THREE from 'three/webgpu';
import { clamp, int, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';
import { GRID_SIZE, MlsMpmSimulator } from '../sim/mlsMpmSimulator';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

/**
 * HEAT-05: grid-temperature cross-section — a z-normal plane through the
 * basin center whose fragments map world position → cell index → gridTempNew
 * (velocityView's index arithmetic, decimation-free). Pure buffer consumer,
 * zero readback. Toggled via `visible` from the Debug folder; default off.
 *
 * Empty cells render dark because thermalKernel writes 0 into gridTempNew for
 * mass ≈ 0 cells (research Pitfall 8b) — the view does NOT invent its own
 * masking; the deep-blue ramp floor at T = 0 IS the dark empty/ambient color.
 */
export function createTempSliceView(sim: MlsMpmSimulator): THREE.Mesh {
  // Unit plane in xy, positioned at the basin center → world x/y span [0,1]
  // on the z = 0.5 slice.
  const geometry = new THREE.PlaneGeometry(1, 1);
  // depthTest off + late renderOrder: the slice is a debug heatmap — without
  // this the near half of the particle cloud occludes the fluid band and the
  // convection-cell structure the view exists to show is illegible.
  const material = new THREE.MeshBasicNodeMaterial({
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    // transparent pass (opacity stays 1): the particle Points draw in the
    // transparent pass, so the slice must live there too for renderOrder to
    // put it on top.
    transparent: true,
  });

  // World position → cell index (same arithmetic as velocityView, without the
  // decimation). Clamp keeps edge fragments from indexing off-grid.
  const p = clamp(positionWorld, vec3(0.0), vec3(0.9999));
  const cx = int(p.x.mul(GRID_SIZE));
  const cy = int(p.y.mul(GRID_SIZE));
  const cz = int(GRID_SIZE / 2); // fixed center slice, z-normal
  const cellPtr = cx
    .mul(int(GRID_SIZE * GRID_SIZE))
    .add(cy.mul(int(GRID_SIZE)))
    .add(cz);

  const t = (sim.gridTempNew as TslNode).element(cellPtr);

  // Same deep-blue → gold → red-orange ramp as particleView's temperature mode.
  material.colorNode = mix(
    mix(
      vec3(0.02, 0.09, 0.38), // deep blue: ambient / empty (T = 0)
      vec3(1.0, 0.72, 0.15), // gold: warm
      smoothstep(0.0, 0.6, t),
    ),
    vec3(1.0, 0.27, 0.04), // red-orange: hot
    smoothstep(0.6, 1.0, t),
  );

  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 10; // draw after the scene so depthTest-off overlays cleanly
  mesh.position.set(0.5, 0.5, 0.5);
  mesh.frustumCulled = false; // mandatory on buffer-driven objects (research Pitfall 5)
  mesh.visible = false; // toggled by the Debug folder checkbox
  return mesh;
}
