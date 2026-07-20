import * as THREE from 'three/webgpu';
import {
  float,
  instanceIndex,
  positionGeometry,
  select,
} from 'three/tsl';
import { MAX_BUBBLES, MlsMpmSimulator } from '../sim/mlsMpmSimulator';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

/**
 * Instanced vapor-bubble meshes — pure consumers of the GPU bubble buffer
 * (the bodyView zero-readback pattern, research Pattern / Code Example 5).
 *
 * CRITICAL placement: the caller adds this mesh to the MAIN scene, which
 * fluidSurface renders into sceneRT — so the composite refracts bubbles and
 * applies Beer-Lambert golden absorption for free. Zero SSF pipeline changes.
 */
export function createBubbleView(sim: MlsMpmSimulator): THREE.Mesh {
  const proto = new THREE.IcosahedronGeometry(1, 1); // 80 tris; plenty at this size
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = proto.index;
  geometry.setAttribute('position', proto.getAttribute('position'));
  geometry.setAttribute('normal', proto.getAttribute('normal'));
  geometry.instanceCount = MAX_BUBBLES;

  // Bright + slightly emissive: the golden absorption is strong at depth and
  // will swallow a dark bubble (Pitfall 8 / bodyView lesson).
  const material = new THREE.MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: 0.05,
    metalness: 0,
    emissive: 0x223344,
    emissiveIntensity: 0.4,
  });

  const bub = sim.bubbleBuffer.element(instanceIndex);
  const scale = select(bub.get('life').greaterThan(0), bub.get('radius'), float(0));
  material.positionNode = (positionGeometry as TslNode).mul(scale).add(bub.get('position'));

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // mandatory on buffer-driven meshes
  return mesh;
}
