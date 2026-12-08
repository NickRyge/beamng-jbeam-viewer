// Skin editor: mirror a layer to the other side of the car (usability pass item 6, docs/texture-editor-spec.md).
// UV maps are rarely symmetrical, so the mirror goes through the car, but per piece of the skin sheet, not per
// point: each piece (UV island) gets one placement onto its partner piece on the other side of the car (worked
// out once from its own vertices mirrored through the 3D model, meshes.ts). A layer is an overlay placed by the
// piece under its centre: the same shape, moved, turned, sized evenly and flipped (user, 2026-12-03: "a simple
// overlay, no shape change"). Its fade and repeat go through the same placement. Pure, no three.js.
import { isBoxed, type SkinGroup, type SkinLayer, type SubpartStep, type UV } from './project';
import { mirrorPoints } from './subpart';
import { boxCorners, type Px } from './transform';

/** A placement of the skin, in image pixels: q = M p + t (M row by row). */
export interface Placement {
  M: [[number, number], [number, number]];
  t: Px;
}
/**
 * Where the skin around a pixel lands on the other side of the car: the placement of the piece it is on, the part
 * it lands on and the one it is on, and how well the placement fits that piece (rms, pixels); or why it can't.
 */
export type MirrorPlace = (p: Px) => (Placement & { part: string; from: string; rms: number }) | { error: string };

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

/**
 * The least-squares placement q = M p + t taking points `from` to `to`, and how far off it is (rms). Undefined
 * when the points don't span an area (fewer than 3, or all on one line).
 */
export function fitAffine(from: Px[], to: Px[]): (Placement & { rms: number }) | undefined {
  const n = Math.min(from.length, to.length);
  if (n < 3) return undefined;
  let mx = 0;
  let my = 0;
  let mu = 0;
  let mv = 0;
  for (let i = 0; i < n; i++) {
    mx += from[i]![0] / n;
    my += from[i]![1] / n;
    mu += to[i]![0] / n;
    mv += to[i]![1] / n;
  }
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  let sxu = 0;
  let syu = 0;
  let sxv = 0;
  let syv = 0;
  for (let i = 0; i < n; i++) {
    const x = from[i]![0] - mx;
    const y = from[i]![1] - my;
    const u = to[i]![0] - mu;
    const v = to[i]![1] - mv;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxu += x * u;
    syu += y * u;
    sxv += x * v;
    syv += y * v;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(Math.abs(det) > 1e-12 * Math.max(1e-30, sxx * syy))) return undefined;
  const a = (sxu * syy - syu * sxy) / det;
  const b = (syu * sxx - sxu * sxy) / det;
  const c = (sxv * syy - syv * sxy) / det;
  const d = (syv * sxx - sxv * sxy) / det;
  const M: Placement['M'] = [[a, b], [c, d]];
  const t: Px = [mu - a * mx - b * my, mv - c * mx - d * my];
  let e = 0;
  for (let i = 0; i < n; i++) {
    const p = from[i]!;
    e += (M[0][0] * p[0] + M[0][1] * p[1] + t[0] - to[i]![0]) ** 2 + (M[1][0] * p[0] + M[1][1] * p[1] + t[1] - to[i]![1]) ** 2;
  }
  return { M, t, rms: Math.sqrt(e / n) };
}

/** A failed mirror: what went wrong, for the status line. */
export class MirrorError extends Error {}

const cross = (a: Px, b: Px) => a[0] * b[1] - a[1] * b[0];

/** An overlay placement: q = at + S (p - anchor), S a turn + even size, maybe with a flip. */
interface Overlay {
  anchor: Px;
  at: Px;
  S: Placement['M'];
}
const apply = (o: Overlay, p: Px): Px => {
  const dx = p[0] - o.anchor[0];
  const dy = p[1] - o.anchor[1];
  return [o.at[0] + o.S[0][0] * dx + o.S[0][1] * dy, o.at[1] + o.S[1][0] * dx + o.S[1][1] * dy];
};
const lin = (o: Overlay, v: Px): Px => [o.S[0][0] * v[0] + o.S[0][1] * v[1], o.S[1][0] * v[0] + o.S[1][1] * v[1]];

/**
 * The nearest turn + even size (+ flip where M flips) to a placement: the shape keeps its proportions. Exact
 * when the partner piece is the same shape on the sheet, only moved, turned, scaled or mirrored.
 */
export function similar(M: Placement['M']): Placement['M'] {
  const [[a, b], [c, d]] = M;
  if (a * d - b * c >= 0) {
    const p = (a + d) / 2;
    const q = (c - b) / 2;
    return [[p, -q], [q, p]];
  }
  const p = (a - d) / 2;
  const q = (c + b) / 2;
  return [[p, q], [q, -p]];
}

/**
 * Turn a frame (where the layer's own x and y axes point, in pixels) into rotation + mirror flag. A frame
 * that is mirrored (negative determinant) is the rotation of its y axis plus a left/right mirror.
 */
function decompose(X: Px, Y: Px): { rotation: number; flip: boolean } {
  if (cross(X, Y) >= 0) return { rotation: Math.atan2(X[1], X[0]), flip: false };
  return { rotation: Math.atan2(Y[1], Y[0]) - Math.PI / 2, flip: true };
}

/** A layer's outline in pixels (a box's corners, a shape's points; a group's layers'). */
function outline(l: SkinLayer, W: number, H: number): Px[] {
  if (l.type === 'group') return l.children.flatMap((c) => outline(c, W, H));
  if (l.box) return boxCorners(l, W, H);
  return l.type === 'shape' && l.points ? l.points.map(([u, v]) => [u * W, v * H] as Px) : [];
}

/**
 * The mirrored copy of a layer (new ids from nextId; named "<name> (mirror)"): an overlay placed by the piece
 * of the skin under the layer's centre. The same shape (kind, proportions), moved, turned, sized evenly and
 * flipped where the piece is flipped; a picture reads forwards on the other side unless `pictures: 'mirrored'`.
 * A group goes as one, its layers keeping their places in it. Throws MirrorError when it can't. `landed`, when
 * given, gets the part the mirror lands on. A clipped group's parts go to their partners: one part to the part
 * the mirror lands on; of several, the one under the layer to where it lands, the others through `partnerOf`
 * (a part without a known partner, e.g. the bonnet, stays: it is its own mirror).
 */
export function mirrorLayer(
  l: SkinLayer,
  place: MirrorPlace,
  W: number,
  H: number,
  nextId: () => string,
  pictures: 'forwards' | 'mirrored' = 'forwards',
  landed?: { part?: string; from?: string },
  partnerOf: (part: string) => string | undefined = () => undefined,
): SkinLayer {
  const pts = outline(l, W, H);
  if (!pts.length) throw new MirrorError(`"${l.name}": nothing in it to mirror`);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const anchor: Px = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const r = place(anchor);
  if ('error' in r) throw new MirrorError(`"${l.name}": ${r.error}`);
  if (landed) {
    landed.part = r.part;
    landed.from = r.from;
  }
  const at: Px = [r.M[0][0] * anchor[0] + r.M[0][1] * anchor[1] + r.t[0], r.M[1][0] * anchor[0] + r.M[1][1] * anchor[1] + r.t[1]];
  const o: Overlay = { anchor, at, S: similar(r.M) };
  const out = placeLayer(l, o, W, H, nextId, pictures);
  out.name = `${l.name} (mirror)`;
  // drawn on parts (item 5, Q1): the mirror is clipped to where the parts land
  const clipTo = (x: SkinLayer) => {
    if (x.type !== 'group') return;
    if (x.clip) x.clip = mirrorClip(x.clip, r.from, r.part, partnerOf, place, W, H);
    x.children.forEach(clipTo);
  };
  clipTo(out);
  return out;
}

function placeLayer(l: SkinLayer, o: Overlay, W: number, H: number, nextId: () => string, pictures: 'forwards' | 'mirrored'): SkinLayer {
  const toUv = ([x, y]: Px): UV => [x / W, y / H];
  const k = Math.sqrt(Math.abs(cross([o.S[0][0], o.S[1][0]], [o.S[0][1], o.S[1][1]])));
  let out: SkinLayer;
  if (l.type === 'group') {
    const { children, ...rest } = l;
    out = { ...structuredClone(rest), id: nextId(), children: children.map((c) => placeLayer(c, o, W, H, nextId, pictures)) } as SkinGroup;
  } else {
    out = structuredClone(l);
    out.id = nextId();
    if (out.type === 'shape' && out.points) {
      out.points = out.points.map(([u, v]) => toUv(apply(o, [u * W, v * H])));
      if (out.kind === 'line' && out.width !== undefined) out.width *= k;
    } else if (l.box && out.box) {
      const b = l.box;
      const c = apply(o, [b.x * W, b.y * H]);
      const ax: Px = [Math.cos(l.rotation), Math.sin(l.rotation)];
      const ay: Px = [-Math.sin(l.rotation), Math.cos(l.rotation)];
      // a picture's own x axis points the other way when it is mirrored
      const own = isBoxed(l) && l.flip ? -1 : 1;
      const A = lin(o, [ax[0] * own, ax[1] * own]);
      const B = lin(o, ay);
      // the mirror reverses a picture; reading forwards reverses its x axis once more
      const X: Px = isBoxed(out) && pictures === 'forwards' ? [-A[0], -A[1]] : A;
      const d = decompose(X, B);
      out.box.x = c[0] / W;
      out.box.y = c[1] / H;
      out.box.w *= k;
      out.box.h *= k;
      // a text's letters grow with its box (the editor keeps the two in step)
      if (out.type === 'text') out.size *= k;
      out.rotation = d.rotation;
      if (isBoxed(out)) {
        if (d.flip) out.flip = true;
        else delete out.flip;
      }
    }
  }
  if (l.fade) {
    const a = apply(o, [l.fade.from[0] * W, l.fade.from[1] * H]);
    const b = apply(o, [l.fade.to[0] * W, l.fade.to[1] * H]);
    out.fade = { from: toUv(a), to: toUv(b), stops: structuredClone(l.fade.stops) };
  }
  if (l.repeat) {
    const s = lin(o, [l.repeat.step[0] * W, l.repeat.step[1] * H]);
    out.repeat = { count: l.repeat.count, step: [s[0] / W, s[1] / H] };
  }
  return out;
}

/**
 * A linked mirror redone from its (changed) original. It keeps its own ids, name, visibility, lock and link,
 * also for the layers inside a mirrored group as long as the group has the same layers in the same order
 * (otherwise those get new ids from nextId). Throws MirrorError like mirrorLayer.
 */
export function remirror(
  original: SkinLayer,
  old: SkinLayer,
  place: MirrorPlace,
  W: number,
  H: number,
  nextId: () => string,
  partnerOf?: (part: string) => string | undefined,
): SkinLayer {
  const fresh = mirrorLayer(original, place, W, H, nextId, old.mirror?.mirrored ? 'mirrored' : 'forwards', undefined, partnerOf);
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

/**
 * A clip on the other side of the car: its parts as mirrorParts; a part's subpart (faces) goes to the part it
 * lands on, each point through the placement of the piece it is on (so the same triangles on the other side).
 */
export function mirrorClip(
  clip: NonNullable<SkinGroup['clip']>,
  from: string,
  to: string,
  partnerOf: (part: string) => string | undefined,
  place: MirrorPlace,
  W: number,
  H: number,
): NonNullable<SkinGroup['clip']> {
  const parts = mirrorParts(clip.parts, from, to, partnerOf);
  const out: NonNullable<SkinGroup['clip']> = { parts };
  const onto = (p: string) => (clip.parts.length === 1 || p === from ? to : (partnerOf(p) ?? p));
  const point = (q: Px): Px | undefined => {
    const r = place(q);
    return 'error' in r ? undefined : [r.M[0][0] * q[0] + r.M[0][1] * q[1] + r.t[0], r.M[1][0] * q[0] + r.M[1][1] * q[1] + r.t[1]];
  };
  const faces: Record<string, number[]> = {};
  for (const [part, pts] of Object.entries(clip.faces ?? {})) {
    const target = onto(part);
    if (parts.includes(target)) faces[target] = [...(faces[target] ?? []), ...mirrorPoints(pts, point, W, H)];
  }
  if (Object.keys(faces).length) out.faces = faces;
  const steps: Record<string, SubpartStep[]> = {};
  for (const [part, list] of Object.entries(clip.steps ?? {})) {
    const target = onto(part);
    if (!parts.includes(target)) continue;
    const moved: SubpartStep[] = [];
    for (const st of list) {
      let next: SubpartStep | undefined;
      if ('tris' in st) next = { tris: mirrorPoints(st.tris, point, W, H) };
      else {
        const lasso = mirrorLasso(st.lasso, place, W, H);
        if (lasso) next = { lasso };
      }
      if (!next) continue;
      if (st.cut) next.cut = true;
      moved.push(next);
    }
    steps[target] = [...(steps[target] ?? []), ...moved];
  }
  if (Object.keys(steps).length) out.steps = steps;
  return out;
}

/**
 * A lasso area on the other side of the car: moved whole by the placement of the piece under its centre (an
 * overlay, like a layer: an area over two pieces doesn't tear), into the 0..1 tile. Undefined: it can't be placed.
 */
export function mirrorLasso(pts: readonly number[], place: MirrorPlace, W: number, H: number): number[] | undefined {
  const n = pts.length / 2;
  if (n < 3) return undefined;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += (pts[i * 2]! * W) / n;
    cy += (pts[i * 2 + 1]! * H) / n;
  }
  const r = place([cx, cy]);
  if ('error' in r) return undefined;
  const out = pts.map((_, i) => {
    const x = pts[i - (i % 2)]! * W;
    const y = pts[i - (i % 2) + 1]! * H;
    return i % 2 ? (r.M[1][0] * x + r.M[1][1] * y + r.t[1]) / H : (r.M[0][0] * x + r.M[0][1] * y + r.t[0]) / W;
  });
  // into the tile its centre is in
  const ou = Math.floor(out.reduce((a, x, i) => (i % 2 ? a : a + x / n), 0));
  const ov = Math.floor(out.reduce((a, x, i) => (i % 2 ? a + x / n : a), 0));
  return out.map((x, i) => Math.round((x - (i % 2 ? ov : ou)) * 1e5) / 1e5);
}

/** A clip's parts on the other side of the car (see mirrorLayer): each once, in the same order. */
export function mirrorParts(parts: string[], from: string, to: string, partnerOf: (part: string) => string | undefined): string[] {
  if (parts.length === 1) return [to];
  return [...new Set(parts.map((p) => (p === from ? to : (partnerOf(p) ?? p))))];
}
