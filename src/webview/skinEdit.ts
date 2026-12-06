// Skin editor document + rasterizer (docs/texture-editor-spec.md). The document is plain JSON in UV space;
// the rasterizer draws it into three canvases (colour, metallic, roughness) that the car and the flat view
// use as live textures. Rendering only: saving/exporting goes through the host.
import * as THREE from 'three';
import { builtinTile, mixBytes, normalizeTile, type Tile } from '../skin/pattern';
import { translateLayer } from '../skin/transform';
import { SKIN_MAPS, type BuiltinTile, type DataMode, type SkinDoc, type SkinImage, type SkinLayer, type SkinMap, type SkinMaterial, type SkinPattern, type SkinShape, type SkinText } from '../skin/project';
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
export function partPath(t: Float32Array, w: number, h: number): Path2D {
  const p = new Path2D();
  for (let i = 0; i + 5 < t.length; i += 6) {
    let ax = t[i]!, ay = t[i + 1]!, bx = t[i + 2]!, by = t[i + 3]!, cx = t[i + 4]!, cy = t[i + 5]!;
    const ox = Math.floor((ax + bx + cx) / 3);
    const oy = Math.floor((ay + by + cy) / 3);
    if ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay) < 0) [bx, by, cx, cy] = [cx, cy, bx, by];
    p.moveTo((ax - ox) * w, (ay - oy) * h);
    p.lineTo((bx - ox) * w, (by - oy) * h);
    p.lineTo((cx - ox) * w, (cy - oy) * h);
    p.closePath();
  }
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
}

export class SkinRaster {
  readonly color = document.createElement('canvas');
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
    };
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
    for (const k of [...this.masks.keys()]) if (k.startsWith(`${file}|`)) this.masks.delete(k);
    for (const m of [this.tiles, this.tileCanvases]) for (const k of [...m.keys()]) if (k.startsWith(`${file}|`)) m.delete(k);
    this.shown = undefined;
  }

  /** Drop every picture (a new or opened project). */
  clearPictures(): void {
    this.pictures.clear();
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
    // one mask per set of parts (the same set in another group shares it)
    const key = g.clip.parts.join('|');
    let m = this.clipMasks.get(key);
    if (m === undefined) {
      const tris = g.clip.parts.map((part) => this.clipSource(part)).filter((t): t is Float32Array => !!t && t.length >= 6);
      m = null;
      if (tris.length) {
        m = document.createElement('canvas');
        m.width = w;
        m.height = h;
        const c = m.getContext('2d')!;
        // filled, plus a thin edge so the seams between triangles and pieces don't show the background
        c.fillStyle = '#000';
        c.strokeStyle = '#000';
        c.lineWidth = 1.5;
        c.lineJoin = 'round';
        for (const t of tris) {
          const p = partPath(t, w, h);
          c.fill(p);
          c.stroke(p);
        }
        this.masksMade++;
      }
      this.clipMasks.set(key, m);
    }
    return m ?? undefined;
  }

  /** Rasterize the document at its export size and encode each map as PNG (one canvas at a time, to bound memory). */
  async exportPngs(doc: SkinDoc, data: DataMode): Promise<Array<{ map: SkinMap; bytes: Uint8Array }>> {
    const c = document.createElement('canvas');
    c.width = doc.width;
    c.height = doc.height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error(`no 2D canvas of ${doc.width}×${doc.height} available`);
    const out: Array<{ map: SkinMap; bytes: Uint8Array }> = [];
    try {
      for (const map of SKIN_MAPS) {
        ctx.clearRect(0, 0, doc.width, doc.height);
        this.drawMap(doc, map, ctx, doc.width, doc.height, data);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        if (!blob) throw new Error(`could not encode the ${map} map (${doc.width}×${doc.height})`);
        out.push({ map, bytes: new Uint8Array(await blob.arrayBuffer()) });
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
