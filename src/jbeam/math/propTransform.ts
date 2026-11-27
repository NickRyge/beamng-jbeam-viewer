/**
 * Rest orientation of RELOCATED props (baseTranslation), fitted to two independent ground truths:
 *
 *   M = F · Rx(-90°) · Rx(-bx) · Rz(-bz) · Ry(-by)
 *
 * - F = [X, Y⊥, X×Y] (right-handed): X towards idX, Y towards idY (orthogonalised to X).
 * - Rx(-90°) is a fixed axis swap: the mesh's +Z maps onto the frame's +Y. The Euler rotations
 *   then act in the MESH's axes. So bz is a spin about the mesh's own Z (a yaw when the frame's Y
 *   is vertical), not about the frame's Z.
 * - Rx/Ry/Rz are standard right-handed active rotations.
 *
 * Evidence:
 * 1. Vanilla steering wheels (test/integration/steerfit.probe.test.ts). etk800 uses the same ref
 *    nodes (f5l, f5r, dsh5) and baseRotation {-5,0,180} for its in-place wheel and for the common
 *    wheels steer_01a..05a (modelled flat at the origin). All 6 land within ~2° of the in-place
 *    wheel (dish and spokes).
 * 2. The police spotlight (test/integration/spotfit.probe.test.ts). Its frame's Y is vertical and
 *    baseRotation is {0, -177.109, -45}. The stand mesh hangs below its origin, yet stands up in
 *    game. Only this form stands it upright (up·M(-Z) = 0.999). With Ry(-by), the 2.89° short of
 *    180° cancels the 2.9° slope of the ref nodes, so the author's tuned value only makes sense
 *    with this sign. The previous form (swap on the mesh side) tilted it ~42°.
 *
 * M applies to the mesh's object-local geometry (its own pivot), not to the modelled placement.
 */
import type { Vec3 } from './nodeTransform';

export type M3 = number[]; // row-major 3x3

const RAD = Math.PI / 180;

export function rotX(deg: number): M3 {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
export function rotY(deg: number): M3 {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
export function rotZ(deg: number): M3 {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

export function mul3(a: M3, b: M3): M3 {
  const r: M3 = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return r;
}

export function apply3(m: M3, v: Vec3): Vec3 {
  return [m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2], m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2], m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2]];
}

/** Row-major -> column-major (three.js Matrix3/Matrix4 order). */
export function toColumnMajor(m: M3): number[] {
  return [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function norm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Right-handed prop rotation frame [X, Y⊥, X×Y] as row-major columns. */
export function propRotationFrame(ref: Vec3, xp: Vec3, yp: Vec3): M3 {
  const X = norm(sub(xp, ref));
  const Z = norm(cross(X, norm(sub(yp, ref))));
  const Y = cross(Z, X);
  return [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]];
}

/** Rest orientation of a relocated prop (row-major). */
export function relocatedPropRotation(ref: Vec3, xp: Vec3, yp: Vec3, base: { x: number; y: number; z: number } | undefined): M3 {
  const b = base ?? { x: 0, y: 0, z: 0 };
  const R = mul3(mul3(rotX(-b.x), rotZ(-b.z)), rotY(-b.y));
  return mul3(mul3(propRotationFrame(ref, xp, yp), rotX(-90)), R);
}

/**
 * baseRotationGlobal (world space): Ry(y) · Rz(-z) · Rx(x). That is the docs' order "+Y +Z +X", but Z
 * is negated, as in the local form.
 * Fitted on 220 SPOTLIGHT props across 11 vanilla vehicles (test/integration/lightfit2.probe.test.ts):
 * local +Y points forward/backward for front/rear lights (188/205), side signals point outward
 * (10/10; this needs the negated Z), and head/tail lights are near-horizontal (144/155).
 * No other order and sign combination scores higher.
 */
export function globalPropRotation(g: { x: number; y: number; z: number }): M3 {
  return mul3(mul3(rotY(g.y), rotZ(-g.z)), rotX(g.x));
}

/**
 * Direction a SPOTLIGHT shines: local +Y of its rest rotation (global or ref-frame form).
 * Verified on 72/74 vanilla lights (global form) and 7/8 police-mod lights (ref-frame form; the
 * 8th is a corner light angled ~50° outwards).
 */
export function lightDirection(rot: M3): Vec3 {
  return apply3(rot, [0, 1, 0]);
}
