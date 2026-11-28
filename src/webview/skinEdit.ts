// Skin editor document + rasterizer (docs/texture-editor-spec.md). The document is plain JSON in UV space;
// the rasterizer draws it into three canvases (colour, metallic, roughness) that the car and the flat view
// use as live textures. Rendering only: saving/exporting goes through the host.
import * as THREE from 'three';

/** What every element paints: colour plus the two data maps (0..1). */
export interface SkinMaterial {
  /** #rrggbb */
  color: string;
  metallic: number;
  roughness: number;
}

export interface SkinDoc {
  version: 1;
  name: string;
  vehicle: string;
  /** Export size (the canvas aspect follows it). */
  width: number;
  height: number;
  background: SkinMaterial;
}

export function blankSkin(vehicle: string, aspect = 2): SkinDoc {
  return {
    version: 1,
    name: 'new_skin',
    vehicle,
    width: 4096,
    height: Math.round(4096 / aspect),
    background: { color: '#ffffff', metallic: 0, roughness: 0.5 },
  };
}

/** 0..1 -> 0..255 */
const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);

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
    this.draw(doc, this.color.getContext('2d')!, this.metallic.getContext('2d')!, this.roughness.getContext('2d')!, w, h);
    for (const t of Object.values(this.textures)) t.needsUpdate = true;
  }

  /** Draw a document into three contexts of any size (the working canvases, or export canvases). */
  draw(doc: SkinDoc, color: CanvasRenderingContext2D, metallic: CanvasRenderingContext2D, roughness: CanvasRenderingContext2D, w: number, h: number): void {
    const b = doc.background;
    color.fillStyle = b.color;
    color.fillRect(0, 0, w, h);
    // data maps: the value in every channel (the shaders read .r; export decides red-only or grey)
    const grey = (v: number) => `rgb(${byte(v)},${byte(v)},${byte(v)})`;
    metallic.fillStyle = grey(b.metallic);
    metallic.fillRect(0, 0, w, h);
    roughness.fillStyle = grey(b.roughness);
    roughness.fillRect(0, 0, w, h);
  }

  /** RGBA of one working-canvas pixel per map (for tests). */
  sample(u: number, v: number): { color: number[]; metallic: number[]; roughness: number[] } {
    const at = (c: HTMLCanvasElement) => Array.from(c.getContext('2d')!.getImageData(Math.floor(u * (c.width - 1)), Math.floor(v * (c.height - 1)), 1, 1).data);
    return { color: at(this.color), metallic: at(this.metallic), roughness: at(this.roughness) };
  }
}
