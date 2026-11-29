// Skin editor tools on the flat view (docs/texture-editor-spec.md section 3): select/move, rectangle, ellipse,
// polygon and line; the selection; and the overlay (selection outlines, drawing guides). Edits go through the
// host (main.ts), which keeps the undo history and redraws the skin. Pan/zoom/locate stay in skinView.
import {
  effectiveFlags,
  findLayer,
  idMaker,
  newLayerId,
  walkLayers,
  type SkinDoc,
  type SkinLayer,
  type SkinMaterial,
  type SkinShape,
  type UV,
} from '../skin/project';
import { shapePath } from './skinEdit';
import type { SkinView } from './skinView';

export type SkinTool = 'select' | 'rect' | 'ellipse' | 'polygon' | 'line';
export const TOOL_KEYS: Record<string, SkinTool> = { v: 'select', r: 'rect', e: 'ellipse', p: 'polygon', l: 'line' };

export interface ToolHost {
  doc(): SkinDoc | undefined;
  /** One undoable change: record the state, apply, redraw. */
  edit(fn: (doc: SkinDoc) => void): void;
  /** A change that follows the pointer: the first call records the state, every call redraws. */
  live(fn: (doc: SkinDoc) => void): void;
  /** The pointer change is over (keep it) or cancelled (back to the recorded state, no undo step). */
  endLive(keep: boolean): void;
  /** Material and line width (fraction of the image height) for new shapes. */
  newMaterial(): SkinMaterial;
  lineWidth(): number;
  /** Selection or tool changed (panels, HUD). */
  changed(): void;
}

/** Pixel tolerance for clicks on lines and polygon points (screen pixels). */
const NEAR = 7;
/** A drag shorter than this (screen pixels) is a click. */
const CLICK = 3;

let probe: CanvasRenderingContext2D | undefined;
function probeCtx(): CanvasRenderingContext2D {
  probe ??= document.createElement('canvas').getContext('2d')!;
  return probe;
}

/** Move a layer (shape or group) by (du, dv) in UV. */
export function moveLayer(l: SkinLayer, du: number, dv: number): void {
  if (l.type === 'group') {
    for (const c of l.children) moveLayer(c, du, dv);
    return;
  }
  if (l.box) {
    l.box.x += du;
    l.box.y += dv;
  }
  if (l.points) l.points = l.points.map(([u, v]) => [u + du, v + dv]);
}

export class SkinTools {
  tool: SkinTool = 'select';
  /** selected layer ids (top-level selection; children of a selected group move with it) */
  selection: string[] = [];
  /** polygon being drawn: its points so far */
  private poly: UV[] | undefined;
  /** pointer in UV (for the polygon's rubber band) */
  private hover: UV | undefined;
  private drag:
    | { kind: 'move'; start: UV; orig: Map<string, string>; moved: boolean; x: number; y: number }
    | { kind: 'draw'; start: UV; id?: string; x: number; y: number; shift: boolean }
    | undefined;

  constructor(
    private readonly view: SkinView,
    private readonly canvas: HTMLCanvasElement,
    private readonly overlay: HTMLCanvasElement,
    private readonly host: ToolHost,
  ) {
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('dblclick', (e) => {
      if (this.tool === 'polygon' && this.poly) {
        e.preventDefault();
        this.closePolygon();
      }
    });
  }

  setTool(t: SkinTool): void {
    this.cancelDrawing();
    this.tool = t;
    this.canvas.style.cursor = t === 'select' ? 'default' : 'crosshair';
    this.host.changed();
  }

  /** Drop ids that no longer exist (after undo, delete, open). */
  prune(): void {
    const doc = this.host.doc();
    this.selection = doc ? this.selection.filter((id) => findLayer(doc, id)) : [];
  }

  select(ids: string[]): void {
    this.selection = ids;
    this.host.changed();
  }

  /** Shapes being drawn right now (for the HUD). */
  get drawingPoints(): number {
    return this.poly?.length ?? 0;
  }

  // ------------------------------------------------------------------ pointer

  private uvOf(e: MouseEvent): UV {
    return this.view.toUV(e.clientX, e.clientY);
  }

  /** The topmost visible, unlocked shape under a UV point. */
  pick(uv: UV): SkinShape | undefined {
    const doc = this.host.doc();
    if (!doc) return undefined;
    const W = doc.width;
    const H = doc.height;
    const { k } = this.view.screenMap();
    const tol = (NEAR * H) / k; // screen pixels -> image pixels
    const ctx = probeCtx();
    const shapes = [...walkLayers(doc.layers)].map((w) => w.layer).filter((l): l is SkinShape => l.type === 'shape');
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!;
      const f = effectiveFlags(doc, s.id);
      if (!f.visible || f.locked) continue;
      const path = shapePath(s, W, H);
      const x = uv[0] * W;
      const y = uv[1] * H;
      if (s.kind === 'line') {
        ctx.lineWidth = Math.max((s.width ?? 0.005) * H, tol);
        if (ctx.isPointInStroke(path, x, y)) return s;
      } else if (ctx.isPointInPath(path, x, y)) return s;
    }
    return undefined;
  }

  private down(e: PointerEvent): void {
    // left button only; Ctrl = locate, Alt = pan (skinView)
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const uv = this.uvOf(e);
    const doc = this.host.doc();
    if (!doc) return;
    this.canvas.setPointerCapture(e.pointerId);
    if (this.tool === 'select') {
      const hit = this.pick(uv);
      if (!hit) {
        if (!e.shiftKey) this.select([]);
        return;
      }
      if (e.shiftKey) {
        this.select(this.selection.includes(hit.id) ? this.selection.filter((id) => id !== hit.id) : [...this.selection, hit.id]);
        return;
      }
      if (!this.selection.includes(hit.id)) this.select([hit.id]);
      const orig = new Map<string, string>();
      for (const id of this.selection) {
        const f = findLayer(doc, id);
        if (f && !effectiveFlags(doc, id).locked) orig.set(id, JSON.stringify(f.layer));
      }
      this.drag = { kind: 'move', start: uv, orig, moved: false, x: e.clientX, y: e.clientY };
      return;
    }
    if (this.tool === 'polygon') {
      this.addPolygonPoint(uv, e);
      return;
    }
    this.drag = { kind: 'draw', start: uv, x: e.clientX, y: e.clientY, shift: e.shiftKey };
  }

  private move(e: PointerEvent): void {
    this.hover = this.uvOf(e);
    const d = this.drag;
    if (!d) return;
    const uv = this.hover;
    const far = Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK;
    if (d.kind === 'move') {
      if (!d.moved && !far) return;
      d.moved = true;
      const du = uv[0] - d.start[0];
      const dv = uv[1] - d.start[1];
      this.host.live((doc) => {
        for (const [id, json] of d.orig) {
          const f = findLayer(doc, id);
          if (!f) continue;
          const l = JSON.parse(json) as SkinLayer;
          moveLayer(l, du, dv);
          f.list[f.index] = l;
        }
      });
      return;
    }
    if (!d.id && !far) return;
    d.shift = e.shiftKey;
    this.host.live((doc) => {
      const shape = this.shapeFromDrag(doc, d.start, uv, d.shift, d.id);
      if (!d.id) {
        d.id = shape.id;
        doc.layers.push(shape);
      } else {
        const f = findLayer(doc, d.id);
        if (f) f.list[f.index] = shape;
      }
    });
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    this.drag = undefined;
    if (!d) return;
    if (d.kind === 'move') {
      if (d.moved) this.host.endLive(true);
      return;
    }
    if (!d.id) return; // a click with a drawing tool: nothing drawn
    this.host.endLive(true);
    this.select([d.id]);
    if (!e.shiftKey) this.setTool('select');
  }

  /** Rect/ellipse from corner to corner (Shift: square/circle on the image); line from start to end. */
  private shapeFromDrag(doc: SkinDoc, a: UV, b: UV, shift: boolean, id?: string): SkinShape {
    const base = {
      id: id ?? newLayerId(doc),
      visible: true,
      locked: false,
      opacity: 1,
      type: 'shape' as const,
      rotation: 0,
      material: { ...this.host.newMaterial() },
    };
    if (this.tool === 'line') return { ...base, name: id ? (findLayer(doc, id)?.layer.name ?? 'Line') : `Line ${base.id.slice(1)}`, kind: 'line', points: [a, b], width: this.host.lineWidth() };
    let du = b[0] - a[0];
    let dv = b[1] - a[1];
    if (shift) {
      // equal size in image pixels: u spans aspect times more pixels per unit than v
      const aspect = doc.width / doc.height;
      const s = Math.max(Math.abs(du) * aspect, Math.abs(dv));
      du = (Math.sign(du) || 1) * (s / aspect);
      dv = (Math.sign(dv) || 1) * s;
    }
    const kind = this.tool === 'ellipse' ? 'ellipse' : 'rect';
    const label = kind === 'ellipse' ? 'Ellipse' : 'Rectangle';
    return {
      ...base,
      name: id ? (findLayer(doc, id)?.layer.name ?? label) : `${label} ${base.id.slice(1)}`,
      kind,
      box: { x: a[0] + du / 2, y: a[1] + dv / 2, w: Math.abs(du), h: Math.abs(dv) },
    };
  }

  // ------------------------------------------------------------------ polygon

  private addPolygonPoint(uv: UV, e: MouseEvent): void {
    if (this.poly && this.poly.length >= 3) {
      // a click on the first point closes it
      const { ox, oy, k, aspect } = this.view.screenMap();
      const r = this.canvas.getBoundingClientRect();
      const [u0, v0] = this.poly[0]!;
      if (Math.hypot(ox + u0 * aspect * k + r.left - e.clientX, oy + v0 * k + r.top - e.clientY) <= NEAR) {
        this.closePolygon();
        return;
      }
    }
    this.poly = [...(this.poly ?? []), uv];
    this.host.changed();
  }

  /** Finish the polygon being drawn (needs 3 points). */
  closePolygon(): void {
    const pts = this.poly;
    this.poly = undefined;
    if (!pts || pts.length < 3) {
      this.host.changed();
      return;
    }
    let id = '';
    this.host.edit((doc) => {
      id = newLayerId(doc);
      doc.layers.push({
        id,
        name: `Polygon ${id.slice(1)}`,
        visible: true,
        locked: false,
        opacity: 1,
        type: 'shape',
        kind: 'polygon',
        rotation: 0,
        points: pts,
        material: { ...this.host.newMaterial() },
      });
    });
    this.selection = [id];
    this.setTool('select');
  }

  /** Esc: drop the polygon being drawn. Returns whether there was one. */
  cancelDrawing(): boolean {
    if (this.drag?.kind === 'draw' && this.drag.id) this.host.endLive(false);
    this.drag = undefined;
    if (!this.poly) return false;
    this.poly = undefined;
    this.host.changed();
    return true;
  }

  /** Backspace while drawing a polygon: remove its last point. */
  undoPolygonPoint(): boolean {
    if (!this.poly) return false;
    this.poly = this.poly.slice(0, -1);
    if (!this.poly.length) this.poly = undefined;
    this.host.changed();
    return true;
  }

  // ------------------------------------------------------------------ selection edits

  /** Selected layers that can be changed (not locked). */
  editable(doc: SkinDoc): SkinLayer[] {
    return this.selection.map((id) => findLayer(doc, id)?.layer).filter((l): l is SkinLayer => !!l && !effectiveFlags(doc, l.id).locked);
  }

  nudge(du: number, dv: number): void {
    const doc = this.host.doc();
    if (!doc || !this.editable(doc).length) return;
    this.host.edit((d) => {
      for (const l of this.editable(d)) moveLayer(l, du, dv);
    });
  }

  deleteSelection(): void {
    const doc = this.host.doc();
    if (!doc || !this.editable(doc).length) return;
    this.host.edit((d) => {
      for (const l of this.editable(d)) {
        const f = findLayer(d, l.id);
        if (f) f.list.splice(f.index, 1);
      }
    });
    this.prune();
    this.host.changed();
  }

  /** Copies right above the originals, slightly offset; the copies become the selection. */
  duplicateSelection(): void {
    const doc = this.host.doc();
    if (!doc || !this.selection.length) return;
    const copies: string[] = [];
    this.host.edit((d) => {
      const nextId = idMaker(d);
      for (const id of this.selection) {
        const f = findLayer(d, id);
        if (!f) continue;
        const copy = JSON.parse(JSON.stringify(f.layer)) as SkinLayer;
        const renumber = (l: SkinLayer) => {
          l.id = nextId();
          if (l.type === 'group') for (const c of l.children) renumber(c);
        };
        renumber(copy);
        copy.name = `${f.layer.name} copy`;
        moveLayer(copy, 16 / d.width, 16 / d.height);
        f.list.splice(f.index + 1, 0, copy);
        copies.push(copy.id);
      }
    });
    this.select(copies);
  }

  // ------------------------------------------------------------------ overlay

  /** Selection outlines and drawing guides, over the flat view (CSS pixels). */
  drawOverlay(): void {
    const c = this.overlay;
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const doc = this.host.doc();
    if (!doc) return;
    const { ox, oy, k, aspect } = this.view.screenMap();
    ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
    const W = aspect * k;
    const H = k;
    const outline = (path: Path2D) => {
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.stroke(path);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#3ea6ff';
      ctx.stroke(path);
    };
    for (const id of this.selection) {
      const f = findLayer(doc, id);
      if (!f) continue;
      for (const { layer } of walkLayers([f.layer])) if (layer.type === 'shape') outline(shapePath(layer, W, H));
    }
    if (this.poly) {
      const p = new Path2D();
      this.poly.forEach(([u, v], i) => (i ? p.lineTo(u * W, v * H) : p.moveTo(u * W, v * H)));
      if (this.hover) p.lineTo(this.hover[0] * W, this.hover[1] * H);
      outline(p);
      ctx.fillStyle = '#3ea6ff';
      for (const [u, v] of this.poly) ctx.fillRect(u * W - 3, v * H - 3, 6, 6);
    }
  }
}
