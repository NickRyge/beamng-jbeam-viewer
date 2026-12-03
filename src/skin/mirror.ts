// Skin editor: mirror a layer to the other side of the car (usability pass item 6, docs/texture-editor-spec.md).
// UV maps are rarely symmetrical, so a spot is mirrored through the car: skin spot -> spot on the car -> across
// the car's middle (vehicle x -> -x) -> the nearest spot on the partner part -> its skin spot. The webview does
// that lookup (meshes.ts); this file turns a layer into its mirrored copy given that lookup. Pure, no three.js.
import type { SkinGroup, SkinLayer, SkinShape, UV } from './project';
import { boxCentre, boxCorners, layerBox, type Px } from './transform';

/** Where one pixel of the skin lands on the other side, or why it can't. */
export type MirrorSpot = { at: Px; part: string } | { error: string };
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

function spot(map: MirrorMap, p: Px, what: string): Px {
  const r = map(p);
  if ('error' in r) throw new MirrorError(`${what}: ${r.error}`);
  return r.at;
}

/**
 * The local linear map of the mirror at p (pixels -> pixels): where a small step along a and along b lands.
 * The step shrinks if it falls off the skin (near a part's edge).
 */
function local(map: MirrorMap, p: Px, a: Px, b: Px, step: number, what: string): { at: Px; A: Px; B: Px } {
  const at = spot(map, p, what);
  for (let d = step; d >= 0.25; d /= 2) {
    const ra = map([p[0] + a[0] * d, p[1] + a[1] * d]);
    const rb = map([p[0] + b[0] * d, p[1] + b[1] * d]);
    if ('error' in ra || 'error' in rb) continue;
    return { at, A: [(ra.at[0] - at[0]) / d, (ra.at[1] - at[1]) / d], B: [(rb.at[0] - at[0]) / d, (rb.at[1] - at[1]) / d] };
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

/** Mirror a fade line and a repeat step with the layer (the fade's ends through the car; the step through the local map). */
function mirrorEffects(src: SkinLayer, out: SkinLayer, map: MirrorMap, centre: Px, W: number, H: number, what: string): void {
  if (src.fade) {
    const f = spot(map, [src.fade.from[0] * W, src.fade.from[1] * H], `${what} (fade start)`);
    const t = spot(map, [src.fade.to[0] * W, src.fade.to[1] * H], `${what} (fade end)`);
    out.fade = { from: [f[0] / W, f[1] / H], to: [t[0] / W, t[1] / H], stops: structuredClone(src.fade.stops) };
  }
  if (src.repeat) {
    const step: Px = [src.repeat.step[0] * W, src.repeat.step[1] * H];
    const n = len(step);
    if (n < 1e-9) out.repeat = structuredClone(src.repeat);
    else {
      const dir: Px = [step[0] / n, step[1] / n];
      const { A } = local(map, centre, dir, [-dir[1], dir[0]], Math.min(16, n), `${what} (repeat)`);
      out.repeat = { count: src.repeat.count, step: [(A[0] * n) / W, (A[1] * n) / H] };
    }
  }
}

/**
 * The mirrored copy of a layer (new ids from nextId; named "<name> (mirror)"). Polygons, lines and rectangles
 * map corner by corner (a rectangle becomes a 4-point polygon, as its corners may land turned or skewed).
 * Ellipses and pictures go whole: centred on the mirrored spot, turned and sized (keeping their proportions)
 * to the mirror's local map there. A picture reads forwards on the other side unless `pictures: 'mirrored'`.
 * Groups mirror their layers. Throws MirrorError when a spot is off the car or has no partner.
 */
export function mirrorLayer(l: SkinLayer, map: MirrorMap, W: number, H: number, nextId: () => string, pictures: 'forwards' | 'mirrored' = 'forwards'): SkinLayer {
  const out = mirrorInner(l, map, W, H, nextId, pictures);
  out.name = `${l.name} (mirror)`;
  return out;
}

function mirrorInner(l: SkinLayer, map: MirrorMap, W: number, H: number, nextId: () => string, pictures: 'forwards' | 'mirrored'): SkinLayer {
  const what = `"${l.name}"`;
  const toPx = ([u, v]: UV): Px => [u * W, v * H];
  const toUv = ([x, y]: Px): UV => [x / W, y / H];
  if (l.type === 'group') {
    const children = l.children.map((c) => mirrorInner(c, map, W, H, nextId, pictures));
    const { children: _, ...rest } = l;
    const out: SkinGroup = { ...structuredClone(rest), id: nextId(), children };
    delete out.fade;
    delete out.repeat;
    // the group's own effects mirror about the source group's centre
    const b = layerBox(l, W, H);
    if (b) mirrorEffects(l, out, map, boxCentre(b), W, H, what);
    return out;
  }
  const copy = structuredClone(l);
  copy.id = nextId();
  delete copy.fade;
  delete copy.repeat;
  if (l.type === 'shape' && (l.kind === 'polygon' || l.kind === 'line' || l.kind === 'rect')) {
    const src = l.kind === 'rect' ? boxCorners(l, W, H) : (l.points ?? []).map(toPx);
    const pts = src.map((p, i) => toUv(spot(map, p, `${what}, corner ${i + 1}`)));
    const s = copy as SkinShape;
    if (l.kind === 'rect') {
      s.kind = 'polygon';
      delete s.box;
    }
    s.points = pts;
    s.rotation = 0;
    const c: Px = [src.reduce((a, p) => a + p[0], 0) / src.length, src.reduce((a, p) => a + p[1], 0) / src.length];
    mirrorEffects(l, copy, map, c, W, H, what);
    return copy;
  }
  // a box placed whole: ellipse or picture
  const b = l.box!;
  const c: Px = [b.x * W, b.y * H];
  const ax: Px = [Math.cos(l.rotation), Math.sin(l.rotation)];
  const ay: Px = [-Math.sin(l.rotation), Math.cos(l.rotation)];
  // the source frame's own axes (a mirrored picture's x axis points the other way)
  const own = l.type === 'image' && l.flip ? -1 : 1;
  const { at, A, B } = local(map, c, [ax[0] * own, ax[1] * own], ay, Math.max(1, Math.min(8, (Math.min(b.w * W, b.h * H) || 8) / 4)), what);
  // the mirror through the car reverses the picture; reading forwards reverses its x axis once more
  const X: Px = l.type === 'image' && pictures === 'forwards' ? [-A[0], -A[1]] : A;
  const k = Math.sqrt(Math.abs(cross(A, B)));
  const f = decompose(X, B);
  const box = copy.box!;
  box.x = at[0] / W;
  box.y = at[1] / H;
  box.w = (b.w * W * k) / W;
  box.h = (b.h * H * k) / H;
  copy.rotation = f.rotation;
  if (copy.type === 'image') {
    if (f.flip) copy.flip = true;
    else delete copy.flip;
  }
  mirrorEffects(l, copy, map, c, W, H, what);
  return copy;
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
