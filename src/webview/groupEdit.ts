// Group editing math for the gizmo (E3): where each selected node goes under the gizmo's transform, and
// which node is a node's left/right mirror partner. Pure (three.js math only), unit-tested.
import * as THREE from 'three';

export type Vec3 = [number, number, number];

export const mirrorX = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

/**
 * A node's new position when the gizmo, which started at `pivot` with orientation `q0` and unit scale, now has
 * `position` / `quaternion` / `scale`. The offset from the pivot is expressed in the gizmo's starting axes,
 * scaled along them, then rotated by the current orientation. With q0 = identity this is "scale, rotate, move".
 */
export function groupTransform(
  t: { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 },
  pivot: Vec3,
  p0: Vec3,
  q0: THREE.Quaternion = new THREE.Quaternion(),
): Vec3 {
  const v = new THREE.Vector3(p0[0] - pivot[0], p0[1] - pivot[1], p0[2] - pivot[2])
    .applyQuaternion(q0.clone().invert())
    .multiply(t.scale)
    .applyQuaternion(t.quaternion)
    .add(t.position);
  return [v.x, v.y, v.z];
}

/**
 * The selection's own axes: principal axes of the nodes' spread (largest first), as a right-handed rotation.
 * Signs are chosen so each axis leans towards the vehicle's +X, +Y, +Z where it can, so the frame is stable.
 * Fewer than 2 distinct points, or no clear spread, gives the vehicle axes.
 */
export function selectionAxes(points: readonly Vec3[]): THREE.Quaternion {
  if (points.length < 2) return new THREE.Quaternion();
  const c = [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k]!, 0) / points.length);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of points) {
    const d = [p[0] - c[0]!, p[1] - c[1]!, p[2] - c[2]!];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] = C[3 * i + j]! + d[i]! * d[j]!;
  }
  const { values, vectors } = eigenSym3(C);
  const order = [0, 1, 2].sort((a, b) => values[b]! - values[a]!);
  if (values[order[0]!]! < 1e-12) return new THREE.Quaternion();
  const axis = (k: number) => new THREE.Vector3(vectors[k]![0], vectors[k]![1], vectors[k]![2]).normalize();
  const x = axis(order[0]!);
  let y = axis(order[1]!);
  // flat or linear spreads: the minor axes are arbitrary, so prefer vehicle-aligned ones
  if (values[order[1]!]! < 1e-9 * values[order[0]!]!) {
    const up = Math.abs(x.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    y = up.clone().cross(x).normalize();
  }
  const lean = (v: THREE.Vector3) => {
    const k = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];
    const m = k.indexOf(Math.max(...k));
    if ([v.x, v.y, v.z][m]! < 0) v.negate();
  };
  lean(x);
  lean(y);
  y.sub(x.clone().multiplyScalar(y.dot(x))).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Eigen decomposition of a symmetric 3x3 (row-major) by Jacobi rotations. vectors[k] belongs to values[k]. */
export function eigenSym3(m: readonly number[]): { values: number[]; vectors: number[][] } {
  const a = [[m[0]!, m[1]!, m[2]!], [m[3]!, m[4]!, m[5]!], [m[6]!, m[7]!, m[8]!]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!);
    if (off < 1e-15) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(a[p]![q]!) < 1e-18) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1);
      const sn = t * cs;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!;
        const akq = a[k]![q]!;
        a[k]![p] = cs * akp - sn * akq;
        a[k]![q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!;
        const aqk = a[q]![k]!;
        a[p]![k] = cs * apk - sn * aqk;
        a[q]![k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!;
        const vkq = v[k]![q]!;
        v[k]![p] = cs * vkp - sn * vkq;
        v[k]![q] = sn * vkp + cs * vkq;
      }
    }
  }
  return { values: [a[0]![0]!, a[1]![1]!, a[2]![2]!], vectors: [0, 1, 2].map((k) => [v[0]![k]!, v[1]![k]!, v[2]![k]!]) };
}

const SWAP: Record<string, string> = { l: 'r', r: 'l', L: 'R', R: 'L' };

/**
 * The node mirrored across x = 0 from node `i`, among `candidates` (indices into ids/pos):
 * by name first (one l<->r swap, last position first: "f1l" <-> "f1r", "polSpot2l" <-> "polSpot2r"),
 * else the node at (-x, y, z) within 1 mm. Centre nodes (x = 0) have none.
 */
export function mirrorPartner(i: number, ids: readonly string[], pos: readonly number[], candidates: readonly number[]): number | undefined {
  if (Math.abs(pos[3 * i]!) < 1e-4) return undefined;
  const byId = new Map<string, number>();
  for (const c of candidates) byId.set(ids[c]!, c);
  const id = ids[i]!;
  for (let k = id.length - 1; k >= 0; k--) {
    const s = SWAP[id[k]!];
    if (!s) continue;
    const j = byId.get(id.slice(0, k) + s + id.slice(k + 1));
    // the partner must sit on the other side, or the swap hit an unrelated letter
    if (j !== undefined && j !== i && Math.sign(pos[3 * j]!) === -Math.sign(pos[3 * i]!)) return j;
  }
  for (const c of candidates) {
    if (c === i) continue;
    if (Math.hypot(pos[3 * c]! + pos[3 * i]!, pos[3 * c + 1]! - pos[3 * i + 1]!, pos[3 * c + 2]! - pos[3 * i + 2]!) < 1e-3) return c;
  }
  return undefined;
}

/**
 * Names of the part mirrored to `name`: one l/r swap ("etk800_door_L" -> "etk800_door_R", "fender_l" ->
 * "fender_r"), last position first. The caller keeps the ones that exist.
 */
export function mirrorPartNames(name: string): string[] {
  const out: string[] = [];
  for (let k = name.length - 1; k >= 0; k--) {
    const s = SWAP[name[k]!];
    // only a letter standing alone between separators or at the end counts (L in "_L", not in "Lightbar")
    const before = k === 0 || /[^a-zA-Z]/.test(name[k - 1]!);
    const after = k === name.length - 1 || /[^a-zA-Z]/.test(name[k + 1]!);
    if (s && before && after) out.push(name.slice(0, k) + s + name.slice(k + 1));
  }
  return out;
}

/** Centre of the given nodes. */
export function centre(nodes: readonly number[], pos: readonly number[]): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (const i of nodes) for (let k = 0; k < 3; k++) c[k] = c[k]! + pos[3 * i + k]! / nodes.length;
  return c;
}
