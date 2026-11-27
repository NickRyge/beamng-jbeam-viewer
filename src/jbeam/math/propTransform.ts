/**
 * Rest orientation of RELOCATED props (baseTranslation), derived from vanilla data
 * (test/integration/steerfit.probe.test.ts):
 *
 * etk800 uses the same ref nodes (f5l, f5r, dsh5) and baseRotation {-5,0,180} for its in-place
 * wheel (modelled in place) and for common wheels steer_01a..05a (modelled flat at the origin,
 * placed with baseTranslation). In game they face the driver identically. This formula reproduces
 * the in-place wheel for all 6 common wheels to within ~2°:
 *
 *   M = F · Rx(-bx) · Rz(-bz) · Ry(+by) · Rx(+90°)
 *
 * - F = [X, Y⊥, X×Y] (right-handed): X towards idX, Y towards idY (orthogonalised to X).
 * - Rx/Ry/Rz are standard right-handed active rotations. The angle signs follow the docs'
 *   "intrinsic Euler -X -Z +Y". The sign of y is unverified (vanilla data had y = 0).
 * - Rx(90°) is a fixed axis swap: the mesh's +Z (e.g. a wheel's face) points along the frame's Y.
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
  const R = mul3(mul3(rotX(-b.x), rotZ(-b.z)), rotY(b.y));
  return mul3(mul3(propRotationFrame(ref, xp, yp), R), rotX(90));
}

/**
 * baseRotationGlobal (docs: "intrinsic Euler +Y +Z +X", world space). Assumed to use the same
 * fixed Rx(90°) axis swap as the local form. Not yet verified against vanilla data.
 */
export function globalPropRotation(g: { x: number; y: number; z: number }): M3 {
  return mul3(mul3(mul3(rotY(g.y), rotZ(g.z)), rotX(g.x)), rotX(90));
}
