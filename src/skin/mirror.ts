// Skin editor: mirror a layer to the other side of the car (usability pass item 6, docs/texture-editor-spec.md).
// UV maps are rarely symmetrical, so a spot is mirrored through the car: skin spot -> spot on the car -> across
// the car's middle (vehicle x -> -x) -> the nearest spot on the partner part -> its skin spot. The webview does
// that lookup (meshes.ts); this file turns a layer into its mirrored copy given that lookup. Pure, no three.js.
//
// A shape on one part moves as one piece: many sample points in and around it are mirrored, the ones that land
// cleanly (on this part, and on its partner on the other side) give a best-fit placement (move, turn, size,
// flip), and the shape, its fade line and its repeat all go through that one placement. One stray spot (near a
// part's edge, across a UV seam) can't tear it. Only a shape spread over several parts goes corner by corner.
import type { SkinGroup, SkinLayer, SkinShape, UV } from './project';
import { boxCentre, boxCorners, layerBox, type Px } from './transform';

/**
 * Where one pixel of the skin lands on the other side, or why it can't. `exact`: the spot lies on this side's
 * skin and lands on the other side's (not carried on past a part's edge); `from`: the part it was on.
 */
export type MirrorSpot = { at: Px; part: string; from?: string; exact?: boolean } | { error: string };
/** Mirrors pixels of the skin (image pixels of the document) through the car. */
export type MirrorMap = (p: Px) => MirrorSpot;

/** Name tokens that swap sides (a whole token between separators: "door_FL" -> "door_FR"; "Lightbar" stays). */
const SIDE_TOKENS: Record<string, string> = {
  l: 'r', r: 'l', L: 'R', R: 'L',
  fl: 'fr', fr: 'fl', FL: 'FR', FR: 'FL',
  rl: 'rr', rr: 'rl', RL: 'RR', RR: 'RL',
  left: 'right', right: 'left', Left: 'Right', Right: 'Left', LEFT: 'RIGHT', RIGHT: 'LEFT',
  lh: 'rh', rh: 'lh', LH: 'RH', RH: 'LH',
};

/**
 * The names a part's partner on the other side could have: each side token swapped, one at a time, last first
 * ("etk800_door_FL" -> "etk800_door_FR"). Tokens are split by "_", "-", "." and spaces. Empty: no side in the name.
 */
export function partnerNames(name: string): string[] {
  const parts = name.split(/([_\-. ]+)/);
  const out: string[] = [];
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const s = SIDE_TOKENS[parts[i]!];
    if (!s) continue;
    out.push([...parts.slice(0, i), s, ...parts.slice(i + 1)].join(''));
  }
  return out;
}

const len = (a: Px) => Math.hypot(a[0], a[1]);
const cross = (a: Px, b: Px) => a[0] * b[1] - a[1] * b[0];

/** A failed mirror: what went wrong, for the status line. */
export class MirrorError extends Error {}

/** A placement of the skin: p -> at + M (p - from). */
interface Fit {
  from: Px;
  at: Px;
  /** columns: where the x and y axes go */
  M: [Px, Px];
}
const apply = (f: Fit, p: Px): Px => {
  const dx = p[0] - f.from[0];
  const dy = p[1] - f.from[1];
  return [f.at[0] + f.M[0][0] * dx + f.M[1][0] * dy, f.at[1] + f.M[0][1] * dx + f.M[1][1] * dy];
};
const lin = (f: Fit, v: Px): Px => [f.M[0][0] * v[0] + f.M[1][0] * v[1], f.M[0][1] * v[0] + f.M[1][1] * v[1]];

/** Sample points per side of the grid over (and a little around) a shape. */
const GRID = 6;
/** A fit needs at least this share of the samples landing cleanly. */
const MIN_CLEAN = 0.25;
/** A second part with at least this share of the clean samples: the shape is spread over several parts. */
const SPREAD = 0.15;

/** The pixel box a layer covers (with a margin, so a thin line still has samples across it). */
function sampleBox(pts: Px[]): [number, number, number, number] | undefined {
  if (!pts.length) return undefined;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const b: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const m = Math.max(4, 0.08 * Math.hypot(b[2] - b[0], b[3] - b[1]));
  return [b[0] - m, b[1] - m, b[2] + m, b[3] + m];
}

/**
 * The best-fit placement of the skin around these points through the car: least squares over the samples that
 * land cleanly, all from one part onto one part. 'spread': the clean samples come from several parts (go corner
 * by corner); undefined: too few clean samples to tell.
 */
function fitAround(pts: Px[], map: MirrorMap): Fit | 'spread' | undefined {
  const b = sampleBox(pts);
  if (!b) return undefined;
  const samples: Px[] = [...pts];
  for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) samples.push([b[0] + ((b[2] - b[0]) * i) / (GRID - 1), b[1] + ((b[3] - b[1]) * j) / (GRID - 1)]);
  const clean: Array<{ p: Px; q: Px; key: string; from: string }> = [];
  for (const p of samples) {
    const r = map(p);
    if ('error' in r || !r.exact) continue;
    clean.push({ p, q: r.at, key: `${r.from ?? ''}>${r.part}`, from: r.from ?? '' });
  }
  if (clean.length < 3 || clean.length < MIN_CLEAN * samples.length) return undefined;
  // the part pair most samples share; another source part with a real share: spread over parts
  const count = new Map<string, number>();
  for (const c of clean) count.set(c.key, (count.get(c.key) ?? 0) + 1);
  const top = [...count.entries()].sort((x, y) => y[1] - x[1])[0]![0];
  const fromTop = clean.find((c) => c.key === top)!.from;
  const others = clean.filter((c) => c.from !== fromTop).length;
  if (others >= SPREAD * clean.length) return 'spread';
  const use = clean.filter((c) => c.key === top);
  if (use.length < 3) return undefined;
  // least squares: q = at + M (p - from), with from = the samples' mean
  const n = use.length;
  const mp: Px = [use.reduce((a, c) => a + c.p[0], 0) / n, use.reduce((a, c) => a + c.p[1], 0) / n];
  const mq: Px = [use.reduce((a, c) => a + c.q[0], 0) / n, use.reduce((a, c) => a + c.q[1], 0) / n];
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxu = 0;
  let syu = 0;
  let sxv = 0;
  let syv = 0;
  for (const c of use) {
    const x = c.p[0] - mp[0];
    const y = c.p[1] - mp[1];
    const u = c.q[0] - mq[0];
    const v = c.q[1] - mq[1];
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxu += x * u;
    syu += y * u;
    sxv += x * v;
    syv += y * v;
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-9 * Math.max(1, sxx * syy)) return undefined;
  // u = a x + b y, v = c x + d y
  const a = (sxu * syy - syu * sxy) / det;
  const bb = (syu * sxx - sxu * sxy) / det;
  const c = (sxv * syy - syv * sxy) / det;
  const d = (syv * sxx - sxv * sxy) / det;
  return { from: mp, at: mq, M: [[a, c], [bb, d]] };
}

function spot(map: MirrorMap, p: Px, what: string): Px {
  const r = map(p);
  if ('error' in r) throw new MirrorError(`${what}: ${r.error}`);
  return r.at;
}

/**
 * The local placement at one spot from two short steps (for a shape spread over several parts, where no single
 * fit holds). The step shrinks if it falls off the skin.
 */
function localFit(map: MirrorMap, p: Px, step: number, what: string): Fit {
  const at = spot(map, p, what);
  for (let d = step; d >= 0.25; d /= 2) {
    const ra = map([p[0] + d, p[1]]);
    const rb = map([p[0], p[1] + d]);
    if ('error' in ra || 'error' in rb) continue;
    return { from: p, at, M: [[(ra.at[0] - at[0]) / d, (ra.at[1] - at[1]) / d], [(rb.at[0] - at[0]) / d, (rb.at[1] - at[1]) / d]] };
  }
  throw new MirrorError(`${what}: too close to the edge of a part to tell which way it turns`);
}

/**
 * Turn a frame (where the layer's own x and y axes point, in pixels) into rotation + mirror flag. A frame
 * that is mirrored (negative determinant) is the rotation of its y axis plus a left/right mirror.
 */
function decompose(X: Px, Y: Px): { rotation: number; flip: boolean } {
  if (cross(X, Y) >= 0) return { rotation: Math.atan2(X[1], X[0]), flip: false };
  return { rotation: Math.atan2(Y[1], Y[0]) - Math.PI / 2, flip: true };
}

/** The fade line and the repeat step through a placement. */
function placeEffects(src: SkinLayer, out: SkinLayer, f: Fit, W: number, H: number): void {
  if (src.fade) {
    const a = apply(f, [src.fade.from[0] * W, src.fade.from[1] * H]);
    const b = apply(f, [src.fade.to[0] * W, src.fade.to[1] * H]);
    out.fade = { from: [a[0] / W, a[1] / H], to: [b[0] / W, b[1] / H], stops: structuredClone(src.fade.stops) };
  }
  if (src.repeat) {
    const s = lin(f, [src.repeat.step[0] * W, src.repeat.step[1] * H]);
    out.repeat = { count: src.repeat.count, step: [s[0] / W, s[1] / H] };
  }
}

/**
 * The mirrored copy of a layer (new ids from nextId; named "<name> (mirror)"). On one part, a shape keeps its
 * kind and moves as one piece through the best-fit placement (rectangles and ellipses turned and sized per
 * axis; pictures sized evenly, reading forwards on the other side unless `pictures: 'mirrored'`). Spread over
 * several parts, polygons, lines and rectangles map corner by corner (a rectangle becomes a polygon) and
 * ellipses and pictures go by their centre. Groups mirror their layers. Throws MirrorError when it can't.
 */
export function mirrorLayer(l: SkinLayer, map: MirrorMap, W: number, H: number, nextId: () => string, pictures: 'forwards' | 'mirrored' = 'forwards'): SkinLayer {
  const out = mirrorInner(l, map, W, H, nextId, pictures);
  out.name = `${l.name} (mirror)`;
  return out;
}

/** A layer's outline in pixels (a box's corners, a shape's points; a group's layers'). */
function outline(l: SkinLayer, W: number, H: number): Px[] {
  if (l.type === 'group') return l.children.flatMap((c) => outline(c, W, H));
  if (l.box) return boxCorners(l, W, H);
  return l.type === 'shape' && l.points ? l.points.map(([u, v]) => [u * W, v * H] as Px) : [];
}

function mirrorInner(l: SkinLayer, map: MirrorMap, W: number, H: number, nextId: () => string, pictures: 'forwards' | 'mirrored'): SkinLayer {
  const what = `"${l.name}"`;
  const toUv = ([x, y]: Px): UV => [x / W, y / H];
  if (l.type === 'group') {
    const children = l.children.map((c) => mirrorInner(c, map, W, H, nextId, pictures));
    const { children: _, ...rest } = l;
    const out: SkinGroup = { ...structuredClone(rest), id: nextId(), children };
    delete out.fade;
    delete out.repeat;
    // the group's own effects: through the fit around the whole group, else the placement at its centre
    if (l.fade || l.repeat) {
      const fit = fitAround(outline(l, W, H), map);
      const b = layerBox(l, W, H);
      const f = fit && fit !== 'spread' ? fit : b ? localFit(map, boxCentre(b), 8, what) : undefined;
      if (f) placeEffects(l, out, f, W, H);
    }
    return out;
  }
  const copy = structuredClone(l);
  copy.id = nextId();
  delete copy.fade;
  delete copy.repeat;
  const pts = outline(l, W, H);
  const fit = fitAround(pts, map);
  if (fit && fit !== 'spread') {
    placeEffects(l, copy, fit, W, H);
    if (copy.type === 'shape' && copy.points) {
      copy.points = copy.points.map(([u, v]) => toUv(apply(fit, [u * W, v * H])));
      if (copy.kind === 'line' && copy.width !== undefined) copy.width *= Math.sqrt(Math.abs(cross(fit.M[0], fit.M[1])));
      return copy;
    }
    placeBox(l, copy, fit, W, H, pictures);
    return copy;
  }
  // spread over several parts (or too few clean spots for a fit): corner by corner, boxes by their centre
  if (l.type === 'shape' && (l.kind === 'polygon' || l.kind === 'line' || l.kind === 'rect')) {
    const s = copy as SkinShape;
    s.points = pts.map((p, i) => toUv(spot(map, p, `${what}, corner ${i + 1}`)));
    if (l.kind === 'rect') {
      s.kind = 'polygon';
      delete s.box;
    }
    s.rotation = 0;
    const c: Px = [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
    if (l.fade || l.repeat) placeEffects(l, copy, localFit(map, c, 8, what), W, H);
    return copy;
  }
  const b = l.box!;
  const f = localFit(map, [b.x * W, b.y * H], Math.max(1, Math.min(8, (Math.min(b.w * W, b.h * H) || 8) / 4)), what);
  placeEffects(l, copy, f, W, H);
  placeBox(l, copy, f, W, H, pictures);
  return copy;
}

/** A box layer (rectangle, ellipse, picture) through a placement: centre, turn, size; a picture's mirror flag. */
function placeBox(l: SkinLayer, copy: SkinLayer, f: Fit, W: number, H: number, pictures: 'forwards' | 'mirrored'): void {
  if (l.type === 'group' || !l.box || copy.type === 'group' || !copy.box) return;
  const b = l.box;
  const at = apply(f, [b.x * W, b.y * H]);
  const ax: Px = [Math.cos(l.rotation), Math.sin(l.rotation)];
  const ay: Px = [-Math.sin(l.rotation), Math.cos(l.rotation)];
  // the picture's own axes (a mirrored picture's x axis points the other way)
  const own = l.type === 'image' && l.flip ? -1 : 1;
  const A = lin(f, [ax[0] * own, ax[1] * own]);
  const B = lin(f, ay);
  copy.box.x = at[0] / W;
  copy.box.y = at[1] / H;
  if (copy.type === 'image') {
    // the mirror through the car reverses the picture; reading forwards reverses its x axis once more
    const X: Px = pictures === 'forwards' ? [-A[0], -A[1]] : A;
    const k = Math.sqrt(Math.abs(cross(A, B)));
    const d = decompose(X, B);
    copy.box.w = (b.w * W * k) / W;
    copy.box.h = (b.h * H * k) / H;
    copy.rotation = d.rotation;
    if (d.flip) copy.flip = true;
    else delete copy.flip;
    return;
  }
  // rectangles and ellipses: their own axes may stretch differently (a part laid out narrower on the sheet)
  const d = decompose(A, B);
  copy.box.w = (b.w * W * len(A)) / W;
  copy.box.h = (b.h * H * len(B)) / H;
  copy.rotation = d.rotation;
}

/**
 * A linked mirror redone from its (changed) original. It keeps its own ids, name, visibility, lock and link,
 * also for the layers inside a mirrored group as long as the group has the same layers in the same order
 * (otherwise those get new ids from nextId). Throws MirrorError like mirrorLayer.
 */
export function remirror(original: SkinLayer, old: SkinLayer, map: MirrorMap, W: number, H: number, nextId: () => string): SkinLayer {
  const fresh = mirrorLayer(original, map, W, H, nextId, old.mirror?.mirrored ? 'mirrored' : 'forwards');
  const keep = (n: SkinLayer, o: SkinLayer) => {
    n.id = o.id;
    n.name = o.name;
    n.visible = o.visible;
    n.locked = o.locked;
    if (n.type === 'group' && o.type === 'group') n.open = o.open;
    if (n.type === 'group' && o.type === 'group' && n.children.length === o.children.length && n.children.every((c, i) => c.type === o.children[i]!.type))
      n.children.forEach((c, i) => keep(c, o.children[i]!));
  };
  keep(fresh, old);
  if (old.mirror) fresh.mirror = { ...old.mirror };
  return fresh;
}
