// Guides (rulers) on the flat skin: straight lines a user drags out of the rulers along the flat view's edges,
// turned to any angle if wanted, that moved shapes, dragged points and new shapes snap to. They are saved in the
// project (SkinDoc.guides) but never drawn into the skin. Pure: the editor (src/webview/skinTools.ts) draws them,
// drags them and asks snapDelta where a move should land. docs/texture-editor-spec.md, "Guides and snapping".
import type { Px, PxBox } from './transform';

/** A guide: the endless line through `at` (UV) at `angle` (radians, clockwise in image pixels; 0 = horizontal, π/2 = vertical). */
export interface SkinGuide {
  id: string;
  at: [number, number];
  angle: number;
}

/** Guides further from each other in angle than this can both hold one move (a corner on two guides at once). */
const CROSS_MIN = Math.sin((20 * Math.PI) / 180);

/** An angle as the guide's own range [0, π): a line at θ and at θ + π is the same line. */
export function normAngle(a: number): number {
  const r = a % Math.PI;
  const out = r < 0 ? r + Math.PI : r;
  // a hair under π is horizontal again
  return Math.PI - out < 1e-9 ? 0 : out;
}

/** The guide in image pixels: a point on it and its unit normal. */
function line(g: SkinGuide, W: number, H: number): { p: Px; n: Px } {
  return { p: [g.at[0] * W, g.at[1] * H], n: [-Math.sin(g.angle), Math.cos(g.angle)] };
}

/** How far a pixel point is from a guide (signed, along its normal). */
export function guideDistance(g: SkinGuide, q: Px, W: number, H: number): number {
  const { p, n } = line(g, W, H);
  return (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1];
}

/** The guide nearest a pixel point, if one is within `tol` pixels. */
export function guideAt(guides: readonly SkinGuide[], q: Px, tol: number, W: number, H: number): SkinGuide | undefined {
  let best: SkinGuide | undefined;
  let bd = tol;
  for (const g of guides) {
    const d = Math.abs(guideDistance(g, q, W, H));
    if (d <= bd) {
      bd = d;
      best = g;
    }
  }
  return best;
}

/** What a box snaps with: its corners, the middles of its edges and its centre (so edges and centre meet guides). */
export function snapPointsOf(b: PxBox): Px[] {
  const xs = [b[0], (b[0] + b[2]) / 2, b[2]];
  const ys = [b[1], (b[1] + b[3]) / 2, b[3]];
  return xs.flatMap((x) => ys.map((y) => [x, y] as Px));
}

/**
 * Where a move should land: the extra pixel move that puts the nearest of `points` on the nearest guide within
 * `tol` pixels, and when a second guide at a clearly different angle is also within reach, on both (e.g. a box's
 * left edge on a vertical guide and its top on a horizontal one, or a point on two guides' crossing).
 * `hit`: the guides it snapped to (the overlay shows them).
 */
export function snapDelta(points: readonly Px[], guides: readonly SkinGuide[], tol: number, W: number, H: number): { d: Px; hit: string[] } {
  type C = { g: SkinGuide; n: Px; dist: number };
  const cands: C[] = [];
  for (const g of guides) {
    const { n } = line(g, W, H);
    let best: number | undefined;
    for (const q of points) {
      const d = guideDistance(g, q, W, H);
      if (Math.abs(d) <= tol && (best === undefined || Math.abs(d) < Math.abs(best))) best = d;
    }
    if (best !== undefined) cands.push({ g, n, dist: best });
  }
  if (!cands.length) return { d: [0, 0], hit: [] };
  cands.sort((a, b) => Math.abs(a.dist) - Math.abs(b.dist));
  const a = cands[0]!;
  const one: Px = [-a.dist * a.n[0], -a.dist * a.n[1]];
  // a second guide across the first: solve n1·d = -dist1, n2·d = -dist2
  for (const b of cands.slice(1)) {
    const det = a.n[0] * b.n[1] - a.n[1] * b.n[0];
    if (Math.abs(det) < CROSS_MIN) continue;
    const r1 = -a.dist;
    const r2 = -b.dist;
    const d: Px = [(r1 * b.n[1] - a.n[1] * r2) / det, (a.n[0] * r2 - r1 * b.n[0]) / det];
    // a narrow crossing can ask for a big jump: then only the nearest guide
    if (Math.hypot(d[0], d[1]) <= tol * 2) return { d, hit: [a.g.id, b.g.id] };
    break;
  }
  return { d: one, hit: [a.g.id] };
}

/**
 * A turn that lines an edge up with a guide: `a` (radians) is the turn the pointer asks for, `dirs` the directions
 * of the turned layers' edges before it (radians, like a guide's angle). When an edge would end within `tol`
 * radians of a guide's direction, the turn that makes them parallel; `hit`: that guide.
 */
export function snapTurn(a: number, dirs: readonly number[], guides: readonly SkinGuide[], tol: number): { a: number; hit: string[] } {
  let best: { diff: number; id: string } | undefined;
  for (const g of guides) {
    for (const d of dirs) {
      // the smallest turn from the edge's new direction to the guide's, either way along the line
      let diff = (g.angle - (d + a)) % Math.PI;
      if (diff > Math.PI / 2) diff -= Math.PI;
      if (diff <= -Math.PI / 2) diff += Math.PI;
      if (Math.abs(diff) <= tol && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, id: g.id };
    }
  }
  return best ? { a: a + best.diff, hit: [best.id] } : { a, hit: [] };
}

/** A new guide id (g1, g2, ...) not used yet. */
export function newGuideId(guides: readonly SkinGuide[]): string {
  let n = guides.length + 1;
  const used = new Set(guides.map((g) => g.id));
  while (used.has(`g${n}`)) n++;
  return `g${n}`;
}

/** Check one guide from a project file: the guide, or what is wrong with it. */
export function parseGuide(o: unknown, where: string, ids: Set<string>): SkinGuide | string {
  if (!o || typeof o !== 'object') return `${where}: expected an object`;
  const g = o as Record<string, unknown>;
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (typeof g.id !== 'string' || !g.id) return `${where}.id: expected text`;
  if (ids.has(g.id)) return `${where}.id: "${g.id}" is used twice`;
  if (!Array.isArray(g.at) || g.at.length !== 2 || !num(g.at[0]) || !num(g.at[1])) return `${where}.at: expected [u, v]`;
  if (!num(g.angle)) return `${where}.angle: expected a number (radians)`;
  ids.add(g.id);
  return { id: g.id, at: [g.at[0], g.at[1]], angle: normAngle(g.angle) };
}

/**
 * Ruler ticks: the step between labelled ticks in image pixels, a "nice" number (1, 2 or 5 × 10^n) at least
 * `minScreen` screen pixels apart at `scale` screen pixels per image pixel.
 */
export function rulerStep(scale: number, minScreen = 60): number {
  const want = minScreen / Math.max(scale, 1e-9);
  const p = 10 ** Math.floor(Math.log10(want));
  for (const m of [1, 2, 5, 10]) if (m * p >= want) return m * p;
  return 10 * p;
}
