import * as THREE from 'three/webgpu';
import {
  float,
  instanceIndex,
  int,
  normalGeometry,
  positionGeometry,
  select,
  transformNormalToView,
  vec3,
} from 'three/tsl';
import { MAX_BODIES, MlsMpmSimulator } from '../sim/mlsMpmSimulator';
import { rotateByQuat } from '../sim/sdf';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

/**
 * Instanced rigid-body meshes — pure consumers of the GPU body buffer (the
 * particleView zero-readback pattern plus quaternion rotation, research
 * Pattern 7). One instanced mesh per shape type (sphere + box); inactive /
 * other-shape slots scale to 0 (the velocity-arrows hide trick).
 *
 * CRITICAL placement (Pitfall 7): the caller adds this group to the MAIN
 * scene, which fluidSurface renders into sceneRT (color + DepthTexture) —
 * submerged parts refract through the oil and surface-piercing parts occlude
 * the fluid via the existing composite depth test. Zero SSF pipeline changes.
 */
export function createBodyView(sim: MlsMpmSimulator): THREE.Group {
  const group = new THREE.Group();
  group.add(createSphereMesh(sim));
  group.add(createBoxMesh(sim));
  return group;
}

function createSphereMesh(sim: MlsMpmSimulator): THREE.Mesh {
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
  // Sphere radius lives in shapeParams.x; alive=0 or non-sphere → scale 0.
  const scale = select(
    body.get('alive').equal(int(1)).and(body.get('shapeType').equal(int(0))),
    body.get('shapeParams').x,
    float(0),
  );
  material.positionNode = rotateByQuat(
    body.get('quaternion'),
    (positionGeometry as TslNode).mul(scale),
  ).add(body.get('position'));
  // Normals stay unrotated — visually identical for a uniform sphere (its
  // normal field is rotation-invariant).

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven meshes (Pitfall 5)
  return mesh;
}

function createBoxMesh(sim: MlsMpmSimulator): THREE.Mesh {
  // Unit cube spanning [-1,1]³ so scale = half-extents (normalized) matches
  // shapeParams.xyz — the same convention as the sphere's unit-radius mesh.
  const box = new THREE.BoxGeometry(2, 2, 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = box.index;
  geometry.setAttribute('position', box.getAttribute('position'));
  geometry.setAttribute('normal', box.getAttribute('normal'));
  geometry.setAttribute('uv', box.getAttribute('uv'));
  geometry.instanceCount = MAX_BODIES;

  const material = new THREE.MeshStandardNodeMaterial({
    color: 0xff6a3d,
    roughness: 0.35,
    metalness: 0,
  });

  const body = sim.bodyBuffer.element(instanceIndex);
  // Half-extents in shapeParams.xyz; alive=0 or non-box → scale 0.
  const scale = select(
    body.get('alive').equal(int(1)).and(body.get('shapeType').equal(int(1))),
    body.get('shapeParams').xyz,
    vec3(0),
  );
  material.positionNode = rotateByQuat(
    body.get('quaternion'),
    (positionGeometry as TslNode).mul(scale),
  ).add(body.get('position'));
  // Box normals must rotate with the body — tumbling is invisible without it
  // (sphere path left normals unrotated; that only works for spheres).
  material.normalNode = transformNormalToView(
    rotateByQuat(body.get('quaternion'), normalGeometry as TslNode),
  );

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven meshes (Pitfall 5)
  return mesh;
}
