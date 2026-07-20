import * as THREE from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  Loop as _Loop,
  abs,
  cameraProjectionMatrix,
  cameraViewMatrix,
  ceil,
  clamp,
  cross,
  dot,
  exp,
  float,
  instanceIndex,
  int,
  ivec2,
  max,
  min,
  mix,
  normalize,
  pmremTexture,
  positionGeometry,
  pow,
  reflect,
  refract,
  screenCoordinate,
  screenUV,
  sqrt,
  texture,
  textureLoad,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { MlsMpmSimulator } from '../sim/mlsMpmSimulator';
import { createBasin } from './basin';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

// @types/three lags the r185 object-form Loop (same boundary loosening as
// mlsMpmSimulator.ts).
const Loop = _Loop as unknown as (...args: unknown[]) => void;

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
/** Dynamic filter radius cap (Splash fluidRender.ts L54). */
const MAX_FILTER_SIZE = 50;
/** Keep in sync with the sun in main.ts — drives the composite specular. */
const SUN_DIR = new THREE.Vector3(2.5, 4, 1.5).normalize();
/** Oil IOR 1.47 → Schlick F0 = ((1.47−1)/(1.47+1))² ≈ 0.036. */
const F0 = 0.036;
const IOR_ETA = 1 / 1.47;

export class FluidSurface {
  /** SSF target scale relative to canvas CSS pixels (Debug knob). */
  ssfScale = 1.0;

  /** Sphere-impostor radius in world units. Inter-particle spacing at rest is
   * ≈ 0.007 (research Pitfall 1), so the default slightly overlaps spheres. */
  readonly spriteRadiusUniform = uniform(0.008);

  // Narrow-range filter knobs (research Open Question 2: the four coupling
  // knobs — radius, threshold, mu, blur size — all live in Debug). The
  // thresholds are RADIUS-RELATIVE (Pitfall 1, the make-or-break rescale):
  // Splash's literals are depthThreshold = 10×radius and mu = 3×radius
  // (narrowRangeFilter.wgsl L31-32, radius 0.6 in its ~64-unit world), so the
  // same ratios reproduce its tuning in our [0,1] world at any radius.
  /** Narrow-range window half-width, in particle radii (Splash: 10). */
  readonly depthThresholdRatioUniform = uniform(10);
  /** High-outlier clamp offset, in particle radii (Splash: 3). */
  readonly muRatioUniform = uniform(3);
  /** Gaussian support scale in the projected-size formula (Splash: 12). */
  blurFilterSize = 12;

  /** (blurFilterSize · diameter · 0.05 · h/2) / tan(fov/2) — recomputed
   * per frame CPU-side (fluidRender.ts L67). */
  private readonly projectedParticleConstantUniform = uniform(1);
  /** 1/P[0][0], 1/P[1][1] — view-position reconstruction from linear depth. */
  private readonly invP00Uniform = uniform(1);
  private readonly invP11Uniform = uniform(1);
  /** Sun direction in view space (composite specular). */
  private readonly lightDirViewUniform = uniform(new THREE.Vector3(0, 1, 0));
  /** View→world rotation (reflection direction into the environment). */
  private readonly cameraToWorldUniform = uniform(new THREE.Matrix3());
  /** Scene camera near/far — linearizes sceneRT's perspective depth for the
   * wall-occlusion compare. */
  private readonly cameraNearUniform = uniform(0.01);
  private readonly cameraFarUniform = uniform(10);

  /** Basin scene (color + depth) — refraction/occlusion source for the
   * 02-04 golden composite; the preview composite reads its color. */
  private readonly sceneRT: THREE.RenderTarget;
  /** Positive view-space fluid depth (r32float), cleared to DEPTH_CLEAR.
   * Has its own depth attachment; wall occlusion comes from a depth-only
   * basin copy rendered first in the sprite scene (sharing sceneRT's
   * DepthTexture across two targets breaks r185's WebGPU backend on
   * resize — destroyed-texture validation errors). */
  private readonly depthRT: THREE.RenderTarget;
  /** Ping-pong partner for the separable filter passes (r32float, no depth). */
  private readonly tmpRT: THREE.RenderTarget;
  /** Accumulated fluid thickness (r16float — HalfFloatType sidesteps the
   * float32-blendable feature for additive blending, exactly as Splash does).
   * HALF the SSF resolution (thicknessDivisor, perf-ladder step 3 knob). */
  private readonly thicknessRT: THREE.RenderTarget;
  /** Ping-pong partner for the separable thickness Gaussian blur. */
  private readonly thicknessTmpRT: THREE.RenderTarget;

  /** Thickness target divisor relative to SSF res (2 = half; ladder: 4). */
  thicknessDivisor = 2;

  /** Debug: composite shows the blurred thickness as grayscale (Task 1
   * verification aid; harmless to keep — costs one select). */
  readonly debugThicknessUniform = uniform(0);

  // Golden-oil look knobs (research A6: artistic, verified visually in UAT).
  /** Beer–Lambert density multiplier on sigmaGold = (0.12, 0.55, 1.6). */
  readonly absorptionDensityUniform = uniform(1);
  /** Refraction UV-offset scale. Splash's 3 lives in its ~64-unit world
   * (view-space exit-point projection); the same trick in our [0,1] world
   * rescales to ~3/64 ≈ 0.05 (structural world-scale rescale, Pitfall 1). */
  readonly refractionStrengthUniform = uniform(0.05);

  private readonly spriteScene: THREE.Scene;
  private readonly thicknessScene: THREE.Scene;
  private readonly spriteGeometry: THREE.InstancedBufferGeometry;
  private readonly compositeQuad: THREE.QuadMesh;
  /** Thickness Gaussian blur passes: X (thicknessRT→thicknessTmpRT),
   * Y (thicknessTmpRT→thicknessRT). */
  private readonly thicknessBlurQuadX: THREE.QuadMesh;
  private readonly thicknessBlurQuadY: THREE.QuadMesh;
  /** Narrow-range filter passes: X (depthRT→tmpRT), Y (tmpRT→depthRT),
   * 2D A (depthRT→tmpRT), 2D B (tmpRT→depthRT). */
  private readonly filterQuadX: THREE.QuadMesh;
  private readonly filterQuadY: THREE.QuadMesh;
  private readonly filterQuad2DA: THREE.QuadMesh;
  private readonly filterQuad2DB: THREE.QuadMesh;

  /** depthRT/sceneRT pixel size — composite maps screenUV → texel coords. */
  private readonly texSizeUniform = uniform(new THREE.Vector2(1, 1));

  private lastW = 1;
  private lastH = 1;
  private readonly clearColor = new THREE.Color(DEPTH_CLEAR, DEPTH_CLEAR, DEPTH_CLEAR);
  private readonly prevClearColor = new THREE.Color();

  /**
   * @param envTexture PMREM texture for oil reflections (RoomEnvironment,
   *   generated in main.ts). null → procedural gradient fallback (A7).
   */
  constructor(sim: MlsMpmSimulator, envTexture: THREE.Texture | null = null) {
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

    this.tmpRT = new THREE.RenderTarget(1, 1, {
      format: THREE.RedFormat,
      type: THREE.FloatType,
      depthBuffer: false,
    });

    // r16float: additive-blendable in core WebGPU (no float32-blendable) and
    // sampler-filterable — the composite samples it bilinearly so the half-res
    // upscale stays smooth.
    this.thicknessRT = new THREE.RenderTarget(1, 1, {
      format: THREE.RedFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    this.thicknessTmpRT = new THREE.RenderTarget(1, 1, {
      format: THREE.RedFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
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

    // --- Thickness pass: same billboards, half-res additive ----------------
    // Splash thicknessMap.wgsl: each sprite adds 0.05·sqrt(1−r²) into an
    // r16float target with additive blending, no depth test (all fluid
    // contributes, walls handled by the composite's scene-depth occlusion).
    // Fresh TSL nodes (varyings are per-material graphs — do not share).
    const thicknessMaterial = new THREE.MeshBasicNodeMaterial();
    thicknessMaterial.fog = false;
    thicknessMaterial.transparent = true;
    // Additive "src one, dst one" (Splash thicknessMap). NOT THREE's
    // AdditiveBlending: that uses srcFactor=SrcAlpha, which Dawn rejects on an
    // r-only target ("reading alpha but it is missing from fragment output").
    thicknessMaterial.blending = THREE.CustomBlending;
    thicknessMaterial.blendEquation = THREE.AddEquation;
    thicknessMaterial.blendSrc = THREE.OneFactor;
    thicknessMaterial.blendDst = THREE.OneFactor;
    thicknessMaterial.depthTest = false;
    thicknessMaterial.depthWrite = false;
    {
      const tViewCenter = (cameraViewMatrix as TslNode).mul(
        vec4(particle.get('position'), 1),
      ).xyz;
      const vTCorner: TslNode = varying((positionGeometry as TslNode).xy.mul(2));
      const tCornerOffset = vec3(
        (positionGeometry as TslNode).xy.mul(this.spriteRadiusUniform.mul(2)),
        0,
      );
      (thicknessMaterial as TslNode).vertexNode = (
        cameraProjectionMatrix as TslNode
      ).mul(vec4(tViewCenter.add(tCornerOffset), 1));
      thicknessMaterial.colorNode = Fn(() => {
        const r2 = vTCorner.dot(vTCorner).toVar('r2');
        Discard(r2.greaterThan(1));
        return vec4(sqrt(float(1).sub(r2)).mul(0.05), 0, 0, 1);
      })();
    }
    const thicknessSprites = new THREE.Mesh(geometry, thicknessMaterial);
    thicknessSprites.frustumCulled = false;
    this.thicknessScene = new THREE.Scene();
    this.thicknessScene.add(thicknessSprites);

    // Separable 15-tap Gaussian blur (ONE X+Y round, Splash's schedule),
    // ping-pong at the thickness resolution.
    const makeThicknessBlur = (
      srcTexture: THREE.Texture,
      dir: 'x' | 'y',
    ): THREE.MeshBasicNodeMaterial => {
      const m = new THREE.MeshBasicNodeMaterial();
      m.depthTest = false;
      m.depthWrite = false;
      m.fog = false;
      (m as TslNode).fragmentNode = Fn(() => {
        const coord = ivec2((screenCoordinate as TslNode).xy).toVar('coord');
        const sum = (textureLoad(srcTexture, coord) as TslNode).r.toVar('sum');
        const wsum = float(1).toVar('wsum');
        const sigmaSquareInv = 1 / (2 * 4 * 4); // sigma = 4, 15 taps
        Loop(
          { start: int(1), end: int(7), type: 'int', name: 'i', condition: '<=' },
          ({ i }: TslNode) => {
            const gw = float(i.mul(i)).negate().mul(sigmaSquareInv).exp().toVar('gw');
            const off = (dir === 'x' ? ivec2(i, int(0)) : ivec2(int(0), i)).toVar('off');
            const a = (textureLoad(srcTexture, coord.sub(off)) as TslNode).r;
            const b = (textureLoad(srcTexture, coord.add(off)) as TslNode).r;
            sum.addAssign(a.add(b).mul(gw));
            wsum.addAssign(gw.mul(2));
          },
        );
        return vec4(sum.div(wsum), 0, 0, 1);
      })();
      return m;
    };
    this.thicknessBlurQuadX = new THREE.QuadMesh(
      makeThicknessBlur(this.thicknessRT.texture, 'x'),
    );
    this.thicknessBlurQuadY = new THREE.QuadMesh(
      makeThicknessBlur(this.thicknessTmpRT.texture, 'y'),
    );

    // --- Narrow-range depth filter (Truong & Yuksel 2018) -----------------
    // Faithful TSL port of Splash narrowRangeFilter.wgsl (155 lines, fetched
    // and read): dynamic Gaussian radius from the projected particle size,
    // low-outlier rejection, high-outlier clamping to depth+mu, thresholds
    // widening as valid samples arrive. No wgslFn needed (research A3).

    // Shared clamp/widen block — one narrow-range decision per sample s,
    // zeroing the pass's weight PAIR on rejection exactly as the WGSL does.
    const narrowRange = (
      s: TslNode,
      wA: TslNode,
      wB: TslNode,
      tLow: TslNode,
      tHigh: TslNode,
      higherDepthBound: TslNode,
      depthThreshold: TslNode,
    ): void => {
      If(s.lessThan(tLow), () => {
        wA.assign(0);
        wB.assign(0);
      }).Else(() => {
        If(s.greaterThan(tHigh), () => {
          s.assign(higherDepthBound);
        }).Else(() => {
          tLow.assign(min(tLow, s.sub(depthThreshold)));
          tHigh.assign(max(tHigh, s.add(depthThreshold)));
        });
      });
    };

    const makeFilterMaterial = (
      srcTexture: THREE.Texture,
      mode: 'x' | 'y' | '2d',
    ): THREE.MeshBasicNodeMaterial => {
      const m = new THREE.MeshBasicNodeMaterial();
      m.depthTest = false;
      m.depthWrite = false;
      m.fog = false;
      (m as TslNode).fragmentNode = Fn(() => {
        const load = (c: TslNode): TslNode =>
          abs((textureLoad(srcTexture, c) as TslNode).r);
        const coord = ivec2((screenCoordinate as TslNode).xy).toVar('coord');
        const depth = load(coord).toVar('depth');
        const result = depth.toVar('result');
        If(depth.lessThan(BACKGROUND_DEPTH), () => {
          const filterSize = (min as TslNode)(
            int(MAX_FILTER_SIZE),
            int(ceil(this.projectedParticleConstantUniform.div(depth))),
          ).toVar('filterSize');
          const sigma = float(filterSize).div(2).toVar('sigma');
          const sigmaSquareInv = float(1).div(sigma.mul(sigma).mul(2)).toVar('ssi');
          const depthThreshold = this.spriteRadiusUniform
            .mul(this.depthThresholdRatioUniform)
            .toVar('depthThreshold');
          const higherDepthBound = depth
            .add(this.spriteRadiusUniform.mul(this.muRatioUniform))
            .toVar('higherDepthBound');
          const sum = depth.toVar('sum');
          const wsum = float(1).toVar('wsum');
          if (mode === '2d') {
            // blur2D branch: fixed 2-ring cleanup for separable streaks.
            const tLow = depth.sub(depthThreshold).toVar('tLow');
            const tHigh = depth.add(depthThreshold).toVar('tHigh');
            Loop(
              { start: int(1), end: int(2), type: 'int', name: 'r', condition: '<=' },
              ({ r }: TslNode) => {
                Loop(
                  { start: int(0), end: r.mul(2), type: 'int', name: 'i', condition: '<' },
                  ({ i }: TslNode) => {
                    const ri = r.sub(i).toVar('ri');
                    const gw = float(r.mul(r))
                      .negate()
                      .add(float(ri.mul(ri)))
                      .mul(sigmaSquareInv)
                      .exp()
                      .toVar('gw');
                    const offA = ivec2(r, ri).toVar('offA');
                    const offB = ivec2(ri, r).toVar('offB');
                    const sX = load(coord.sub(offA)).toVar('sX');
                    const sY = load(coord.add(offA)).toVar('sY');
                    const sZ = load(coord.sub(offB)).toVar('sZ');
                    const sW = load(coord.add(offB)).toVar('sW');
                    const wx = gw.toVar('wx');
                    const wy = gw.toVar('wy');
                    const wz = gw.toVar('wz');
                    const ww = gw.toVar('ww');
                    narrowRange(sX, wx, wy, tLow, tHigh, higherDepthBound, depthThreshold);
                    narrowRange(sY, wx, wy, tLow, tHigh, higherDepthBound, depthThreshold);
                    narrowRange(sZ, wz, ww, tLow, tHigh, higherDepthBound, depthThreshold);
                    narrowRange(sW, wz, ww, tLow, tHigh, higherDepthBound, depthThreshold);
                    sum.addAssign(
                      sX.mul(wx).add(sY.mul(wy)).add(sZ.mul(wz)).add(sW.mul(ww)),
                    );
                    wsum.addAssign(wx.add(wy).add(wz).add(ww));
                  },
                );
              },
            );
          } else {
            // Separable 1D branch: both directions per iteration, each with
            // its own widening threshold state (WGSL L42-80).
            const tLowX = depth.sub(depthThreshold).toVar('tLowX');
            const tHighX = depth.add(depthThreshold).toVar('tHighX');
            const tLowY = depth.sub(depthThreshold).toVar('tLowY');
            const tHighY = depth.add(depthThreshold).toVar('tHighY');
            Loop(
              { start: int(1), end: filterSize, type: 'int', name: 'i', condition: '<=' },
              ({ i }: TslNode) => {
                const gw = float(i.mul(i)).negate().mul(sigmaSquareInv).exp().toVar('gw');
                const off = (mode === 'x' ? ivec2(i, int(0)) : ivec2(int(0), i)).toVar('off');
                const sX = load(coord.sub(off)).toVar('sX');
                const sY = load(coord.add(off)).toVar('sY');
                const wx = gw.toVar('wx');
                const wy = gw.toVar('wy');
                narrowRange(sX, wx, wy, tLowX, tHighX, higherDepthBound, depthThreshold);
                narrowRange(sY, wx, wy, tLowY, tHighY, higherDepthBound, depthThreshold);
                sum.addAssign(sX.mul(wx).add(sY.mul(wy)));
                wsum.addAssign(wx.add(wy));
              },
            );
          }
          result.assign(sum.div(wsum));
        });
        return vec4(result, 0, 0, 1);
      })();
      return m;
    };

    this.filterQuadX = new THREE.QuadMesh(makeFilterMaterial(this.depthRT.texture, 'x'));
    this.filterQuadY = new THREE.QuadMesh(makeFilterMaterial(this.tmpRT.texture, 'y'));
    this.filterQuad2DA = new THREE.QuadMesh(makeFilterMaterial(this.depthRT.texture, '2d'));
    this.filterQuad2DB = new THREE.QuadMesh(makeFilterMaterial(this.tmpRT.texture, '2d'));

    // --- Golden-oil composite (task 2) ------------------------------------
    // Single QuadMesh pass to screen: view position from the SMOOTHED depth,
    // edge-robust fwd/bwd difference-select normals (02-03, kept as-is),
    // then refraction into sceneRT, Beer–Lambert golden absorption, Fresnel
    // (oil IOR 1.47), specular, wall-depth occlusion, environment reflection.
    const compositeMaterial = new THREE.MeshBasicNodeMaterial();
    compositeMaterial.depthTest = false;
    compositeMaterial.depthWrite = false;
    compositeMaterial.colorNode = Fn(() => {
      const uv = (screenUV as TslNode).toVar('uv');
      const coord = ivec2(uv.mul(this.texSizeUniform)).toVar('coord');
      const d = (textureLoad(this.depthRT.texture, coord) as TslNode).r.toVar('d');
      const outColor = vec3(
        (textureLoad(this.sceneRT.texture, coord) as TslNode).rgb,
      ).toVar('outColor');
      // Wall occlusion: positive view depth of the basin scene at this pixel.
      // Where a wall sits in FRONT of the fluid (filter bleed at silhouettes;
      // the depth-only occluder handles the bulk), keep the scene color.
      const sceneDepthRaw = (
        textureLoad(this.sceneRT.depthTexture as THREE.DepthTexture, coord) as TslNode
      ).r.toVar('sceneDepthRaw');
      const near = this.cameraNearUniform;
      const far = this.cameraFarUniform;
      const sceneViewDepth = near
        .mul(far)
        .div(far.sub(sceneDepthRaw.mul(far.sub(near))))
        .toVar('sceneViewDepth');
      If(d.lessThan(BACKGROUND_DEPTH).and(sceneViewDepth.greaterThan(d)), () => {
        // View position from positive linear depth for a standard perspective
        // projection (fluid.wgsl computeViewPosFromUVDepth, simplified):
        // x = ndc.x·d/P00, y = ndc.y·d/P11, z = -d; uv is top-left origin.
        const viewPosAt = (uvN: TslNode, depthN: TslNode): TslNode =>
          (vec3 as TslNode)(
            uvN.x.mul(2).sub(1).mul(depthN).mul(this.invP00Uniform),
            float(1).sub(uvN.y.mul(2)).mul(depthN).mul(this.invP11Uniform),
            depthN.negate(),
          );
        const loadD = (c: TslNode): TslNode =>
          abs((textureLoad(this.depthRT.texture, c) as TslNode).r);
        const texel = vec2(1).div(this.texSizeUniform).toVar('texel');
        const surfacePos = viewPosAt(uv, d).toVar('surfacePos');
        const du = vec2(texel.x, 0);
        const dv = vec2(0, texel.y);
        const ddx = viewPosAt(uv.add(du), loadD(coord.add(ivec2(1, 0))))
          .sub(surfacePos)
          .toVar('ddx');
        const ddy = viewPosAt(uv.add(dv), loadD(coord.add(ivec2(0, 1))))
          .sub(surfacePos)
          .toVar('ddy');
        const ddx2 = surfacePos
          .sub(viewPosAt(uv.sub(du), loadD(coord.sub(ivec2(1, 0)))))
          .toVar('ddx2');
        const ddy2 = surfacePos
          .sub(viewPosAt(uv.sub(dv), loadD(coord.sub(ivec2(0, 1)))))
          .toVar('ddy2');
        // Pick the smaller-|Δz| side — kills silhouette normal streaks.
        If(abs(ddx.z).greaterThan(abs(ddx2.z)), () => {
          ddx.assign(ddx2);
        });
        If(abs(ddy.z).greaterThan(abs(ddy2.z)), () => {
          ddy.assign(ddy2);
        });
        const normal = normalize(cross(ddx, ddy)).negate().toVar('normal');

        const rayDir = normalize(surfacePos).toVar('rayDir');
        // .level(0): explicit-LOD sample — textureSample (implicit derivatives)
        // is illegal in this non-uniform branch (WGSL derivative_uniformity).
        const thickness = (texture(this.thicknessRT.texture, uv) as TslNode)
          .level(0)
          .r.toVar('thickness');

        // Fresnel Schlick, F0 = 0.036 (oil IOR 1.47).
        const cosTheta = max(dot(normal, rayDir.negate()), 0).toVar('cosTheta');
        const fresnel = clamp(
          float(F0).add(float(1 - F0).mul(pow(float(1).sub(cosTheta), 5))),
          0,
          1,
        ).toVar('fresnel');

        // Refraction: sample the basin scene at a thickness-scaled UV offset
        // along the refracted ray (Splash's offset trick, world-rescaled).
        const refrDir = (refract as TslNode)(rayDir, normal, IOR_ETA).toVar('refrDir');
        const refrUV = clamp(
          uv.add(refrDir.xy.mul(thickness).mul(this.refractionStrengthUniform)),
          0,
          1,
        ).toVar('refrUV');
        const background = vec3(
          (texture(this.sceneRT.texture, refrUV) as TslNode).level(0).rgb,
        ).toVar('background');

        // Beer–Lambert golden absorption: blue ≫ green ≫ red → golden transmit.
        const sigmaGold = vec3(0.12, 0.55, 1.6)
          .mul(this.absorptionDensityUniform)
          .toVar('sigmaGold');
        const transmittance = exp(sigmaGold.mul(thickness).negate()).toVar('trans');
        // In-scatter: absorbed light re-emerges as golden body color — without
        // this, absorption over the dark basin can only go muddy, never gold.
        const scatter = float(1)
          .sub(exp(sigmaGold.g.mul(thickness).negate()))
          .toVar('scatter');
        const refracted = background
          .mul(transmittance)
          .add(vec3(0.72, 0.46, 0.1).mul(scatter))
          .toVar('refracted');

        // Environment reflection: RoomEnvironment PMREM (or gradient fallback).
        const reflDirView = (reflect as TslNode)(rayDir, normal).toVar('reflDirView');
        const reflDirWorld = (this.cameraToWorldUniform as TslNode)
          .mul(reflDirView)
          .toVar('reflDirWorld');
        const reflColor = (
          envTexture !== null
            ? // explicit level 0: outside a lighting context there is no
              // builder.context.getTextureLevel — null level crashes setup.
              vec3((pmremTexture as TslNode)(envTexture, reflDirWorld, float(0)))
            : mix(
                vec3(0.28, 0.24, 0.2),
                vec3(0.82, 0.88, 0.98),
                clamp(reflDirWorld.y.mul(0.5).add(0.5), 0, 1),
              )
        ).toVar('reflColor');

        // Specular glint from the fixed sun.
        const lightDir = this.lightDirViewUniform;
        const halfVec = normalize((lightDir as TslNode).sub(rayDir)).toVar('halfVec');
        const specular = pow(max(dot(halfVec, normal), 0), 300).toVar('specular');

        outColor.assign(
          mix(refracted, reflColor, fresnel).add(vec3(specular)),
        );
      });
      // Task-1 debug: visualize the blurred thickness (bilinear half-res
      // upscale — r16float is filterable, screenUV orientation matches RT).
      If(this.debugThicknessUniform.greaterThan(0.5), () => {
        const th = (texture(this.thicknessRT.texture, uv) as TslNode).level(0).r;
        outColor.assign(vec3(th));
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
   * w/h are canvas CSS pixels (main.ts passes clamped viewport sizes). */
  resize(w: number, h: number): void {
    this.lastW = w;
    this.lastH = h;
    const rw = Math.max(1, Math.round(w * this.ssfScale));
    const rh = Math.max(1, Math.round(h * this.ssfScale));
    this.sceneRT.setSize(rw, rh);
    this.depthRT.setSize(rw, rh);
    this.tmpRT.setSize(rw, rh);
    this.texSizeUniform.value.set(rw, rh);
    const tw = Math.max(1, Math.round(rw / this.thicknessDivisor));
    const th = Math.max(1, Math.round(rh / this.thicknessDivisor));
    this.thicknessRT.setSize(tw, th);
    this.thicknessTmpRT.setSize(tw, th);
  }

  /** Release every SSF render target + geometry (device-loss / recovery teardown). */
  dispose(): void {
    this.sceneRT.dispose();
    this.depthRT.dispose();
    this.tmpRT.dispose();
    this.thicknessRT.dispose();
    this.thicknessTmpRT.dispose();
    this.spriteGeometry.dispose();
  }

  /** Per-frame CPU-side uniform refresh (camera + knobs are live). */
  private updatePerFrame(camera: THREE.PerspectiveCamera): void {
    const diameter = 2 * (this.spriteRadiusUniform.value as number);
    // Splash fluidRender.ts L67 — h is the FILTER target height in pixels.
    this.projectedParticleConstantUniform.value =
      (this.blurFilterSize * diameter * 0.05 * (this.depthRT.height / 2)) /
      Math.tan((camera.fov * Math.PI) / 360);
    const pe = camera.projectionMatrix.elements;
    this.invP00Uniform.value = 1 / pe[0];
    this.invP11Uniform.value = 1 / pe[5];
    this.lightDirViewUniform.value.copy(SUN_DIR).transformDirection(camera.matrixWorldInverse);
    this.cameraToWorldUniform.value.setFromMatrix4(camera.matrixWorld);
    this.cameraNearUniform.value = camera.near;
    this.cameraFarUniform.value = camera.far;
  }

  /** Surface-mode frame: sceneRT → depth sprites → composite to screen.
   * Called ONLY in surface mode — particle mode never reaches any SSF pass
   * (REND-02: the toggle is a frame-loop branch, not a visibility flag). */
  render(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): void {
    this.updatePerFrame(camera);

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

    // 2b. Thickness: half-res additive accumulation (cleared to 0), then ONE
    // separable Gaussian blur round — blurred result ends back in thicknessRT.
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.thicknessRT);
    renderer.render(this.thicknessScene, camera);
    renderer.setClearColor(this.prevClearColor, prevClearAlpha);
    renderer.setRenderTarget(this.thicknessTmpRT);
    this.thicknessBlurQuadX.render(renderer);
    renderer.setRenderTarget(this.thicknessRT);
    this.thicknessBlurQuadY.render(renderer);

    // 3. Narrow-range filter (Splash fluidRender.ts L629-651 schedule):
    // 2 iterations of separable 1D X→Y, then the small 2D pass twice —
    // the smoothed depth ends up back in depthRT.
    for (let iter = 0; iter < 2; iter++) {
      renderer.setRenderTarget(this.tmpRT);
      this.filterQuadX.render(renderer);
      renderer.setRenderTarget(this.depthRT);
      this.filterQuadY.render(renderer);
    }
    renderer.setRenderTarget(this.tmpRT);
    this.filterQuad2DA.render(renderer);
    renderer.setRenderTarget(this.depthRT);
    this.filterQuad2DB.render(renderer);

    // 4. Composite to screen.
    renderer.setRenderTarget(null);
    this.compositeQuad.render(renderer);
  }
}
