// Skin editor mirror, step M3 (docs/texture-editor-spec.md item 6): warn when a mirror hangs over the edge of
// the part it lands on. The mirror stays a plain overlay (never split or bent, user 2026-12-05); this only
// compares how much of the original's outline lies on its own piece of the skin with how much of the mirror's
// lies on its piece. Self-contained on purpose: removing this file and its few call sites undoes M3. Pure, no three.js.
import type { SkinLayer } from './project';
import { boxCorners, rotatePx, type Px } from './transform';

/** The piece of the skin sheet exactly under a pixel (no reach), and the part (mesh) it belongs to. */
export type PieceUnder = (p: Px) => { piece: number; part: string } | undefined;

/** Samples per straight edge, and around an ellipse. */
const EDGE = 12;
const ROUND = 48;

const along = (a: Px, b: Px, out: Px[]) => {
  for (let k = 0; k < EDGE; k++) out.push([a[0] + ((b[0] - a[0]) * k) / EDGE, a[1] + ((b[1] - a[1]) * k) / EDGE]);
};

/** Points along a layer's outline in pixels (repeated copies included); a group's are its layers'. */
export function outlineSamples(l: SkinLayer, W: number, H: number): Px[] {
  const out: Px[] = [];
  if (l.type === 'group') for (const c of l.children) out.push(...outlineSamples(c, W, H));
  else if (l.type === 'shape' && l.kind === 'ellipse' && l.box) {
    const c: Px = [l.box.x * W, l.box.y * H];
    const hw = (l.box.w * W) / 2;
    const hh = (l.box.h * H) / 2;
    for (let k = 0; k < ROUND; k++) {
      const a = (k / ROUND) * 2 * Math.PI;
      out.push(rotatePx([c[0] + hw * Math.cos(a), c[1] + hh * Math.sin(a)], l.rotation, c));
    }
  } else if (l.box) {
    const q = boxCorners(l, W, H);
    for (let k = 0; k < 4; k++) along(q[k]!, q[(k + 1) % 4]!, out);
  } else if (l.type === 'shape' && l.points && l.points.length) {
    const q = l.points.map(([u, v]) => [u * W, v * H] as Px);
    const n = l.kind === 'line' ? q.length - 1 : q.length;
    for (let k = 0; k < n; k++) along(q[k]!, q[(k + 1) % q.length]!, out);
    if (l.kind === 'line') out.push(q[q.length - 1]!);
  }
  if (l.repeat && l.repeat.count > 1) {
    const one = out.length;
    for (let r = 1; r < l.repeat.count; r++) {
      for (let k = 0; k < one; k++) out.push([out[k]![0] + r * l.repeat.step[0] * W, out[k]![1] + r * l.repeat.step[1] * H]);
    }
  }
  return out;
}

/** Centre of a set of points' bounds (where the mirror is placed from, as in mirror.ts). */
function centre(pts: Px[]): Px {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

export interface Overhang {
  /** the part the mirror is on (the piece under its centre); undefined: its centre is off every part */
  part?: string;
  /** share of the mirror's outline off its piece, beyond what the original already had off its own (0..1) */
  share: number;
  /** other parts the overhanging outline runs onto (sorted) */
  onto: string[];
  /** some of the overhanging outline is on no part at all */
  offCar: boolean;
}

/**
 * How far a mirror hangs over the edge of its part, compared with its original: undefined when it doesn't
 * (or not by more than `tolerance` of its outline, default 3 %). An original that already hangs over its own
 * piece is fine as long as the mirror doesn't hang over more.
 */
export function mirrorOverhang(original: SkinLayer, mirror: SkinLayer, under: PieceUnder, W: number, H: number, tolerance = 0.03): Overhang | undefined {
  const a = outlineSamples(original, W, H);
  const b = outlineSamples(mirror, W, H);
  if (!a.length || !b.length) return undefined;
  const homeA = under(centre(a));
  const homeB = under(centre(b));
  // an original that isn't on the car to begin with: nothing to compare with
  if (!homeA) return undefined;
  const offA = a.filter((p) => under(p)?.piece !== homeA.piece).length / a.length;
  const onto = new Set<string>();
  let offB = 0;
  let offCar = false;
  for (const p of b) {
    const u = under(p);
    if (homeB && u?.piece === homeB.piece) continue;
    offB++;
    if (!u) offCar = true;
    else if (u.part !== homeB?.part) onto.add(u.part);
  }
  const share = offB / b.length - offA;
  if (share <= tolerance) return undefined;
  return { part: homeB?.part, share, onto: [...onto].sort(), offCar };
}

/** The warning text for an overhang (status line, the mirror's row tag and its Mirror section). */
export function overhangText(o: Overhang): string {
  const pct = `${Math.max(1, Math.round(o.share * 100))} %`;
  if (!o.part) return 'its centre lands off the parts on the other side';
  const onto = o.onto.length ? ` and runs onto ${o.onto.slice(0, 2).join(', ')}${o.onto.length > 2 ? ', …' : ''}` : '';
  return `about ${pct} of its outline hangs over the edge of ${o.part}${onto}`;
}
