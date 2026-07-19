import * as THREE from 'three/webgpu';
import { instanceIndex, mix, select, smoothstep, uniform, vec3 } from 'three/tsl';
import { MlsMpmSimulator } from '../sim/mlsMpmSimulator';

export interface ParticleView {
  points: THREE.Points;
  /** 0 = |v| ramp, 1 = temperature ramp. Uniform-driven select — toggling
   * never rebuilds the material (research Anti-Patterns). */
  colorModeUniform: { value: number };
}

/**
 * Debug points view: pure consumer of the particle storage buffer
 * (flow's PointRenderer pattern) — zero CPU readback. Colored by |v|
 * on a cool->hot ramp, or by temperature (HEAT-05 heatmap mode).
 */
export function createParticleView(sim: MlsMpmSimulator): ParticleView {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3, false));
  geometry.instanceCount = sim.numParticles; // kept in sync with the runtime count slider by main.ts

  const material = new THREE.PointsNodeMaterial();
  const particle = sim.particleBuffer.element(instanceIndex);
  material.positionNode = particle.get('position');

  // Velocity is stored in grid units/s (official unit system); collapse/slosh
  // speeds are O(10-60), rest is ~0.
  const speed = particle.get('velocity').length();
  const velocityColor = mix(
    vec3(0.13, 0.32, 0.85), // cool: slow
    vec3(1.0, 0.45, 0.06), // hot: fast
    smoothstep(0.0, 30.0, speed),
  );

  // Temperature ramp over normalized T: deep blue -> gold -> red-orange.
  const t = particle.get('temperature');
  const temperatureColor = mix(
    mix(
      vec3(0.02, 0.09, 0.38), // deep blue: ambient
      vec3(1.0, 0.72, 0.15), // gold: warm
      smoothstep(0.0, 0.6, t),
    ),
    vec3(1.0, 0.27, 0.04), // red-orange: hot
    smoothstep(0.6, 1.0, t),
  );

  const colorModeUniform = uniform(0, 'int');
  material.colorNode = select(colorModeUniform.equal(1), temperatureColor, velocityColor);

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false; // mandatory on every buffer-driven object (research Pitfall 5)
  return { points, colorModeUniform };
}
