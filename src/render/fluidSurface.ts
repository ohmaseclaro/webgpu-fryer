import * as THREE from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  float,
  instanceIndex,
  ivec2,
  max,
  positionGeometry,
  screenUV,
  sqrt,
  textureLoad,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import { MlsMpmSimulator } from '../sim/mlsMpmSimulator';
import { createBasin } from './basin';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

// Screen-space fluid renderer (REND-01/REND-02 front half) — a TSL port of
// matsuoka-601/Splash's pipeline: sphere-impostor depth sprites into an
// r32float target, then (plan 02-03 task 2) the narrow-range depth filter,
// then a preview composite. This class is the SINGLE owner of every SSF
// render target and pass (research Pitfall 7): targets are allocated here
// once and resized ONLY through resize().
//
// Targets are sized at canvas CSS size × ssfScale (default 1.0 ≡ pixelRatio
// 1 — Splash's own choice, research Pitfall 6): the smoothed surface hides
// the resolution and the composite upscales fine.

/** Cleared into depthRT's color: "no fluid here". Filter/composite treat
 * anything ≥ 1e4 as background (Splash narrowRangeFilter.wgsl L22). */
const DEPTH_CLEAR = 1e6;
const BACKGROUND_DEPTH = 1e4;

export class FluidSurface {
  /** SSF target scale relative to canvas CSS pixels (Debug knob). */
  ssfScale = 1.0;

  /** Sphere-impostor radius in world units. Inter-particle spacing at rest is
   * ≈ 0.007 (research Pitfall 1), so the default slightly overlaps spheres. */
  readonly spriteRadiusUniform = uniform(0.008);

  /** Basin scene (color + depth) — refraction/occlusion source for the
   * 02-04 golden composite; the preview composite reads its color. */
  private readonly sceneRT: THREE.RenderTarget;
  /** Positive view-space fluid depth (r32float), cleared to DEPTH_CLEAR.
   * Has its own depth attachment; wall occlusion comes from a depth-only
   * basin copy rendered first in the sprite scene (sharing sceneRT's
   * DepthTexture across two targets breaks r185's WebGPU backend on
   * resize — destroyed-texture validation errors). */
  private readonly depthRT: THREE.RenderTarget;

  private readonly spriteScene: THREE.Scene;
  private readonly spriteGeometry: THREE.InstancedBufferGeometry;
  private readonly compositeQuad: THREE.QuadMesh;

  /** depthRT/sceneRT pixel size — composite maps screenUV → texel coords. */
  private readonly texSizeUniform = uniform(new THREE.Vector2(1, 1));

  private lastW = 1;
  private lastH = 1;
  private readonly clearColor = new THREE.Color(DEPTH_CLEAR, DEPTH_CLEAR, DEPTH_CLEAR);
  private readonly prevClearColor = new THREE.Color();

  constructor(sim: MlsMpmSimulator) {
    // --- Render targets (allocated once; sized via resize()) --------------
    this.sceneRT = new THREE.RenderTarget(1, 1, { depthBuffer: true });
    const sceneDepth = new THREE.DepthTexture(1, 1);
    sceneDepth.type = THREE.FloatType; // depth32float
    this.sceneRT.depthTexture = sceneDepth;

    this.depthRT = new THREE.RenderTarget(1, 1, {
      format: THREE.RedFormat,
      type: THREE.FloatType,
      depthBuffer: true,
    });

    // --- Depth sprite pass: instanced camera-facing quads -----------------
    // Splash depthMap.wgsl ported to TSL: vertex places corners at
    // viewPos + corner·diameter, fragment writes the sphere's positive
    // view-space depth (color) and its true clip depth (frag_depth).
    const plane = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = plane.index;
    geometry.setAttribute('position', plane.getAttribute('position'));
    geometry.instanceCount = sim.numParticles;
    this.spriteGeometry = geometry;

    const material = new THREE.MeshBasicNodeMaterial();
    material.fog = false;

    const particle = sim.particleBuffer.element(instanceIndex);
    const viewCenter = (cameraViewMatrix as TslNode).mul(
      vec4(particle.get('position'), 1),
    ).xyz;
    const vViewCenter: TslNode = varying(viewCenter);
    // Sprite-space corner in [-1,1] (PlaneGeometry positions are [-0.5,0.5]).
    const vCorner: TslNode = varying((positionGeometry as TslNode).xy.mul(2));

    const diameter = this.spriteRadiusUniform.mul(2);
    const cornerOffset = vec3((positionGeometry as TslNode).xy.mul(diameter), 0);
    (material as TslNode).vertexNode = (cameraProjectionMatrix as TslNode).mul(
      vec4(viewCenter.add(cornerOffset), 1),
    );

    // Sphere point in view space: center + normal·radius, normal from the
    // sprite UV (depthMap.wgsl L67-75). Discard corners outside the circle.
    material.colorNode = Fn(() => {
      const r2 = vCorner.dot(vCorner).toVar('r2');
      Discard(r2.greaterThan(1));
      const nz = sqrt(float(1).sub(r2));
      const spherePos = vViewCenter.add(
        vec3(vCorner.x, vCorner.y, nz).mul(this.spriteRadiusUniform),
      );
      return vec4(spherePos.z.negate(), 0, 0, 1); // positive view depth
    })();

    // True sphere clip depth (depthMap.wgsl L75-79) so impostors z-test
    // against each other and the basin as real spheres, not flat quads.
    (material as TslNode).depthNode = Fn(() => {
      const r2 = vCorner.dot(vCorner);
      const nz = sqrt(max(float(1).sub(r2), 0)); // NaN guard; corners discard anyway
      const spherePos = vViewCenter.add(
        vec3(vCorner.x, vCorner.y, nz).mul(this.spriteRadiusUniform),
      );
      const clip = (cameraProjectionMatrix as TslNode).mul(vec4(spherePos, 1));
      return clip.z.div(clip.w);
    })();

    const sprites = new THREE.Mesh(geometry, material);
    sprites.frustumCulled = false; // mandatory on buffer-driven meshes (Pitfall 5)
    this.spriteScene = new THREE.Scene();
    this.spriteScene.add(sprites);

    // Depth-only basin occluder: renders FIRST (renderOrder -1) so sprite
    // fragments behind a wall z-fail and the pixel keeps DEPTH_CLEAR —
    // correct z-order against the basin with zero depth-texture sampling.
    const occluderMaterial = new THREE.MeshBasicNodeMaterial();
    occluderMaterial.colorWrite = false;
    const occluder = createBasin();
    occluder.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.material = occluderMaterial;
        mesh.renderOrder = -1;
      }
    });
    this.spriteScene.add(occluder);

    // --- Preview composite (task 1: raw depth shading) --------------------
    // Replaced by the shaded-normals preview in task 2, then the golden
    // composite in 02-04. Reads depthRT via textureLoad (no filtering — no
    // float32-filterable dependency), backgrounds show the basin scene.
    const compositeMaterial = new THREE.MeshBasicNodeMaterial();
    compositeMaterial.depthTest = false;
    compositeMaterial.depthWrite = false;
    compositeMaterial.colorNode = Fn(() => {
      const coord = ivec2((screenUV as TslNode).mul(this.texSizeUniform));
      const d = (textureLoad(this.depthRT.texture, coord) as TslNode).r.toVar('d');
      const outColor = vec3(
        (textureLoad(this.sceneRT.texture, coord) as TslNode).rgb,
      ).toVar('outColor');
      If(d.lessThan(BACKGROUND_DEPTH), () => {
        // Depth-shaded impostors: near bright → far dark across the orbit
        // range (camera distance 1–3 from the basin center).
        const shade = clamp(float(3.4).sub(d).div(2.4), 0.05, 1.0);
        outColor.assign(vec3(shade));
      });
      return vec4(outColor, 1);
    })();
    this.compositeQuad = new THREE.QuadMesh(compositeMaterial);
  }

  /** Keep the sprite instance count in sync with the runtime count slider. */
  setParticleCount(n: number): void {
    this.spriteGeometry.instanceCount = n;
  }

  /** Change the SSF target scale (Debug knob) — reallocates via resize(). */
  setScale(s: number): void {
    this.ssfScale = s;
    this.resize(this.lastW, this.lastH);
  }

  /** THE single resize entry point for every SSF target (Pitfall 7).
   * w/h are canvas CSS pixels (main.ts passes window.innerWidth/Height). */
  resize(w: number, h: number): void {
    this.lastW = w;
    this.lastH = h;
    const rw = Math.max(1, Math.round(w * this.ssfScale));
    const rh = Math.max(1, Math.round(h * this.ssfScale));
    this.sceneRT.setSize(rw, rh);
    this.depthRT.setSize(rw, rh);
    this.texSizeUniform.value.set(rw, rh);
  }

  /** Surface-mode frame: sceneRT → depth sprites → composite to screen.
   * Called ONLY in surface mode — particle mode never reaches any SSF pass
   * (REND-02: the toggle is a frame-loop branch, not a visibility flag). */
  render(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): void {
    // 1. Basin scene (points hidden by main.ts in surface mode).
    renderer.setRenderTarget(this.sceneRT);
    renderer.render(scene, camera);

    // 2. Depth sprites. Color cleared to DEPTH_CLEAR; the depth-only basin
    // occluder renders first so walls occlude fluid.
    renderer.getClearColor(this.prevClearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(this.clearColor, 1);
    renderer.setRenderTarget(this.depthRT);
    renderer.render(this.spriteScene, camera);
    renderer.setClearColor(this.prevClearColor, prevClearAlpha);

    // 3. Composite to screen.
    renderer.setRenderTarget(null);
    this.compositeQuad.render(renderer);
  }
}
