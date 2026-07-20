import { cross, int, max, min, normalize, select, step, vec3, vec4 } from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type TslNode = any;

// Analytic local-frame SDFs + quaternion TSL helpers (research Pattern 4 /
// Code Examples). Plain TSL — vec3/vec4 arithmetic plus cross — no wgslFn.
// Consumers: rigidIntegrate (03-01), solidScatter sample rejection and the
// g2p particle-vs-body pushout (03-02), the Phase 4 shape builder.

// --- Quaternion helpers ----------------------------------------------------

/** Rotate vector v by unit quaternion q (xyzw):
 * v + 2·cross(q.xyz, cross(q.xyz, v) + q.w·v). */
export const rotateByQuat = (q: TslNode, v: TslNode): TslNode =>
  v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

/** Conjugate (= inverse for unit quaternions): rotate-by-conjugate is the
 * world→local transform. */
export const quatConjugate = (q: TslNode): TslNode => vec4(q.xyz.negate(), q.w);

/** Hamilton product a·b (both xyzw). Used by the quaternion integration step
 * q' = normalize(q + 0.5·dt·qMul(vec4(ω,0), q)). */
export const qMul = (a: TslNode, b: TslNode): TslNode =>
  vec4(
    a.xyz.mul(b.w).add(b.xyz.mul(a.w)).add(cross(a.xyz, b.xyz)),
    a.w.mul(b.w).sub(a.xyz.dot(b.xyz)),
  );

// --- Signed distance functions (body LOCAL frame, Quilez canonical) --------
//
// shapeType: 0 = sphere (shapeParams.x = radius), 1 = box (shapeParams.xyz =
// half-extents). Params in normalized [0,1] world units, matching positions.
//
// Phase 4 primitives (documented now, implemented with the builder):
//   capsule (y-axis, half-height h, radius r):
//     length(p − vec3(0, clamp(p.y, −h, h), 0)) − r
//   cylinder (radius r, half-height h):
//     d = vec2(length(p.xz) − r, abs(p.y) − h)
//     min(max(d.x, d.y), 0) + length(max(d, 0))

/** Signed distance from local-frame point p to the shape surface (< 0 inside). */
export const sdfLocal = (shapeType: TslNode, shapeParams: TslNode, p: TslNode): TslNode => {
  const sphere = p.length().sub(shapeParams.x);
  // Quilez box: q = abs(p) − b; length(max(q,0)) + min(max(q.x,max(q.y,q.z)), 0)
  const q = p.abs().sub(shapeParams.xyz);
  const box = max(q, vec3(0))
    .length()
    .add(min(max(q.x, max(q.y, q.z)), 0));
  // select evaluates both operands (no branch) — fine: the unselected lane's
  // value is discarded, NaNs included.
  return select(shapeType.equal(int(0)), sphere, box);
};

/** Local-frame SDF gradient (outward normal direction).
 * Sphere: normalize(p). Box: sign of the dominant component of q = |p| − b
 * (face normal; ties at edges/corners normalize to the diagonal). */
export const sdfGradLocal = (
  shapeType: TslNode,
  shapeParams: TslNode,
  p: TslNode,
): TslNode => {
  const sphereGrad = normalize(p);
  const q = p.abs().sub(shapeParams.xyz);
  const boxGrad = normalize(
    vec3(
      step(max(q.y, q.z), q.x),
      step(max(q.x, q.z), q.y),
      step(max(q.x, q.y), q.z),
    ).mul(p.sign()),
  );
  return select(shapeType.equal(int(0)), sphereGrad, boxGrad);
};
