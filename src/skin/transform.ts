// Skin editor geometry on the document (docs/texture-editor-spec.md section 3): resize, rotate, scale and point
// edits. All maths runs in image pixels of the document (u*width, v*height), because rotations are angles on
// the image, not in UV. Pure functions on plain layers: the webview tools and (later) agent functions share them.
import { isBoxed, type SkinImage, type SkinLayer, type SkinShape, type SkinText, type UV } from './project';

/** A layer placed by a box (rectangle, ellipse, image). */
export type BoxLayer = SkinShape | SkinImage | SkinText;

/** A point in image pixels. */
export type Px = [number, number];
/** Axis-aligned pixel box [x0, y0, x1, y1]. */
export type PxBox = [number, number, number, number];

const toPx = ([u, v]: UV, W: number, H: number): Px => [u * W, v * H];
const toUV = ([x, y]: Px, W: number, H: number): UV => [x / W, y / H];

/** p turned by a (radians, clockwise on screen: y points down) about c. */
export function rotatePx(p: Px, a: number, c: Px): Px {
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const x = p[0] - c[0];
  const y = p[1] - c[1];
  return [c[0] + x * cos - y * sin, c[1] + x * sin + y * cos];
}

/** Angle in (-π, π]. */
export function normAngle(a: number): number {
  const t = Math.PI * 2;
  let r = ((a % t) + t) % t;
  if (r > Math.PI) r -= t;
  return r;
}

/** The four corners of a box shape in pixels (top-left, top-right, bottom-right, bottom-left of its own frame). */
export function boxCorners(s: BoxLayer, W: number, H: number): Px[] {
  const b = s.box!;
  const c: Px = [b.x * W, b.y * H];
  const hw = (b.w * W) / 2;
  const hh = (b.h * H) / 2;
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Px[]).map(([x, y]) => rotatePx([c[0] + x, c[1] + y], s.rotation, c));
}

/** Pixel bounds of a layer with all its repeated copies (the original's box swept along the steps). */
export function extentBox(l: SkinLayer, W: number, H: number): PxBox | undefined {
  const b = layerBox(l, W, H);
  if (!b || !l.repeat || l.repeat.count < 2) return b;
  const dx = (l.repeat.count - 1) * l.repeat.step[0] * W;
  const dy = (l.repeat.count - 1) * l.repeat.step[1] * H;
  return [Math.min(b[0], b[0] + dx), Math.min(b[1], b[1] + dy), Math.max(b[2], b[2] + dx), Math.max(b[3], b[3] + dy)];
}

/** Axis-aligned pixel bounds of a layer's geometry (no line width, no margin; the original only, not its repeats). */
export function layerBox(l: SkinLayer, W: number, H: number): PxBox | undefined {
  if (l.type === 'group') {
    let r: PxBox | undefined;
    for (const c of l.children) {
      const b = layerBox(c, W, H);
      if (b) r = r ? [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[2]), Math.max(r[3], b[3])] : b;
    }
    return r;
  }
  const pts = l.box ? boxCorners(l, W, H) : ((l.type === 'shape' && l.points) || []).map((p) => toPx(p, W, H));
  if (!pts.length) return undefined;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Bounds of several layers. */
export function layersBox(ls: SkinLayer[], W: number, H: number): PxBox | undefined {
  return layerBox({ type: 'group', children: ls } as SkinLayer, W, H);
}

export const boxCentre = (b: PxBox): Px => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

/** Move a layer's fade line with it (pixel mapping). */
function mapFade(l: SkinLayer, f: (p: Px) => Px, W: number, H: number): void {
  if (!l.fade) return;
  l.fade.from = toUV(f(toPx(l.fade.from, W, H)), W, H);
  l.fade.to = toUV(f(toPx(l.fade.to, W, H)), W, H);
}

/** Move a layer by (dx, dy) pixels. */
export function translateLayer(l: SkinLayer, dx: number, dy: number, W: number, H: number): void {
  mapFade(l, ([x, y]) => [x + dx, y + dy], W, H);
  if (l.type === 'group') return l.children.forEach((c) => translateLayer(c, dx, dy, W, H));
  if (l.box) {
    l.box.x += dx / W;
    l.box.y += dy / H;
  }
  if (l.type === 'shape' && l.points) l.points = l.points.map(([u, v]) => [u + dx / W, v + dy / H]);
}

/** Turn a layer by a radians about a pixel pivot (boxes keep their shape and gain rotation; points turn). */
export function rotateLayer(l: SkinLayer, a: number, pivot: Px, W: number, H: number): void {
  mapFade(l, (p) => rotatePx(p, a, pivot), W, H);
  if (l.repeat) l.repeat.step = toUV(rotatePx(toPx(l.repeat.step, W, H), a, [0, 0]), W, H);
  if (l.type === 'group') return l.children.forEach((c) => rotateLayer(c, a, pivot, W, H));
  if (l.box) {
    const c = rotatePx([l.box.x * W, l.box.y * H], a, pivot);
    l.box.x = c[0] / W;
    l.box.y = c[1] / H;
    l.rotation = normAngle(l.rotation + a);
  }
  if (l.type === 'shape' && l.points) l.points = l.points.map((p) => toUV(rotatePx(toPx(p, W, H), a, pivot), W, H));
}

/**
 * A text's box was resized from w0 × h0 (UV) to the box it has now: its letters follow, so the editor's measured
 * box comes out the same (the height sets the size, the width the letter width). Anything else: nothing.
 */
export function textFollowsBox(l: SkinLayer, w0: number, h0: number): void {
  if (l.type !== 'text' || w0 <= 0 || h0 <= 0 || l.box.w <= 0 || l.box.h <= 0) return;
  const kh = l.box.h / h0;
  const kw = l.box.w / w0;
  l.size *= kh;
  l.scaleX *= kw / kh;
}

/**
 * Scale a layer about a pixel pivot. Uniform (sx = sy) works on everything; a non-uniform scale is exact for
 * points and for unrotated boxes (a turned box keeps its rotation and scales in its own frame). Line widths
 * follow a uniform scale only.
 */
export function scaleLayer(l: SkinLayer, sx: number, sy: number, pivot: Px, W: number, H: number): void {
  mapFade(l, ([x, y]) => [pivot[0] + (x - pivot[0]) * sx, pivot[1] + (y - pivot[1]) * sy], W, H);
  if (l.repeat) l.repeat.step = [l.repeat.step[0] * sx, l.repeat.step[1] * sy];
  if (l.type === 'group') return l.children.forEach((c) => scaleLayer(c, sx, sy, pivot, W, H));
  const at = ([x, y]: Px): Px => [pivot[0] + (x - pivot[0]) * sx, pivot[1] + (y - pivot[1]) * sy];
  if (l.box) {
    const c = at([l.box.x * W, l.box.y * H]);
    l.box.x = c[0] / W;
    l.box.y = c[1] / H;
    // the box's own axes, scaled by the image-axis factors they line up with
    const cos = Math.abs(Math.cos(l.rotation));
    const sin = Math.abs(Math.sin(l.rotation));
    const [w0, h0] = [l.box.w, l.box.h];
    l.box.w *= Math.abs(sx * cos + sy * sin) / (cos + sin);
    l.box.h *= Math.abs(sx * sin + sy * cos) / (cos + sin);
    textFollowsBox(l, w0, h0);
  }
  if (l.type !== 'shape') return;
  if (l.points) l.points = l.points.map((p) => toUV(at(toPx(p, W, H)), W, H));
  if (l.kind === 'line' && l.width !== undefined && sx === sy) l.width *= Math.abs(sx);
}

/**
 * Mirror a layer across a line through a pixel pivot: 'h' flips left/right (a vertical line), 'v' upside down.
 * Points and box centres mirror; a box's rotation turns the other way; a picture also toggles its own mirror
 * (a vertical flip of a picture is a left/right mirror plus a half turn). The fade line and the repeat step
 * mirror with the layer. Pattern tiles stay anchored to the image (the film runs on seamlessly).
 */
export function flipLayer(l: SkinLayer, axis: 'h' | 'v', pivot: Px, W: number, H: number): void {
  const at = ([x, y]: Px): Px => (axis === 'h' ? [2 * pivot[0] - x, y] : [x, 2 * pivot[1] - y]);
  mapFade(l, at, W, H);
  if (l.repeat) l.repeat.step = axis === 'h' ? [-l.repeat.step[0], l.repeat.step[1]] : [l.repeat.step[0], -l.repeat.step[1]];
  if (l.type === 'group') return l.children.forEach((c) => flipLayer(c, axis, pivot, W, H));
  if (l.box) {
    const c = at([l.box.x * W, l.box.y * H]);
    l.box.x = c[0] / W;
    l.box.y = c[1] / H;
    if (isBoxed(l)) {
      l.rotation = normAngle(axis === 'h' ? -l.rotation : Math.PI - l.rotation);
      if (l.flip) delete l.flip;
      else l.flip = true;
    } else l.rotation = normAngle(-l.rotation);
  }
  if (l.type === 'shape' && l.points) l.points = l.points.map((p) => toUV(at(toPx(p, W, H)), W, H));
}

/** Pixel bounds of everything a layer draws: its geometry and every repeated copy, also inside groups. */
export function drawnBox(l: SkinLayer, W: number, H: number): PxBox | undefined {
  let b: PxBox | undefined;
  if (l.type === 'group') {
    for (const c of l.children) {
      const cb = drawnBox(c, W, H);
      if (cb) b = b ? [Math.min(b[0], cb[0]), Math.min(b[1], cb[1]), Math.max(b[2], cb[2]), Math.max(b[3], cb[3])] : cb;
    }
  } else b = layerBox(l, W, H);
  if (!b || !l.repeat || l.repeat.count < 2) return b;
  const dx = (l.repeat.count - 1) * l.repeat.step[0] * W;
  const dy = (l.repeat.count - 1) * l.repeat.step[1] * H;
  return [Math.min(b[0], b[0] + dx), Math.min(b[1], b[1] + dy), Math.max(b[2], b[2] + dx), Math.max(b[3], b[3] + dy)];
}

/** Mirror several layers as one set, across the centre of what they draw (repeated copies included): it stays in place. */
export function flipLayers(ls: SkinLayer[], axis: 'h' | 'v', W: number, H: number): void {
  let b: PxBox | undefined;
  for (const l of ls) {
    const lb = drawnBox(l, W, H);
    if (lb) b = b ? [Math.min(b[0], lb[0]), Math.min(b[1], lb[1]), Math.max(b[2], lb[2]), Math.max(b[3], lb[3])] : lb;
  }
  if (!b) return;
  const pivot = boxCentre(b);
  for (const l of ls) flipLayer(l, axis, pivot, W, H);
}

/** Smallest box side in pixels a resize leaves. */
const MIN_PX = 1;

/**
 * Resize a box shape by dragging one handle to a pixel point. (hx, hy) is the handle in the box's own frame
 * (-1, 0 or 1 per axis: corners move both sides, edges one); the opposite side stays put. `keep` holds the
 * proportions (corner handles).
 */
export function resizeBox(s: BoxLayer, hx: number, hy: number, p: Px, keep: boolean, W: number, H: number): void {
  const b = s.box!;
  const c: Px = [b.x * W, b.y * H];
  const hw = (b.w * W) / 2;
  const hh = (b.h * H) / 2;
  const local = rotatePx(p, -s.rotation, c);
  const lx = local[0] - c[0];
  const ly = local[1] - c[1];
  let w = hx ? Math.max(MIN_PX, hx * lx + hw) : hw * 2;
  let h = hy ? Math.max(MIN_PX, hy * ly + hh) : hh * 2;
  if (keep && hx && hy && hw > 0 && hh > 0) {
    const k = Math.max(w / (hw * 2), h / (hh * 2));
    w = hw * 2 * k;
    h = hh * 2 * k;
  }
  // new centre in the box frame: the fixed side plus half the new size towards the handle
  const cx = hx ? -hx * hw + (hx * w) / 2 : 0;
  const cy = hy ? -hy * hh + (hy * h) / 2 : 0;
  const nc = rotatePx([c[0] + cx, c[1] + cy], s.rotation, c);
  s.box = { x: nc[0] / W, y: nc[1] / H, w: w / W, h: h / H };
  textFollowsBox(s, b.w, b.h);
}

/** Fewest points a polygon / line keeps. */
export const minPoints = (s: SkinShape): number => (s.kind === 'polygon' ? 3 : 2);

/** Index of the point within `tol` pixels of p, if any. */
export function pointNear(s: SkinShape, p: Px, tol: number, W: number, H: number): number | undefined {
  const pts = (s.points ?? []).map((q) => toPx(q, W, H));
  let best: number | undefined;
  let bd = tol;
  pts.forEach((q, i) => {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

/**
 * The segment within `tol` pixels of p: the index to insert a new point at, and where on the segment.
 * Polygons include the closing segment.
 */
export function segmentNear(s: SkinShape, p: Px, tol: number, W: number, H: number): { index: number; at: Px } | undefined {
  const pts = (s.points ?? []).map((q) => toPx(q, W, H));
  const n = pts.length;
  const segs = s.kind === 'polygon' ? n : n - 1;
  let best: { index: number; at: Px } | undefined;
  let bd = tol;
  for (let i = 0; i < segs; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    const q: Px = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d <= bd) {
      bd = d;
      best = { index: i + 1, at: q };
    }
  }
  return best;
}

/** Insert a point (pixels) before `index`. */
export function insertPoint(s: SkinShape, index: number, p: Px, W: number, H: number): void {
  const pts = [...(s.points ?? [])];
  pts.splice(index, 0, toUV(p, W, H));
  s.points = pts;
}

/** Remove a point if the shape keeps enough. Returns whether it did. */
export function removePoint(s: SkinShape, index: number): boolean {
  const pts = s.points ?? [];
  if (pts.length <= minPoints(s) || index < 0 || index >= pts.length) return false;
  s.points = pts.filter((_, i) => i !== index);
  return true;
}

/** Move one point to a pixel position. */
export function setPoint(s: SkinShape, index: number, p: Px, W: number, H: number): void {
  const pts = [...(s.points ?? [])];
  if (index < 0 || index >= pts.length) return;
  pts[index] = toUV(p, W, H);
  s.points = pts;
}

/**
 * A shape's placement as the properties panel shows it, in pixels of the document: centre, size and rotation
 * (degrees). Boxes: their own frame. Polygons/lines: the axis-aligned bounds (rotation turns the points, so 0).
 */
export function placement(l: SkinLayer, W: number, H: number): { x: number; y: number; w: number; h: number; rot: number } | undefined {
  if (l.type !== 'group' && l.box) return { x: l.box.x * W, y: l.box.y * H, w: l.box.w * W, h: l.box.h * H, rot: (l.rotation * 180) / Math.PI };
  const b = layerBox(l, W, H);
  if (!b) return undefined;
  const [x, y] = boxCentre(b);
  return { x, y, w: b[2] - b[0], h: b[3] - b[1], rot: 0 };
}

/** Change one placement value of a layer (pixels / degrees), the others staying. */
export function setPlacement(l: SkinLayer, key: 'x' | 'y' | 'w' | 'h' | 'rot', value: number, W: number, H: number): void {
  const now = placement(l, W, H);
  if (!now || !Number.isFinite(value)) return;
  if (key === 'x') return translateLayer(l, value - now.x, 0, W, H);
  if (key === 'y') return translateLayer(l, 0, value - now.y, W, H);
  if (key === 'rot') return rotateLayer(l, ((value - now.rot) * Math.PI) / 180, [now.x, now.y], W, H);
  const v = Math.max(MIN_PX, value);
  if (l.type !== 'group' && l.box) {
    const [w0, h0] = [l.box.w, l.box.h];
    if (key === 'w') l.box.w = v / W;
    else l.box.h = v / H;
    textFollowsBox(l, w0, h0);
    return;
  }
  // bounds of points (or a group): scale about the centre; a flat side (e.g. a horizontal line's height) can't
  const old = key === 'w' ? now.w : now.h;
  if (old < 1e-6) return;
  const k = v / old;
  scaleLayer(l, key === 'w' ? k : 1, key === 'h' ? k : 1, [now.x, now.y], W, H);
}
