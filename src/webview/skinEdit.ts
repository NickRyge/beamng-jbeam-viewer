// Skin editor document + rasterizer (docs/texture-editor-spec.md). The document is plain JSON in UV space;
// the rasterizer draws it into three canvases (colour, metallic, roughness) that the car and the flat view
// use as live textures. Rendering only: saving/exporting goes through the host.
import * as THREE from 'three';
import { builtinTile, mixBytes, normalizeTile, type Tile } from '../skin/pattern';
import { translateLayer } from '../skin/transform';
import { PartTris } from '../skin/subpart';
import { blurAlpha, normalBytes, RELIEF_MAX } from '../skin/relief';
import { hasRelief, hasSubpart, SKIN_MAPS, type SkinExportMap, type SkinGroup, type SkinLeaf, type SkinRelief, type SubpartStep, type BuiltinTile, type DataMode, type SkinDoc, type SkinImage, type SkinLayer, type SkinMap, type SkinMaterial, type SkinPattern, type SkinShape, type SkinText } from '../skin/project';
import { layoutText, type SkinFonts } from './skinText';

export type { SkinDoc, SkinMaterial } from '../skin/project';
export { blankSkin } from '../skin/project';

/**
 * Live quality (U4): the width of the working canvases the car and the flat view show. Only the live preview:
 * an export always draws at the project's export size. "native" is the export size itself.
 */
export const LIVE_QUALITY = { low: 1024, medium: 2048, high: 4096, native: 0 } as const;
export type LiveQuality = keyof typeof LIVE_QUALITY;
export const isLiveQuality = (v: unknown): v is LiveQuality => typeof v === 'string' && Object.hasOwn(LIVE_QUALITY, v);

/** 0..1 -> 0..255 */
const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);

/**
 * A shape's outline in pixels of a w×h image (u*w, v*h). Rotation turns rect/ellipse about their centre in
 * pixel space. Lines are open paths (stroked with lineWidth = width * h).
 */
export function shapePath(s: SkinShape, w: number, h: number): Path2D {
  const p = new Path2D();
  if (s.box) {
    const b = s.box;
    const local = new Path2D();
    if (s.kind === 'ellipse') local.ellipse(0, 0, (b.w * w) / 2, (b.h * h) / 2, 0, 0, Math.PI * 2);
    else local.rect((-b.w * w) / 2, (-b.h * h) / 2, b.w * w, b.h * h);
    p.addPath(local, new DOMMatrix().translate(b.x * w, b.y * h).rotate((s.rotation * 180) / Math.PI));
    return p;
  }
  const pts = s.points ?? [];
  pts.forEach(([u, v], i) => (i ? p.lineTo(u * w, v * h) : p.moveTo(u * w, v * h)));
  if (s.kind === 'polygon') p.closePath();
  return p;
}

/**
 * What the canvases show, per layer, for finding what changed: inside a group each layer counts by itself
 * (drawing into a clipped group only redraws the new shape's area); a group counts by its own settings (its
 * fade, opacity, clip, ... changed: all of it). Under a repeat the whole repeated layer counts as one (a
 * change inside shows in every copy).
 */
function collectShown(layers: SkinLayer[], w: number, h: number, out: Map<string, { json: string; index: string; bounds?: PixelRect }>, parent: string): void {
  layers.forEach((l, i) => {
    const index = `${parent}|${i}`;
    if (l.type === 'group' && !(l.repeat && l.repeat.count > 1)) {
      const { children, ...own } = l;
      out.set(l.id, { json: JSON.stringify(own), index, bounds: layerBounds(l, w, h) });
      collectShown(children, w, h, out, l.id);
    } else out.set(l.id, { json: JSON.stringify(l), index, bounds: layerBounds(l, w, h) });
  });
}

/**
 * A part's skin-UV triangles as one pixel path: each triangle moved into the 0..1 tile of its centre (the
 * image repeats) and wound the same way, so overlapping triangles never cancel out under the nonzero rule.
 */
export function partPath(t: Float32Array, w: number, h: number, x0 = 0, y0 = 0): Path2D {
  const p = new Path2D();
  for (let i = 0; i + 5 < t.length; i += 6) {
    let ax = t[i]!, ay = t[i + 1]!, bx = t[i + 2]!, by = t[i + 3]!, cx = t[i + 4]!, cy = t[i + 5]!;
    const ox = Math.floor((ax + bx + cx) / 3);
    const oy = Math.floor((ay + by + cy) / 3);
    if ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay) < 0) [bx, by, cx, cy] = [cx, cy, bx, by];
    p.moveTo(x0 + (ax - ox) * w, y0 + (ay - oy) * h);
    p.lineTo(x0 + (bx - ox) * w, y0 + (by - oy) * h);
    p.lineTo(x0 + (cx - ox) * w, y0 + (cy - oy) * h);
    p.closePath();
  }
  return p;
}

/** A lasso area (u, v, ... on the sheet) as a path; w, h: pixels per sheet, (x0, y0): where the sheet's corner is. */
export function lassoPath(pts: readonly number[], w: number, h: number, x0 = 0, y0 = 0): Path2D {
  const p = new Path2D();
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = x0 + pts[i]! * w;
    const y = y0 + pts[i + 1]! * h;
    if (i) p.lineTo(x, y);
    else p.moveTo(x, y);
  }
  p.closePath();
  return p;
}

/**
 * Where a clipped part shows, painted in black into ctx: the whole part, or its subpart (the faces' triangles,
 * then each step in order, added or cut), kept inside the part's triangles. w, h: pixels per sheet; (x0, y0):
 * where the sheet's corner is; edge: the triangles' outline width (seams).
 */
export function paintPartArea(
  ctx: CanvasRenderingContext2D,
  t: Float32Array,
  faces: readonly number[] | undefined,
  steps: readonly SubpartStep[] | undefined,
  w: number,
  h: number,
  x0 = 0,
  y0 = 0,
  edge = 1.5,
): void {
  const tris = (p: Path2D, c: CanvasRenderingContext2D) => {
    c.fill(p);
    if (edge > 0) c.stroke(p);
  };
  const setUp = (c: CanvasRenderingContext2D) => {
    c.fillStyle = '#000';
    c.strokeStyle = '#000';
    c.lineWidth = edge;
    c.lineJoin = 'round';
  };
  setUp(ctx);
  const whole = partPath(t, w, h, x0, y0);
  if (faces === undefined && steps === undefined) return tris(whole, ctx);
  const pt = partTris(t);
  // brushed triangles only: drawn straight in (they are the part's own triangles)
  if (!steps?.length) {
    if (faces?.length) tris(partPath(pt.subset(pt.select(faces)), w, h, x0, y0), ctx);
    return;
  }
  // with steps: the subpart apart (cuts take away only from it), kept inside the part, then into ctx
  const cv = ctx.canvas;
  const canvasLike = () => {
    const o = document.createElement('canvas');
    o.width = cv.width;
    o.height = cv.height;
    const c = o.getContext('2d')!;
    c.setTransform(ctx.getTransform());
    setUp(c);
    return { o, c };
  };
  const { o: off, c } = canvasLike();
  if (faces?.length) tris(partPath(pt.subset(pt.select(faces)), w, h, x0, y0), c);
  for (const st of steps) {
    c.globalCompositeOperation = st.cut ? 'destination-out' : 'source-over';
    if ('lasso' in st) c.fill(lassoPath(st.lasso, w, h, x0, y0));
    else tris(partPath(pt.subset(pt.select(st.tris)), w, h, x0, y0), c);
  }
  // the part (filled and edged) on a canvas of its own, then one destination-in with it: a fill and a stroke each
  // done destination-in would keep only the stroke (the triangle edges)
  const { o: inside, c: ic } = canvasLike();
  tris(whole, ic);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(inside, 0, 0);
  const keep = ctx.getTransform();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(off, 0, 0);
  ctx.setTransform(keep);
  off.width = off.height = inside.width = inside.height = 0;
}

/** A cheap hash of a text (mask cache keys). */
function hashText(t: string): string {
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** A cheap hash of a subpart's points (mask cache keys). */
function hashPoints(pts: readonly number[]): string {
  let h = 2166136261;
  for (const x of pts) h = Math.imul(h ^ Math.round(x * 1e5), 16777619);
  return (h >>> 0).toString(36);
}

/** The PartTris of a part's triangle list (made once per list). */
const partTrisCache = new WeakMap<Float32Array, PartTris>();
export function partTris(t: Float32Array): PartTris {
  let p = partTrisCache.get(t);
  if (!p) partTrisCache.set(t, (p = new PartTris(t)));
  return p;
}

/** Pixel rectangle [x0, y0, x1, y1). */
export type PixelRect = [number, number, number, number];

/** Where a layer can paint in a w×h image (rotation, line width and a margin for anti-aliasing included). */
export function layerBounds(l: SkinLayer, w: number, h: number): PixelRect | undefined {
  if (l.repeat && l.repeat.count > 1) {
    const one = layerBounds({ ...l, repeat: undefined } as SkinLayer, w, h);
    if (!one) return undefined;
    const dx = (l.repeat.count - 1) * l.repeat.step[0] * w;
    const dy = (l.repeat.count - 1) * l.repeat.step[1] * h;
    return [Math.min(one[0], one[0] + dx), Math.min(one[1], one[1] + dy), Math.max(one[2], one[2] + dx), Math.max(one[3], one[3] + dy)];
  }
  if (l.type === 'group') {
    let r: PixelRect | undefined;
    for (const c of l.children) r = unionRect(r, layerBounds(c, w, h));
    return r;
  }
  // a text's letters may reach past its em box (accents, descenders, italics) and its outline further still
  const pad = 3 + (l.type === 'text' ? l.size * h * 0.4 + (l.outline ? l.outline.width * h : 0) : 0);
  if (l.box) {
    const hw = (l.box.w * w) / 2;
    const hh = (l.box.h * h) / 2;
    const c = Math.abs(Math.cos(l.rotation));
    const s = Math.abs(Math.sin(l.rotation));
    const ex = hw * c + hh * s + pad;
    const ey = hw * s + hh * c + pad;
    return [l.box.x * w - ex, l.box.y * h - ey, l.box.x * w + ex, l.box.y * h + ey];
  }
  const pts = (l.type === 'shape' && l.points) || [];
  if (!pts.length || l.type !== 'shape') return undefined;
  const half = l.kind === 'line' ? Math.max(0.5, (l.width ?? 0.005) * h) / 2 : 0;
  const xs = pts.map((p) => p[0] * w);
  const ys = pts.map((p) => p[1] * h);
  return [Math.min(...xs) - half - pad, Math.min(...ys) - half - pad, Math.max(...xs) + half + pad, Math.max(...ys) + half + pad];
}

function unionRect(a: PixelRect | undefined, b: PixelRect | undefined): PixelRect | undefined {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

/** A box layer's outline (rectangle) in pixels of a w×h image, turned about its centre: images pick by their box. */
export function boxPath(l: { box?: { x: number; y: number; w: number; h: number }; rotation: number }, w: number, h: number): Path2D {
  const p = new Path2D();
  const b = l.box;
  if (!b) return p;
  const local = new Path2D();
  local.rect((-b.w * w) / 2, (-b.h * h) / 2, b.w * w, b.h * h);
  p.addPath(local, new DOMMatrix().translate(b.x * w, b.y * h).rotate((l.rotation * 180) / Math.PI));
  return p;
}

/** A decoded picture the rasterizer can draw (an <img> or a canvas). */
export type SkinPicture = HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/** The style a material paints into one map. */
function styleFor(m: { color: string; metallic: number; roughness: number }, map: SkinMap, data: DataMode): string {
  if (map === 'color') return m.color;
  const x = byte(map === 'metallic' ? m.metallic : m.roughness);
  return data === 'red' ? `rgb(${x},0,0)` : `rgb(${x},${x},${x})`;
}

/** One map's tile as an opaque canvas (data maps red-only or grey). */
function colouredTile(t: Tile, base: SkinMaterial, to: { color: string; metallic: number; roughness: number }, map: SkinMap, data: DataMode): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = t.w;
  c.height = t.h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(t.w, t.h);
  for (let i = 0; i < t.v.length; i++) {
    const [r, g, b] = mixBytes(base, to, map, t.v[i]!);
    const grey = map === 'color' || data === 'grey';
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = grey ? g : 0;
    img.data[i * 4 + 2] = grey ? b : 0;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** The skin editor's live maps as the views use them: layers only (premultiplied), the background in uniforms. */
export interface SkinTextures {
  color: THREE.Texture;
  metallic: THREE.Texture;
  roughness: THREE.Texture;
  /** Background colour, sRGB 0..1 (the shaders blend it under the layers, in sRGB like the 2D canvas does). */
  bg: THREE.Vector3;
  /** Background metallic (x) and roughness (y). */
  bgMR: THREE.Vector2;
  /** The relief's heights (R raised, G sunk; reliefGlsl.ts makes the normals), whether there is any (1/0), and
   * its pixels per export pixel. */
  relief: THREE.Texture;
  hasRelief: { value: number };
  reliefK: { value: number };
}

export class SkinRaster {
  readonly color = document.createElement('canvas');
  /** The live relief heights (the working size; see updateRelief). */
  readonly heights = document.createElement('canvas');
  readonly metallic = document.createElement('canvas');
  readonly roughness = document.createElement('canvas');
  /**
   * Live textures (shared by the car's and the flat view's renderers; each uploads on change). The canvases hold
   * the layers over transparency; the background is a uniform, so changing it uploads nothing.
   */
  readonly textures: SkinTextures;

  /** What the canvases show: background + size, and per top-level layer its JSON, position and bounds. */
  private shown: { key: string; layers: Map<string, { json: string; index: string; bounds?: PixelRect }> } | undefined;
  /** The region changed by the last render (undefined: nothing; 'full': everything). Uploaded by upload(). */
  private dirty: PixelRect | 'full' | undefined;
  /** Source wrappers for partial uploads (never rendered, so three uploads them with texSubImage2D). */
  private readonly sources: Record<SkinMap, THREE.Texture>;
  /** Pixels uploaded by the last partial upload (for tests). */
  lastUpload: { kind: 'none' | 'partial' | 'full'; rect?: PixelRect } = { kind: 'none' };
  /** How many uploads of each kind so far (for tests: a background change must not upload). */
  readonly uploads = { full: 0, partial: 0 };
  /** Decoded pictures of image layers, by file name; layers whose picture is missing are skipped. */
  private readonly pictures = new Map<string, SkinPicture>();
  /** A picture's alpha filled with one style (data maps, tinted colour), by `file|style`. */
  private readonly masks = new Map<string, HTMLCanvasElement>();

  /** Live quality; the next render() resizes the canvases (a full redraw). */
  quality: LiveQuality = 'medium';
  /** The largest texture the GPU takes (set by main.ts from the renderer). */
  maxWidth = 16384;

  /** The working canvases' width for a document: the quality's width, never above the export width or the GPU limit. */
  liveWidth(doc: SkinDoc): number {
    const q = LIVE_QUALITY[this.quality] || doc.width;
    // the height follows the export's proportions and must fit too
    const byHeight = Math.floor((this.maxWidth * doc.width) / doc.height);
    return Math.max(1, Math.min(q, doc.width, this.maxWidth, byHeight));
  }

  constructor() {
    const tex = (c: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(c);
      t.flipY = false; // canvas row 0 = v 0, like the skin PNGs
      // raw sRGB values, premultiplied: the shaders blend the background like the canvas (and the export) does,
      // and filtering at shape edges does not pull in the black of transparent pixels
      t.colorSpace = THREE.NoColorSpace;
      t.premultiplyAlpha = true;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      return t;
    };
    this.textures = {
      color: tex(this.color),
      metallic: tex(this.metallic),
      roughness: tex(this.roughness),
      bg: new THREE.Vector3(1, 1, 1),
      bgMR: new THREE.Vector2(0, 0),
      relief: (() => {
        const t = new THREE.CanvasTexture(this.heights);
        t.flipY = false;
        t.colorSpace = THREE.NoColorSpace;
        t.premultiplyAlpha = false;
        t.generateMipmaps = false;
        t.minFilter = t.magFilter = THREE.NearestFilter;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        return t;
      })(),
      hasRelief: { value: 0 },
      reliefK: { value: 1 },
    };
    this.heights.getContext('2d', { willReadFrequently: true });
    this.heights.width = this.heights.height = 1;
    this.heightsSrc = new THREE.Texture(this.heights);
    this.heightsSrc.flipY = false;
    // CPU-backed canvases: uploading a GPU-backed 2D canvas to WebGL reads it back first (measured: ~60 ms per frame)
    for (const c of [this.color, this.metallic, this.roughness]) c.getContext('2d', { willReadFrequently: true });
    const src = (c: HTMLCanvasElement) => {
      const t = new THREE.Texture(c);
      t.flipY = false;
      return t;
    };
    this.sources = { color: src(this.color), metallic: src(this.metallic), roughness: src(this.roughness) };
  }

  /**
   * Redraw the working canvases from the document: only the area that changed since the last render (the old
   * and new bounds of changed, added, removed or restacked layers), or everything when the size changed. Then
   * upload() sends that area to each renderer. The background only sets uniforms.
   */
  render(doc: SkinDoc): void {
    this.setBackground(doc.background);
    const w = this.liveWidth(doc);
    const h = Math.max(1, Math.round((w * doc.height) / doc.width));
    let full = false;
    if (this.color.width !== w || this.color.height !== h) {
      for (const c of [this.color, this.metallic, this.roughness]) {
        c.width = w;
        c.height = h;
      }
      // GPU storage is allocated once per size: a resized canvas needs fresh textures in every renderer
      for (const t of this.maps()) t.dispose();
      full = true;
    }
    const key = `${w}x${h}`;
    const layers = new Map<string, { json: string; index: string; bounds?: PixelRect }>();
    collectShown(doc.layers, w, h, layers, '');
    let rect: PixelRect | undefined;
    if (full || !this.shown || this.shown.key !== key) full = true;
    else {
      for (const [id, now] of layers) {
        const was = this.shown.layers.get(id);
        if (was && was.json === now.json && was.index === now.index) continue;
        rect = unionRect(unionRect(rect, was?.bounds), now.bounds);
      }
      for (const [id, was] of this.shown.layers) if (!layers.has(id)) rect = unionRect(rect, was.bounds);
    }
    this.shown = { key, layers };
    const clip: PixelRect | undefined = rect && [Math.max(0, Math.floor(rect[0])), Math.max(0, Math.floor(rect[1])), Math.min(w, Math.ceil(rect[2])), Math.min(h, Math.ceil(rect[3]))];
    this.updateRelief(doc, w, h);
    if (!full && (!clip || clip[2] <= clip[0] || clip[3] <= clip[1])) return; // nothing visible changed
    // a large change is cheaper as one full upload
    if (clip && (clip[2] - clip[0]) * (clip[3] - clip[1]) > w * h * 0.5) full = true;
    const canvases = { color: this.color, metallic: this.metallic, roughness: this.roughness };
    for (const map of SKIN_MAPS) {
      const ctx = canvases[map].getContext('2d')!;
      ctx.save();
      if (!full && clip) {
        ctx.beginPath();
        ctx.rect(clip[0], clip[1], clip[2] - clip[0], clip[3] - clip[1]);
        ctx.clip();
      }
      this.drawMap(doc, map, ctx, w, h, 'grey', false, full ? undefined : clip);
      ctx.restore();
    }
    this.dirty = full ? 'full' : unionRect(this.dirty === 'full' ? undefined : this.dirty, clip);
    if (full) this.dirty = 'full';
  }

  /**
   * Send what the last render changed to the GPU, in every renderer that shows the skin (each WebGL context
   * holds its own copy). A partial change goes up as a sub-rectangle (texSubImage2D), not the whole canvas.
   */
  upload(renderers: THREE.WebGLRenderer[]): void {
    const rd = this.reliefDirty;
    this.reliefDirty = undefined;
    if (rd === 'full') this.textures.relief.needsUpdate = true;
    else if (rd) {
      const region = new THREE.Box2(new THREE.Vector2(rd[0], rd[1]), new THREE.Vector2(rd[2], rd[3]));
      for (const r of renderers) r.copyTextureToTexture(this.heightsSrc, this.textures.relief, region, new THREE.Vector2(rd[0], rd[1]));
    }
    const d = this.dirty;
    this.dirty = undefined;
    if (!d) return;
    if (d === 'full') {
      for (const t of this.maps()) t.needsUpdate = true;
      this.lastUpload = { kind: 'full' };
      this.uploads.full++;
      return;
    }
    const region = new THREE.Box2(new THREE.Vector2(d[0], d[1]), new THREE.Vector2(d[2], d[3]));
    const at = new THREE.Vector2(d[0], d[1]);
    for (const r of renderers) for (const map of SKIN_MAPS) r.copyTextureToTexture(this.sources[map], this.textures[map], region, at);
    this.lastUpload = { kind: 'partial', rect: d };
    this.uploads.partial++;
  }


  // ---------------------------------------------------------------- patterns

  /** Tile values 0..1 by `tile|normalize` (built-in, or a picture's brightness). */
  private readonly tiles = new Map<string, Tile>();
  /** A tile coloured for one map, by `tile|normalize|base|to|map|data`. */
  private readonly tileCanvases = new Map<string, HTMLCanvasElement>();

  /** The tile's values, or undefined while its picture is missing. */
  tileOf(p: SkinPattern): Tile | undefined {
    const key = `${p.tile}|${p.normalize}`;
    let t = this.tiles.get(key);
    if (t) return t;
    if (p.tile.startsWith('builtin:')) t = builtinTile(p.tile.slice(8) as BuiltinTile);
    else {
      const pic = this.pictures.get(p.tile);
      if (!pic || !pic.width || !pic.height) return undefined;
      const c = document.createElement('canvas');
      c.width = pic.width;
      c.height = pic.height;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(pic, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const v = new Float32Array(c.width * c.height);
      // brightness (Rec. 709 luma on the sRGB bytes): a tile cut from a red-only data map reads its red channel
      const redOnly = Array.from({ length: v.length }, (_, i) => d[i * 4 + 1] === 0 && d[i * 4 + 2] === 0).every(Boolean);
      for (let i = 0; i < v.length; i++) v[i] = (redOnly ? d[i * 4]! : 0.2126 * d[i * 4]! + 0.7152 * d[i * 4 + 1]! + 0.0722 * d[i * 4 + 2]!) / 255;
      t = { w: c.width, h: c.height, v };
    }
    if (p.normalize) t = normalizeTile(t);
    this.tiles.set(key, t);
    return t;
  }

  /**
   * The fill for a material in one map: a flat style, or its pattern (the tile coloured base..to, repeated from the
   * image's top-left corner at `size` export pixels, turned by `rotation`). `k` = canvas pixels per export pixel.
   */
  private fillFor(ctx: CanvasRenderingContext2D, m: SkinMaterial, map: SkinMap, data: DataMode, k: number, pre?: DOMMatrix): string | CanvasPattern {
    const p = m.pattern;
    const t = p && this.tileOf(p);
    if (!p || !t) {
      ctx.imageSmoothingEnabled = true;
      return styleFor(m, map, data);
    }
    const key = `${p.tile}|${p.normalize}|${m.color},${m.metallic},${m.roughness}|${p.to.color},${p.to.metallic},${p.to.roughness}|${map}|${data}`;
    let c = this.tileCanvases.get(key);
    if (!c) {
      c = colouredTile(t, m, p.to, map, data);
      this.tileCanvases.set(key, c);
    }
    const pat = ctx.createPattern(c, 'repeat')!;
    const s = (p.size * k) / t.w;
    // crisp tile pixels when enlarged (a 10 px film tile at export size), smoothed when shrunk (the working preview)
    ctx.imageSmoothingEnabled = s < 1;
    const own = new DOMMatrix().rotate((p.rotation * 180) / Math.PI).scale(s, s);
    // `pre`: drawing under a transform of its own (a text): undo it, so the tile stays anchored to the image corner
    pat.setTransform(pre ? pre.multiply(own) : own);
    return pat;
  }

  /** Add or replace an image layer's picture; the next render redraws everything (layers using it may be anywhere). */
  setPicture(file: string, pic: SkinPicture): void {
    this.pictures.set(file, pic);
    this.pictureEpoch++;
    for (const k of [...this.masks.keys()]) if (k.startsWith(`${file}|`)) this.masks.delete(k);
    for (const m of [this.tiles, this.tileCanvases]) for (const k of [...m.keys()]) if (k.startsWith(`${file}|`)) m.delete(k);
    this.shown = undefined;
  }

  /** Drop every picture (a new or opened project). */
  clearPictures(): void {
    this.pictures.clear();
    this.pictureEpoch++;
    this.masks.clear();
    for (const k of [...this.tiles.keys()]) if (!k.startsWith('builtin:')) this.tiles.delete(k);
    for (const k of [...this.tileCanvases.keys()]) if (!k.startsWith('builtin:')) this.tileCanvases.delete(k);
    this.shown = undefined;
  }

  hasPicture(file: string): boolean {
    return this.pictures.has(file);
  }

  /** The picture's alpha filled with a flat style (cached per file and style). */
  private masked(file: string, pic: SkinPicture, style: string): HTMLCanvasElement {
    const key = `${file}|${style}`;
    let c = this.masks.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = pic.width;
    c.height = pic.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(pic, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = style;
    ctx.fillRect(0, 0, c.width, c.height);
    this.masks.set(key, c);
    return c;
  }

  /** One image layer into one map: its own colours (colour map, untinted) or its alpha filled with the material. */
  private drawImageLayer(l: SkinImage, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode): void {
    const pic = this.pictures.get(l.file);
    if (!pic || !pic.width || !pic.height) return;
    const src = map === 'color' && !l.tint ? pic : this.masked(l.file, pic, styleFor(l.material, map, data));
    const bw = l.box.w * w;
    const bh = l.box.h * h;
    ctx.save();
    ctx.globalAlpha = l.opacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(l.box.x * w, l.box.y * h);
    ctx.rotate(l.rotation);
    if (l.flip) ctx.scale(-1, 1);
    ctx.drawImage(src, -bw / 2, -bh / 2, bw, bh);
    ctx.restore();
  }

  /** The computer's fonts (set by main.ts); without them texts are not drawn. */
  fonts: SkinFonts | undefined;

  /**
   * One text layer into one map: the lines laid out at the layer's size, fitted into its box (turned, mirrored),
   * the outline stroked under the fill. Waits (draws nothing) while its font loads.
   */
  private drawTextLayer(l: SkinText, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode, k: number): void {
    const px = l.size * h;
    const use = this.fonts?.use(l.font, px);
    if (!use || !l.text.trim() || px <= 0) return;
    const t = layoutText(ctx, use, l, px);
    const bw = l.box.w * w;
    const bh = l.box.h * h;
    if (t.width <= 0 || t.height <= 0 || bw <= 0 || bh <= 0) return;
    ctx.save();
    const before = ctx.getTransform();
    ctx.translate(l.box.x * w, l.box.y * h);
    ctx.rotate(l.rotation);
    if (l.flip) ctx.scale(-1, 1);
    // fitted into the box: normally the width setting (scaleX) and 1; a stand-in font is squeezed into place
    ctx.scale(bw / t.width, bh / t.height);
    ctx.globalAlpha = l.opacity;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const pre = ctx.getTransform().inverse().multiply(before);
    const fill = this.fillFor(ctx, l.material, map, data, k, pre);
    const xAt = (i: number) => (l.align === 'left' ? -t.width / 2 : l.align === 'right' ? t.width / 2 - t.widths[i]! : -t.widths[i]! / 2);
    const yAt = (i: number) => -t.height / 2 + px / 2 + i * l.leading * px;
    if (l.outline && l.outline.width > 0) {
      ctx.strokeStyle = styleFor({ color: l.outline.color, metallic: l.material.metallic, roughness: l.material.roughness }, map, data);
      // twice the width: the fill covers the inner half
      ctx.lineWidth = (2 * l.outline.width * h * t.width) / bw;
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      t.lines.forEach((line, i) => line && ctx.strokeText(line, xAt(i), yAt(i)));
    }
    ctx.fillStyle = fill;
    t.lines.forEach((line, i) => line && ctx.fillText(line, xAt(i), yAt(i)));
    ctx.restore();
  }

  /** Texts are measured with their fonts: when a font arrives, everything is drawn again. */
  fontsChanged(): void {
    this.shown = undefined;
    this.pictureEpoch++;
  }

  private maps(): THREE.Texture[] {
    return [this.textures.color, this.textures.metallic, this.textures.roughness];
  }

  /** The background into the shaders' uniforms. */
  private setBackground(m: SkinDoc['background']): void {
    const c = new THREE.Color(m.color); // parses as sRGB into linear working space
    this.textures.bg.set(...(c.convertLinearToSRGB().toArray() as [number, number, number]));
    this.textures.bgMR.set(Math.min(1, Math.max(0, m.metallic)), Math.min(1, Math.max(0, m.roughness)));
  }

  /**
   * Draw one map of a document at any size (the working canvases, or an export). Data maps carry the value
   * in red only, or in R, G and B (`grey`); the shaders read .r either way. Without `background` the layers
   * are drawn over transparency (the working canvases: the views blend the background in).
   */
  drawMap(doc: SkinDoc, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode, background = true, area?: PixelRect): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (background) {
      ctx.fillStyle = styleFor(doc.background, map, data);
      ctx.fillRect(0, 0, w, h);
    } else ctx.clearRect(0, 0, w, h);
    this.area = area;
    this.drawLayers(doc.layers, map, ctx, w, h, data, w / doc.width);
    this.area = undefined;
  }
  /** The area being redrawn (undefined: all): layers drawn apart only draw that much of themselves. */
  private area: PixelRect | undefined;

  /** Layers in order (the last on top). A see-through group is drawn apart and blended once, like an image editor. */
  private drawLayers(layers: SkinLayer[], map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode, k: number): void {
    for (const l of layers) {
      if (!l.visible || l.opacity <= 0) continue;
      // a faded layer, or a see-through group, is drawn apart and blended once (like an image editor)
      if (l.fade || (l.type === 'group' && (l.opacity < 1 || this.clipMask(l, w, h)))) this.drawIsolated(l, map, ctx, w, h, data, k);
      else this.drawOne(l, map, ctx, w, h, data, k);
    }
  }

  /** One layer straight onto ctx (a group: its children; its own opacity is the caller's business). */
  private drawOne(l: SkinLayer, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode, k: number): void {
    if (l.repeat && l.repeat.count > 1) {
      // each copy moved by i * step (geometry, not the canvas, so patterns stay anchored to the image corner);
      // the layer's fade is applied once over all copies by the caller
      const { count, step } = l.repeat;
      for (let i = 0; i < count; i++) {
        const c = structuredClone(l);
        delete c.repeat;
        delete c.fade;
        if (i) translateLayer(c, i * step[0] * w, i * step[1] * h, w, h);
        this.drawLayers([c], map, ctx, w, h, data, k);
      }
      return;
    }
    if (l.type === 'group') return this.drawLayers(l.children, map, ctx, w, h, data, k);
    if (l.type === 'image') return this.drawImageLayer(l, map, ctx, w, h, data);
    if (l.type === 'text') return this.drawTextLayer(l, map, ctx, w, h, data, k);
    const path = shapePath(l, w, h);
    const style = this.fillFor(ctx, l.material, map, data, k);
    ctx.globalAlpha = l.opacity;
    if (l.kind === 'line') {
      ctx.strokeStyle = style;
      ctx.lineWidth = Math.max(0.5, (l.width ?? 0.005) * h);
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.stroke(path);
    } else {
      ctx.fillStyle = style;
      ctx.fill(path);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * A layer on its own canvas (just its bounds), masked by its fade, then blended onto ctx with the group's
   * opacity. The offscreen keeps image coordinates (translated), so patterns stay anchored at the image corner.
   */
  private drawIsolated(l: SkinLayer, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode, k: number): void {
    const b = layerBounds(l, w, h);
    if (!b) return;
    const a = this.area;
    const x0 = Math.max(0, Math.floor(b[0]), a ? a[0] : 0);
    const y0 = Math.max(0, Math.floor(b[1]), a ? a[1] : 0);
    const x1 = Math.min(w, Math.ceil(b[2]), a ? a[2] : w);
    const y1 = Math.min(h, Math.ceil(b[3]), a ? a[3] : h);
    if (x1 <= x0 || y1 <= y0) return;
    const off = document.createElement('canvas');
    off.width = x1 - x0;
    off.height = y1 - y0;
    const octx = off.getContext('2d')!;
    octx.translate(-x0, -y0);
    this.drawOne(l, map, octx, w, h, data, k);
    if (l.fade) {
      const f = l.fade;
      const g = octx.createLinearGradient(f.from[0] * w, f.from[1] * h, f.to[0] * w, f.to[1] * h);
      for (const [at, op] of f.stops) g.addColorStop(Math.min(1, Math.max(0, at)), `rgba(0,0,0,${Math.min(1, Math.max(0, op))})`);
      octx.globalCompositeOperation = 'destination-in';
      octx.fillStyle = g;
      octx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    const mask = l.type === 'group' ? this.clipMask(l, w, h) : undefined;
    if (mask) {
      // keep only what lies on the part's pieces (the part's mask, made once per part and size)
      octx.globalCompositeOperation = 'destination-in';
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.drawImage(mask, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    }
    ctx.save();
    ctx.globalAlpha = l.type === 'group' ? l.opacity : 1;
    ctx.drawImage(off, x0, y0);
    ctx.restore();
    off.width = off.height = 0;
  }

  /**
   * Where "draw on one part" (a group's clip) gets a part's skin-UV triangles (u, v × 3 per triangle, v down
   * like the image); undefined: the car has no such part (the group is drawn unclipped).
   */
  private clipSource: (part: string) => Float32Array | undefined = () => undefined;
  /** Part masks (black where the part is) at one size; made once per part, dropped when the size changes. */
  private readonly clipMasks = new Map<string, HTMLCanvasElement | null>();
  private clipMaskSize = '';
  setClipSource(fn: (part: string) => Float32Array | undefined): void {
    this.clipSource = fn;
    this.clipMasks.clear();
  }
  /** How many part masks were made so far (tests: drawing into a clipped group must not make them again). */
  masksMade = 0;
  /** A clipped group's part as a w×h mask (cached), or undefined (no clip, or no such part). */
  private clipMask(g: SkinLayer, w: number, h: number): HTMLCanvasElement | undefined {
    if (g.type !== 'group' || !g.clip) return undefined;
    const size = `${w}x${h}`;
    if (size !== this.clipMaskSize) {
      for (const m of this.clipMasks.values()) if (m) m.width = m.height = 0;
      this.clipMasks.clear();
      this.clipMaskSize = size;
    }
    // one mask per set of parts and subparts (the same set in another group shares it)
    const clip = g.clip;
    const key = clip.parts.map((p) => (hasSubpart(clip, p) ? `${p}#${hashPoints(clip.faces?.[p] ?? [])}:${hashText(JSON.stringify(clip.steps?.[p] ?? null))}` : p)).join('|');
    let m = this.clipMasks.get(key);
    if (m === undefined) {
      const shown = clip.parts.map((part) => [part, this.clipSource(part)] as const).filter((x): x is readonly [string, Float32Array] => !!x[1] && x[1].length >= 6);
      m = null;
      if (shown.length) {
        m = document.createElement('canvas');
        m.width = w;
        m.height = h;
        const c = m.getContext('2d')!;
        // filled, plus a thin edge so the seams between triangles and pieces don't show the background
        for (const [part, t] of shown) paintPartArea(c, t, clip.faces?.[part], clip.steps?.[part], w, h);
        this.masksMade++;
      }
      // subpart strokes make a new set each time: keep the last few masks only (each is a full-size canvas)
      while (this.clipMasks.size >= 12) {
        const [oldKey, old] = this.clipMasks.entries().next().value!;
        if (old) old.width = old.height = 0;
        this.clipMasks.delete(oldKey);
      }
      this.clipMasks.set(key, m);
    }
    return m ?? undefined;
  }

  // ---------------------------------------------------------------- relief (heights; the views make the normals)

  /** How many times the live relief was worked out (tests). */
  reliefMade = 0;

  /**
   * The live relief heights (R raised, G sunk; the shaders turn them into normals, reliefGlsl.ts) at the working
   * size, worked out again only where a relief layer changed (its old and new bounds), like the colour maps.
   */
  private updateRelief(doc: SkinDoc, w: number, h: number): void {
    // each relief layer as drawn now (with its groups' settings) and where it can reach
    const now = new Map<string, { json: string; bounds?: PixelRect }>();
    const visit = (ls: SkinLayer[], chain: string, reach: SkinLayer | undefined, at: string) => {
      ls.forEach((l, i) => {
        if (!l.visible || l.opacity <= 0) return;
        // inside a repeated group, its copies reach as far as the group does
        const r = reach ?? (l.type === 'group' && l.repeat && l.repeat.count > 1 ? l : undefined);
        if (l.type === 'group') {
          const { children, ...own } = l;
          visit(children, `${chain}/${JSON.stringify(own)}`, r, `${at}/${i}`);
        } else if (l.material.relief && l.material.relief.height !== 0) {
          const bb = layerBounds(r ?? l, w, h);
          now.set(`${at}/${i}:${l.id}`, { json: `${chain}\n${JSON.stringify(l)}`, bounds: bb && [bb[0] - 2, bb[1] - 2, bb[2] + 2, bb[3] + 2] });
        }
      });
    };
    visit(doc.layers, '', undefined, '');
    const size = `${w}x${h}|${this.pictureEpoch}`;
    const was = this.reliefShown;
    this.reliefShown = { size, layers: now };
    const any = now.size > 0;
    this.textures.hasRelief.value = any ? 1 : 0;
    this.textures.reliefK.value = w / doc.width;
    if (!any) {
      if (this.heights.width !== 1) {
        this.heights.width = this.heights.height = 1;
        this.textures.relief.dispose();
        this.reliefDirty = undefined;
      }
      return;
    }
    let full = !was || was.size !== size || this.heights.width !== w || this.heights.height !== h;
    let rect: PixelRect | undefined;
    if (!full) {
      for (const [id, n] of now) {
        const o = was!.layers.get(id);
        if (o && o.json === n.json) continue;
        rect = unionRect(unionRect(rect, o?.bounds), n.bounds);
      }
      for (const [id, o] of was!.layers) if (!now.has(id)) rect = unionRect(rect, o.bounds);
      if (!rect) return;
      rect = [Math.max(0, Math.floor(rect[0])), Math.max(0, Math.floor(rect[1])), Math.min(w, Math.ceil(rect[2])), Math.min(h, Math.ceil(rect[3]))];
      if (rect[2] <= rect[0] || rect[3] <= rect[1]) return;
      if ((rect[2] - rect[0]) * (rect[3] - rect[1]) > w * h * 0.5) full = true;
    }
    if (this.heights.width !== w || this.heights.height !== h) {
      this.heights.width = w;
      this.heights.height = h;
      this.textures.relief.dispose();
    }
    const area: PixelRect = full ? [0, 0, w, h] : rect!;
    const aw = area[2] - area[0];
    const ah = area[3] - area[1];
    const hf = this.heightField(doc, w, h, area);
    const ctx = this.heights.getContext('2d')!;
    const img = ctx.createImageData(aw, ah);
    const d = img.data;
    for (let i = 0, o = 0; i < hf.up.length; i++, o += 4) {
      d[o] = hf.up[i]!;
      d[o + 1] = hf.down[i]!;
      d[o + 3] = 255;
    }
    ctx.putImageData(img, area[0], area[1]);
    this.reliefDirty = full || this.reliefDirty === 'full' ? 'full' : unionRect(this.reliefDirty, area);
    this.reliefMade++;
    this.lastRelief = full ? 'full' : area;
  }
  /** Source wrapper of the heights canvas for partial uploads (never rendered). */
  private heightsSrc!: THREE.Texture;
  /** The relief layers last drawn (see updateRelief), the area of the heights not yet on the GPU. */
  private reliefShown: { size: string; layers: Map<string, { json: string; bounds?: PixelRect }> } | undefined;
  private reliefDirty: PixelRect | 'full' | undefined;
  /** The area the last relief update redrew (tests: a small change must not redo the whole sheet). */
  lastRelief: PixelRect | 'full' | undefined;

  /** Pictures and fonts arriving change what relief layers draw. */
  private pictureEpoch = 0;

  /**
   * Scratch canvases for the relief, kept and reused (a canvas made per frame costs, and the browser puts new
   * canvases on the GPU, where every read back stalls): CPU-backed, grown as needed, cleared for each use.
   */
  private readonly scratch = new Map<string, { c: HTMLCanvasElement; x: CanvasRenderingContext2D }>();
  private scratchOf(name: string, w: number, h: number): { c: HTMLCanvasElement; x: CanvasRenderingContext2D } {
    let s = this.scratch.get(name);
    if (!s) {
      const c = document.createElement('canvas');
      s = { c, x: c.getContext('2d', { willReadFrequently: true })! };
      this.scratch.set(name, s);
    }
    if (s.c.width < w || s.c.height < h) {
      s.c.width = Math.max(s.c.width, w);
      s.c.height = Math.max(s.c.height, h);
    }
    const x = s.x;
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.globalCompositeOperation = 'source-over';
    x.filter = 'none';
    x.clearRect(0, 0, w, h);
    return s;
  }
  /** Let the scratch canvases go (after an export: they grew to the export size). */
  private releaseScratch(): void {
    for (const s of this.scratch.values()) s.c.width = s.c.height = 0;
    this.scratch.clear();
  }
  /** CPU copies of the draw-on-part masks for the relief (one read back per mask, not one per frame). */
  private readonly maskCopies = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
  private cpuMask(mask: HTMLCanvasElement): HTMLCanvasElement {
    let c = this.maskCopies.get(mask);
    if (!c || c.width !== mask.width || c.height !== mask.height) {
      c = document.createElement('canvas');
      c.width = mask.width;
      c.height = mask.height;
      c.getContext('2d', { willReadFrequently: true })!.drawImage(mask, 0, 0);
      this.maskCopies.set(mask, c);
    }
    return c;
  }

  /**
   * The relief's heights in `area` of a w×h sheet (k = w / export width), in steps of HEIGHT_STEPS per relief
   * unit, raised (`up`) and sunk (`down`, as depth) apart, so each step's wall can be put on the side of the layer
   * that makes it: each relief layer's coverage with its bevel inside the outline, times its tile, its height and
   * its groups' opacity, clipped by its groups' parts and fades; raised and sunk layers added up separately.
   */
  heightField(doc: SkinDoc, w: number, h: number, area: PixelRect = [0, 0, w, h]): { up: Uint8Array; down: Uint8Array } {
    const k = w / doc.width;
    const aw = area[2] - area[0];
    const ah = area[3] - area[1];
    const found: Array<{ leaf: SkinLeaf; chain: SkinGroup[] }> = [];
    const visit = (ls: SkinLayer[], chain: SkinGroup[]) => {
      for (const l of ls) {
        if (!l.visible || l.opacity <= 0) continue;
        if (l.type === 'group') {
          if (l.repeat && l.repeat.count > 1) {
            // a repeated group: its copies, moved like drawOne does
            for (let i = 0; i < l.repeat.count; i++) {
              const c = structuredClone(l);
              delete c.repeat;
              if (i) translateLayer(c, i * l.repeat.step[0] * w, i * l.repeat.step[1] * h, w, h);
              visit(c.children, [...chain, c]);
            }
          } else visit(l.children, [...chain, l]);
        } else if (l.material.relief && l.material.relief.height !== 0) found.push({ leaf: l, chain });
      }
    };
    visit(doc.layers, []);
    const out = { up: new Uint8Array(aw * ah), down: new Uint8Array(aw * ah) };
    if (!found.length || aw <= 0 || ah <= 0) return out;
    for (const sign of [1, -1]) {
      const layers = found.filter((f) => Math.sign(f.leaf.material.relief!.height) === sign);
      if (!layers.length) continue;
      const { x: actx } = this.scratchOf('acc', aw, ah);
      actx.fillStyle = '#000';
      actx.fillRect(0, 0, aw, ah);
      actx.translate(-area[0], -area[1]);
      let drew = false;
      for (const f of layers) drew = this.drawRelief(f.leaf, f.chain, actx, w, h, k, area) || drew;
      if (!drew) continue;
      actx.setTransform(1, 0, 0, 1, 0, 0);
      const d = actx.getImageData(0, 0, aw, ah).data;
      const f = sign > 0 ? out.up : out.down;
      for (let i = 0; i < f.length; i++) f[i] = d[i * 4]!;
    }
    return out;
  }

  /** One relief layer added onto the accumulator (black = 0, 255 = RELIEF_MAX units, 'lighter'). False: nothing drawn. */
  private drawRelief(leaf: SkinLeaf, chain: SkinGroup[], actx: CanvasRenderingContext2D, w: number, h: number, k: number, area: PixelRect): boolean {
    const r = leaf.material.relief!;
    const b = layerBounds(leaf, w, h);
    if (!b) return false;
    const blur = (r.edge * k) / 2;
    // the bevel lies inside the outline: no margin needed beyond antialiasing; only the area being redrawn, plus
    // what the blur reaches into it from outside
    const m = 2;
    const reach = Math.ceil(blur * 3) + 2;
    const x0 = Math.max(0, Math.floor(b[0]) - m, area[0] - reach);
    const y0 = Math.max(0, Math.floor(b[1]) - m, area[1] - reach);
    const x1 = Math.min(w, Math.ceil(b[2]) + m, area[2] + reach);
    const y1 = Math.min(h, Math.ceil(b[3]) + m, area[3] + reach);
    if (x1 <= x0 || y1 <= y0) return false;
    const rw = x1 - x0;
    const rh = y1 - y0;
    // the layer's coverage (its own opacity and repeats included), without its fade (that comes after the bevel)
    const { x: sctx } = this.scratchOf('shape', rw, rh);
    sctx.translate(-x0, -y0);
    const plain = structuredClone(leaf);
    delete plain.fade;
    this.drawOne(plain, 'color', sctx, w, h, 'grey', k);
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    const cov = sctx.getImageData(0, 0, rw, rh).data;
    // the profile: 0 at the outline rising to 1 within `edge` inside it (never outside): the coverage, capped by
    // 2b - 1 where b is the coverage blurred (0.5 on the outline, ~1 at the edge width in)
    const n = rw * rh;
    const alpha = new Uint8Array(n);
    for (let i = 0; i < n; i++) alpha[i] = cov[i * 4 + 3]!;
    const blurred = blur > 0.05 ? blurAlpha(alpha, rw, rh, blur) : undefined;
    const { c: off, x: octx } = this.scratchOf('off', rw, rh);
    const img = octx.createImageData(rw, rh);
    const d = img.data;
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      const a = alpha[i]!;
      d[o] = d[o + 1] = d[o + 2] = 255;
      d[o + 3] = blurred ? Math.min(a, Math.max(0, 2 * blurred[i]! - 255)) : a;
    }
    octx.putImageData(img, 0, 0);
    octx.translate(-x0, -y0);
    // its height: white, or the tile's brightness
    octx.globalCompositeOperation = 'source-in';
    octx.fillStyle = this.reliefFill(octx, r, leaf.material.pattern, k);
    octx.fillRect(x0, y0, rw, rh);
    // the fades and parts of the layer and its groups, innermost first
    let opacity = 1;
    octx.globalCompositeOperation = 'destination-in';
    for (const l of [leaf, ...[...chain].reverse()]) {
      if (l.fade) {
        const f = l.fade;
        const g = octx.createLinearGradient(f.from[0] * w, f.from[1] * h, f.to[0] * w, f.to[1] * h);
        for (const [at, op] of f.stops) g.addColorStop(Math.min(1, Math.max(0, at)), `rgba(0,0,0,${Math.min(1, Math.max(0, op))})`);
        octx.fillStyle = g;
        octx.fillRect(x0, y0, rw, rh);
      }
      if (l.type !== 'group') continue;
      opacity *= l.opacity;
      // the part masks at the size they are kept at (the working size; the export's while exporting), scaled
      const [mw, mh] = this.clipMaskSize ? (this.clipMaskSize.split('x').map(Number) as [number, number]) : [w, h];
      const mask = this.clipMask(l, mw, mh);
      if (mask) {
        const sx = mw / w;
        const sy = mh / h;
        octx.save();
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.drawImage(this.cpuMask(mask), x0 * sx, y0 * sy, rw * sx, rh * sy, 0, 0, rw, rh);
        octx.restore();
      }
    }
    actx.globalCompositeOperation = 'lighter';
    actx.globalAlpha = Math.min(1, (Math.abs(r.height) * opacity) / RELIEF_MAX);
    actx.drawImage(off, 0, 0, rw, rh, x0, y0, rw, rh);
    actx.globalAlpha = 1;
    actx.globalCompositeOperation = 'source-over';
    return true;
  }

  /** What a relief layer's coverage is filled with: white, or its tile in grey (anchored at the image corner). */
  private reliefFill(ctx: CanvasRenderingContext2D, r: SkinRelief, fillPattern: SkinPattern | undefined, k: number): string | CanvasPattern {
    const p = r.source === 'tile' ? r.tile : r.source === 'pattern' ? fillPattern : undefined;
    const t = p && this.tileOf({ ...p, to: { color: '#ffffff', metallic: 1, roughness: 1 } });
    if (!p || !t) return '#fff';
    const key = `${p.tile}|${p.normalize}|relief`;
    let c = this.tileCanvases.get(key);
    if (!c) {
      c = document.createElement('canvas');
      c.width = t.w;
      c.height = t.h;
      const tc = c.getContext('2d')!;
      const img = tc.createImageData(t.w, t.h);
      for (let i = 0; i < t.v.length; i++) {
        const v = Math.round(Math.min(1, Math.max(0, t.v[i]!)) * 255);
        img.data.set([v, v, v, 255], i * 4);
      }
      tc.putImageData(img, 0, 0);
      this.tileCanvases.set(key, c);
    }
    const pat = ctx.createPattern(c, 'repeat')!;
    const s = (p.size * k) / t.w;
    ctx.imageSmoothingEnabled = s < 1;
    pat.setTransform(new DOMMatrix().rotate((p.rotation * 180) / Math.PI).scale(s, s));
    return pat;
  }

  /** Rasterize the document at its export size and encode each map as PNG (one canvas at a time, to bound memory). */
  async exportPngs(doc: SkinDoc, data: DataMode): Promise<Array<{ map: SkinExportMap; bytes: Uint8Array }>> {
    const c = document.createElement('canvas');
    c.width = doc.width;
    c.height = doc.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error(`no 2D canvas of ${doc.width}×${doc.height} available`);
    const out: Array<{ map: SkinExportMap; bytes: Uint8Array }> = [];
    try {
      for (const map of SKIN_MAPS) {
        ctx.clearRect(0, 0, doc.width, doc.height);
        this.drawMap(doc, map, ctx, doc.width, doc.height, data);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        if (!blob) throw new Error(`could not encode the ${map} map (${doc.width}×${doc.height})`);
        out.push({ map, bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      // the relief as a normal map, at the export size
      if (hasRelief(doc)) {
        const heights = this.heightField(doc, doc.width, doc.height);
        this.releaseScratch();
        const img = ctx.createImageData(doc.width, doc.height);
        normalBytes(heights.up, heights.down, doc.width, doc.height, 1, img.data);
        ctx.globalCompositeOperation = 'copy';
        ctx.putImageData(img, 0, 0);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        if (!blob) throw new Error(`could not encode the normal map (${doc.width}×${doc.height})`);
        out.push({ map: 'normal', bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
    } finally {
      c.width = c.height = 0;
    }
    return out;
  }

  /** RGBA of one pixel per map, the background blended in like the views do (for tests). */
  sample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] } {
    const at = (c: HTMLCanvasElement, bg: number[]) => {
      const p = c.getContext('2d')!.getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data;
      const a = p[3]! / 255;
      return [0, 1, 2].map((i) => Math.round(p[i]! * a + bg[i]! * 255 * (1 - a))).concat(255);
    };
    const { bg, bgMR } = this.textures;
    return {
      color: at(this.color, bg.toArray()),
      metallic: at(this.metallic, [bgMR.x, bgMR.x, bgMR.x]),
      roughness: at(this.roughness, [bgMR.y, bgMR.y, bgMR.y]),
    };
  }
}
