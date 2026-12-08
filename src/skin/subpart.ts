// Skin editor: draw on part of a mesh (a "subpart"). A clipped group can show on only some of a part's skin-UV
// triangles. The project keeps each chosen triangle as a point of the skin sheet: its UV centroid, moved into the
// 0..1 tile like the mask draws it (partPath). On opening, a point picks every triangle of the part with that
// centroid (triangles sharing the same UV give the same point: they show the same bit of the skin anyway), or,
// when the mesh changed since, the triangle the point lies in. Pure, no three.js.
// Triangle lists are the editor's skin-UV triangles of one part: u, v × 3 per triangle, v down like the image.
import type { Px } from './transform';

/** Digits a stored point keeps (1e-5 of the sheet: a 20th of a pixel at 8192 wide). */
const DIGITS = 1e5;
const round = (x: number) => Math.round(x * DIGITS) / DIGITS;

/** Triangle i's centroid in the 0..1 tile (the point the project stores for it). */
export function triKey(t: ArrayLike<number>, i: number): [number, number] {
  const o = i * 6;
  const u = (t[o]! + t[o + 2]! + t[o + 4]!) / 3;
  const v = (t[o + 1]! + t[o + 3]! + t[o + 5]!) / 3;
  return [round(u - Math.floor(u)), round(v - Math.floor(v))];
}

const keyText = (u: number, v: number) => `${Math.round(u * DIGITS)},${Math.round(v * DIGITS)}`;

/** A part's triangles found by their stored point, and their links (shared corners) for select-linked. */
export class PartTris {
  readonly count: number;
  private readonly byKey = new Map<string, number[]>();
  private links?: number[][];
  constructor(readonly tris: Float32Array) {
    this.count = Math.floor(tris.length / 6);
    for (let i = 0; i < this.count; i++) {
      const [u, v] = triKey(tris, i);
      const k = keyText(u, v);
      const l = this.byKey.get(k);
      if (l) l.push(i);
      else this.byKey.set(k, [i]);
    }
  }

  /** The triangles stored points stand for: each point's own triangles, else the triangles it lies in. */
  select(points: readonly number[]): Set<number> {
    const out = new Set<number>();
    for (let j = 0; j + 1 < points.length; j += 2) {
      const u = points[j]!;
      const v = points[j + 1]!;
      const own = this.byKey.get(keyText(u, v));
      if (own) for (const i of own) out.add(i);
      else for (const i of this.containing(u, v)) out.add(i);
    }
    return out;
  }

  /** The stored points of a set of triangles (one per distinct point, in triangle order). */
  points(sel: Iterable<number>): number[] {
    const seen = new Set<string>();
    const out: number[] = [];
    for (const i of [...sel].sort((a, b) => a - b)) {
      if (i < 0 || i >= this.count) continue;
      const [u, v] = triKey(this.tris, i);
      const k = keyText(u, v);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(u, v);
    }
    return out;
  }

  /** The triangles whose stored point is (u, v) exactly (none: []). */
  withKey(u: number, v: number): number[] {
    return this.byKey.get(keyText(u, v)) ?? [];
  }

  /** Every triangle with the same stored point as triangle i (the same bit of the skin). */
  twins(i: number): number[] {
    const [u, v] = triKey(this.tris, i);
    return this.byKey.get(keyText(u, v)) ?? [i];
  }

  /** The triangles holding the point (u, v) of the 0..1 tile (each triangle moved into the tile like the mask). */
  containing(u: number, v: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.count; i++) {
      const c = this.corners(i);
      if (inTri(u, v, c)) out.push(i);
    }
    return out;
  }

  /**
   * The triangles a round brush touches: centre (u, v) in the 0..1 tile, radius r in sheet heights (the flat view
   * shows u stretched by `aspect`, so the brush is round on screen).
   */
  brush(u: number, v: number, r: number, aspect: number): number[] {
    const out: number[] = [];
    const cx = u * aspect;
    for (let i = 0; i < this.count; i++) {
      const c = this.corners(i);
      const p: Px[] = [
        [c[0] * aspect, c[1]],
        [c[2] * aspect, c[3]],
        [c[4] * aspect, c[5]],
      ];
      if (circleHitsTri(cx, v, r, p)) out.push(i);
    }
    return out;
  }

  /** The connected piece triangle i is on: triangles sharing corners (the same UV), as the skin sheet shows them. */
  linked(i: number): number[] {
    if (!this.links) {
      const byCorner = new Map<string, number[]>();
      const t = this.tris;
      for (let k = 0; k < this.count; k++) {
        for (let c = 0; c < 3; c++) {
          const key = keyText(t[k * 6 + c * 2]!, t[k * 6 + c * 2 + 1]!);
          const l = byCorner.get(key);
          if (l) l.push(k);
          else byCorner.set(key, [k]);
        }
      }
      this.links = Array.from({ length: this.count }, () => [] as number[]);
      for (const l of byCorner.values()) for (const a of l) for (const b of l) if (a !== b) this.links[a]!.push(b);
    }
    if (i < 0 || i >= this.count) return [];
    const seen = new Set([i]);
    const todo = [i];
    while (todo.length) {
      for (const n of this.links[todo.pop()!]!) {
        if (seen.has(n)) continue;
        seen.add(n);
        todo.push(n);
      }
    }
    return [...seen].sort((a, b) => a - b);
  }

  /** The chosen triangles as a triangle list (for the mask and the overlay). */
  subset(sel: Iterable<number>): Float32Array {
    const ids = [...sel].filter((i) => i >= 0 && i < this.count).sort((a, b) => a - b);
    const out = new Float32Array(ids.length * 6);
    ids.forEach((i, j) => out.set(this.tris.subarray(i * 6, i * 6 + 6), j * 6));
    return out;
  }

  /** Triangle i's corners moved into the 0..1 tile (by its centroid's tile, like partPath). */
  private corners(i: number): [number, number, number, number, number, number] {
    const t = this.tris;
    const o = i * 6;
    const ox = Math.floor((t[o]! + t[o + 2]! + t[o + 4]!) / 3);
    const oy = Math.floor((t[o + 1]! + t[o + 3]! + t[o + 5]!) / 3);
    return [t[o]! - ox, t[o + 1]! - oy, t[o + 2]! - ox, t[o + 3]! - oy, t[o + 4]! - ox, t[o + 5]! - oy];
  }
}

function inTri(x: number, y: number, c: ArrayLike<number>): boolean {
  const d = (c[2]! - c[0]!) * (c[5]! - c[1]!) - (c[4]! - c[0]!) * (c[3]! - c[1]!);
  if (d === 0) return false;
  const s = ((x - c[0]!) * (c[5]! - c[1]!) - (c[4]! - c[0]!) * (y - c[1]!)) / d;
  const r = ((c[2]! - c[0]!) * (y - c[1]!) - (x - c[0]!) * (c[3]! - c[1]!)) / d;
  return s >= 0 && r >= 0 && s + r <= 1;
}

/** Does a circle touch a triangle (the centre inside it, or an edge within r)? */
export function circleHitsTri(x: number, y: number, r: number, p: readonly Px[]): boolean {
  if (inTri(x, y, [p[0]![0], p[0]![1], p[1]![0], p[1]![1], p[2]![0], p[2]![1]])) return true;
  for (let k = 0; k < 3; k++) {
    const a = p[k]!;
    const b = p[(k + 1) % 3]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    const s = len ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len)) : 0;
    const ex = a[0] + s * dx - x;
    const ey = a[1] + s * dy - y;
    if (ex * ex + ey * ey <= r * r) return true;
  }
  return false;
}

/**
 * A subpart's points on the other side of the car: each point goes through `place` (in image pixels, like the
 * layer mirror; points it can't place are left out) and lands in the 0..1 tile. Each distinct point once.
 */
export function mirrorPoints(points: readonly number[], place: (p: Px) => Px | undefined, W: number, H: number): number[] {
  const out: number[] = [];
  const seen = new Set<string>();
  for (let j = 0; j + 1 < points.length; j += 2) {
    const q = place([points[j]! * W, points[j + 1]! * H]);
    if (!q) continue;
    let u = q[0] / W;
    let v = q[1] / H;
    u = round(u - Math.floor(u));
    v = round(v - Math.floor(v));
    const k = keyText(u, v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(u, v);
  }
  return out;
}
