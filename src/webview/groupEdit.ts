// Group editing math for the gizmo (E3): where each selected node goes under the gizmo's transform, and
// which node is a node's left/right mirror partner. Pure (three.js math only), unit-tested.
import * as THREE from 'three';

export type Vec3 = [number, number, number];

export const mirrorX = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];

/**
 * A node's new position when the gizmo, which started at `pivot` with no rotation and unit scale, now has
 * `position` / `quaternion` / `scale`: pivot-relative offset, scaled, rotated, moved.
 */
export function groupTransform(t: { position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3 }, pivot: Vec3, p0: Vec3): Vec3 {
  const v = new THREE.Vector3(p0[0] - pivot[0], p0[1] - pivot[1], p0[2] - pivot[2]).multiply(t.scale).applyQuaternion(t.quaternion).add(t.position);
  return [v.x, v.y, v.z];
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

/** Centre of the given nodes. */
export function centre(nodes: readonly number[], pos: readonly number[]): Vec3 {
  const c: Vec3 = [0, 0, 0];
  for (const i of nodes) for (let k = 0; k < 3; k++) c[k] = c[k]! + pos[3 * i + k]! / nodes.length;
  return c;
}
