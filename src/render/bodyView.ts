import * as THREE from 'three/webgpu';
import { float, instanceIndex, int, positionGeometry, select } from 'three/tsl';
import { MAX_BODIES, MlsMpmSimulator } from '../sim/mlsMpmSimulator';
import { rotateByQuat } from '../sim/sdf';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

/**
 * Instanced rigid-body mesh — pure consumer of the GPU body buffer (the
 * particleView zero-readback pattern plus quaternion rotation, research
 * Pattern 7). One sphere geometry, MAX_BODIES instances; inactive slots
 * scale to 0 (the velocity-arrows hide trick).
 *
 * CRITICAL placement (Pitfall 7): the caller adds this mesh to the MAIN
 * scene, which fluidSurface renders into sceneRT (color + DepthTexture) —
 * submerged parts refract through the oil and surface-piercing parts occlude
 * the fluid via the existing composite depth test. Zero SSF pipeline changes.
 */
export function createBodyView(sim: MlsMpmSimulator): THREE.Mesh {
  const sphere = new THREE.SphereGeometry(1, 32, 16);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = sphere.index;
  geometry.setAttribute('position', sphere.getAttribute('position'));
  geometry.setAttribute('normal', sphere.getAttribute('normal'));
  geometry.setAttribute('uv', sphere.getAttribute('uv'));
  geometry.instanceCount = MAX_BODIES;

  // Light/saturated material (02-04 carry-forward): the basin interior is
  // dark, so a bright body is what makes the submerged-half refraction read.
  const material = new THREE.MeshStandardNodeMaterial({
    color: 0xff6a3d,
    roughness: 0.35,
    metalness: 0,
  });

  const body = sim.bodyBuffer.element(instanceIndex);
  // Sphere radius lives in shapeParams.x (normalized units); alive=0 → scale 0.
  const scale = select(
    body.get('alive').equal(int(1)),
    body.get('shapeParams').x,
    float(0),
  );
  material.positionNode = rotateByQuat(
    body.get('quaternion'),
    (positionGeometry as TslNode).mul(scale),
  ).add(body.get('position'));
  // Normals stay unrotated — visually identical for a uniform sphere (its
  // normal field is rotation-invariant); revisit with the Phase 4 box/shapes.

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven meshes (Pitfall 5)
  return mesh;
}
