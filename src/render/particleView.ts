import * as THREE from 'three/webgpu';
import { instanceIndex, mix, smoothstep, vec3 } from 'three/tsl';
import { MlsMpmSimulator, NUM_PARTICLES } from '../sim/mlsMpmSimulator';

/**
 * Debug points view: pure consumer of the particle storage buffer
 * (flow's PointRenderer pattern) — zero CPU readback. Colored by |v|
 * on a cool->hot ramp.
 */
export function createParticleView(sim: MlsMpmSimulator): THREE.Points {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3, false));
  geometry.instanceCount = NUM_PARTICLES; // kept in sync with the runtime count slider by main.ts

  const material = new THREE.PointsNodeMaterial();
  const particle = sim.particleBuffer.element(instanceIndex);
  material.positionNode = particle.get('position');
  // Velocity is stored in grid units/s (official unit system); collapse/slosh
  // speeds are O(10-60), rest is ~0.
  const speed = particle.get('velocity').length();
  material.colorNode = mix(
    vec3(0.13, 0.32, 0.85), // cool: slow
    vec3(1.0, 0.45, 0.06), // hot: fast
    smoothstep(0.0, 30.0, speed),
  );

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false; // mandatory on every buffer-driven object (research Pitfall 5)
  return points;
}
