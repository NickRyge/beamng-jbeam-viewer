// Skin editor document + rasterizer (docs/texture-editor-spec.md). The document is plain JSON in UV space;
// the rasterizer draws it into three canvases (colour, metallic, roughness) that the car and the flat view
// use as live textures. Rendering only: saving/exporting goes through the host.
import * as THREE from 'three';
import { SKIN_MAPS, type DataMode, type SkinDoc, type SkinLayer, type SkinMap, type SkinShape } from '../skin/project';

export type { SkinDoc, SkinMaterial } from '../skin/project';
export { blankSkin } from '../skin/project';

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

/** The style a material paints into one map. */
function styleFor(m: { color: string; metallic: number; roughness: number }, map: SkinMap, data: DataMode): string {
  if (map === 'color') return m.color;
  const x = byte(map === 'metallic' ? m.metallic : m.roughness);
  return data === 'red' ? `rgb(${x},0,0)` : `rgb(${x},${x},${x})`;
}

export class SkinRaster {
  readonly color = document.createElement('canvas');
  readonly metallic = document.createElement('canvas');
  readonly roughness = document.createElement('canvas');
  /** Live textures (shared by the car's and the flat view's renderers; each uploads on change). */
  readonly textures: { color: THREE.CanvasTexture; metallic: THREE.CanvasTexture; roughness: THREE.CanvasTexture };

  constructor(private readonly workWidth = 2048) {
    const tex = (c: HTMLCanvasElement, srgb: boolean) => {
      const t = new THREE.CanvasTexture(c);
      t.flipY = false; // canvas row 0 = v 0, like the skin PNGs
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      return t;
    };
    this.textures = { color: tex(this.color, true), metallic: tex(this.metallic, false), roughness: tex(this.roughness, false) };
  }

  /** Redraw the working canvases from the document and flag the textures for upload. */
  render(doc: SkinDoc): void {
    const w = this.workWidth;
    const h = Math.max(1, Math.round((w * doc.height) / doc.width));
    for (const c of [this.color, this.metallic, this.roughness]) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    }
    const ctx = { color: this.color, metallic: this.metallic, roughness: this.roughness };
    for (const map of SKIN_MAPS) this.drawMap(doc, map, ctx[map].getContext('2d')!, w, h, 'grey');
    for (const t of Object.values(this.textures)) t.needsUpdate = true;
  }

  /**
   * Draw one map of a document at any size (the working canvases, or an export). Data maps carry the value
   * in red only, or in R, G and B (`grey`); the shaders read .r either way.
   */
  drawMap(doc: SkinDoc, map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = styleFor(doc.background, map, data);
    ctx.fillRect(0, 0, w, h);
    this.drawLayers(doc.layers, map, ctx, w, h, data);
  }

  /** Layers in order (the last on top). A see-through group is drawn apart and blended once, like an image editor. */
  private drawLayers(layers: SkinLayer[], map: SkinMap, ctx: CanvasRenderingContext2D, w: number, h: number, data: DataMode): void {
    for (const l of layers) {
      if (!l.visible || l.opacity <= 0) continue;
      if (l.type === 'group') {
        if (l.opacity >= 1) {
          this.drawLayers(l.children, map, ctx, w, h, data);
          continue;
        }
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d')!;
        this.drawLayers(l.children, map, octx, w, h, data);
        ctx.globalAlpha = l.opacity;
        ctx.drawImage(off, 0, 0);
        ctx.globalAlpha = 1;
        off.width = off.height = 0;
        continue;
      }
      const path = shapePath(l, w, h);
      const style = styleFor(l.material, map, data);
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

  /** RGBA of one working-canvas pixel per map (for tests). */
  sample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] } {
    const at = (c: HTMLCanvasElement) => Array.from(c.getContext('2d')!.getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data);
    return { color: at(this.color), metallic: at(this.metallic), roughness: at(this.roughness) };
  }
}
