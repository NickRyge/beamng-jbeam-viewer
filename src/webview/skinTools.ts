// Skin editor tools on the flat view (docs/texture-editor-spec.md section 3): select/move with resize, rotate,
// scale and point handles; rectangle, ellipse, polygon and line; the selection; and the overlay (selection
// outlines, handles, drawing guides). Edits go through the host (main.ts), which keeps the undo history and
// redraws the skin. Pan/zoom/locate stay in skinView. Geometry lives in ../skin/transform.
import {
  ancestors,
  clipGroupOf,
  cloneLayer,
  effectiveFlags,
  findLayer,
  groupLayers,
  idMaker,
  linkedMirror,
  newLayerId,
  isBoxed,
  outermost,
  ungroupLayers,
  walkLayers,
  type SkinDoc,
  type SkinGroup,
  type SkinImage,
  type SkinLayer,
  type SkinLeaf,
  type SkinMaterial,
  type SkinShape,
  type SkinText,
  type UV,
  TEXT_DEFAULTS,
  textName,
} from '../skin/project';
import { clearStyle, copyStyle, pasteStyle, type LayerStyle } from '../skin/style';
import {
  drawnBox,
  flipLayers,
  insertPoint,
  layerBox,
  layersBox,
  pointNear,
  removePoint,
  resizeBox,
  rotateLayer,
  rotatePx,
  scaleLayer,
  segmentNear,
  setPoint,
  type BoxLayer,
  type Px,
  type PxBox,
} from '../skin/transform';
import { guideAt, newGuideId, normAngle, rulerStep, snapDelta, snapTurn, type SkinGuide } from '../skin/guides';
import { boxPath, shapePath } from './skinEdit';
import { setTextFont, type SkinFonts } from './skinText';
import type { SkinView } from './skinView';

export type SkinTool = 'select' | 'rect' | 'ellipse' | 'polygon' | 'line' | 'text';
export const TOOL_KEYS: Record<string, SkinTool> = { v: 'select', r: 'rect', e: 'ellipse', p: 'polygon', l: 'line', t: 'text' };

/** The type settings a new text starts with: the last text typed or styled (see SkinTools.textStyle). */
export type TextStyle = Pick<SkinText, 'font' | 'size' | 'tracking' | 'leading' | 'scaleX' | 'align' | 'outline'>;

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
  /** A short message on the status line (what an action did, or why it did nothing). */
  note(text: string): void;
  /** The computer's fonts (text layers; the text box being typed in uses the same face). */
  fonts(): SkinFonts | undefined;
}

/** Pixel tolerance for clicks on lines and polygon points (screen pixels). */
const NEAR = 7;
/** A drag shorter than this (screen pixels) is a click. */
const CLICK = 3;
/** Rotate handle: screen pixels above the top edge. */
const ROT_GAP = 26;
/** Shift while rotating snaps to this step. */
const ROT_SNAP = Math.PI / 12;
/** The rulers along the flat view's top and left edges (screen pixels); a drag out of one makes a guide. */
export const RULER = 18;
/** Snapping reaches this far (screen pixels). */
const SNAP = 8;
/** A press this near a guide (screen pixels) grabs it. */
const GUIDE_NEAR = 5;
/** The rotate knob of the selected guide: screen pixels from its pivot along the line. */
const GUIDE_KNOB = 60;
/** Stored settings: guides and rulers shown, snapping on. */
const GUIDES_KEY = 'beamngViewer.guides';
const SNAP_KEY = 'beamngViewer.snap';

function stored(key: string, dflt: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? dflt : v === '1';
  } catch {
    return dflt;
  }
}
function store(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // no storage: just for now
  }
}

/**
 * A handle on the selection, in canvas pixels (CSS) of the flat view. One box shape: 8 resize handles in its
 * own frame (hx, hy = -1/0/1). One polygon/line: a handle per point. Anything else (several layers, a group):
 * 4 corner handles that scale the bounds uniformly. Always a rotate handle above the top edge.
 */
export type Handle =
  | { kind: 'resize'; hx: number; hy: number; at: Px; dir: Px }
  | { kind: 'point'; index: number; at: Px; on?: boolean }
  /** pts: the handles box around the selected points of a polygon/line (Q3), not the layers */
  | { kind: 'scale'; corner: number; at: Px; dir: Px; pts?: boolean }
  | { kind: 'rotate'; at: Px; from: Px; pts?: boolean }
  | { kind: 'fade'; end: 0 | 1; at: Px }
  | { kind: 'repeat'; at: Px; from: Px };

/** Blender-style move / scale / rotate of the selected points (Q3): G, S, R. */
export type PointMode = 'grab' | 'scale' | 'rotate';

/** The stored setting: a box with scale/rotate handles around the selected points. */
const POINT_BOX_KEY = 'beamngViewer.pointBox';

/** Pixel bounds of some points. */
function pointsBox(pts: Px[]): PxBox {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Move some points of a shape through `f` (pixels). */
function mapPoints(l: SkinShape, idx: number[], f: (p: Px) => Px, W: number, H: number): void {
  const pts = [...(l.points ?? [])];
  for (const i of idx) {
    const q = pts[i];
    if (!q) continue;
    const [x, y] = f([q[0] * W, q[1] * H]);
    pts[i] = [x / W, y / H];
  }
  l.points = pts;
}

/** The layers drawn (a group's leaves). */
function leavesOf(ls: SkinLayer[]): SkinLeaf[] {
  return ls.flatMap((l) => (l.type === 'group' ? leavesOf(l.children) : [l]));
}

/**
 * What snaps to guides when layers move (image pixels): a polygon's or line's own corners; a box layer's corners,
 * edge middles and centre, turned with it (so a turned rectangle snaps by its real corners).
 */
function snapPointsOfLayers(ls: SkinLayer[], W: number, H: number): Px[] {
  const out: Px[] = [];
  for (const l of leavesOf(ls)) {
    if (l.type === 'shape' && l.points) {
      for (const [u, v] of l.points) out.push([u * W, v * H]);
      continue;
    }
    if (!l.box) continue;
    const c: Px = [l.box.x * W, l.box.y * H];
    const hw = (l.box.w * W) / 2;
    const hh = (l.box.h * H) / 2;
    for (const hx of [-1, 0, 1]) for (const hy of [-1, 0, 1]) out.push(rotatePx([c[0] + hx * hw, c[1] + hy * hh], l.rotation, c));
  }
  return out;
}

/**
 * The directions of layers' edges (radians, image pixels), for lining them up with guides when turning: a box
 * layer's two sides; a polygon's or line's segments (`only`: just the segments between these points, the ones a
 * turn of selected points keeps straight).
 */
function edgeDirs(ls: SkinLayer[], W: number, H: number, only?: number[]): number[] {
  const out: number[] = [];
  for (const l of leavesOf(ls)) {
    if (l.type === 'shape' && l.points) {
      const p = l.points;
      const n = l.kind === 'polygon' ? p.length : p.length - 1;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % p.length;
        if (only && !(only.includes(i) && only.includes(j))) continue;
        const dx = (p[j]![0] - p[i]![0]) * W;
        const dy = (p[j]![1] - p[i]![1]) * H;
        if (Math.hypot(dx, dy) > 1e-6) out.push(Math.atan2(dy, dx));
      }
    } else if (l.box) out.push(l.rotation, l.rotation + Math.PI / 2);
  }
  return out;
}

/** Turning snaps an edge to a guide's direction within this angle. */
const TURN_SNAP = (3 * Math.PI) / 180;

/** What the handles act on. */
type Target = { kind: 'box'; shape: BoxLayer } | { kind: 'points'; shape: SkinShape } | { kind: 'bounds'; layers: SkinLayer[]; box: PxBox };

/** Resize cursor for a handle direction on screen. */
function resizeCursor([dx, dy]: Px): string {
  const a = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180;
  if (a < 22.5 || a >= 157.5) return 'ew-resize';
  if (a < 67.5) return 'nwse-resize';
  if (a < 112.5) return 'ns-resize';
  return 'nesw-resize';
}

let probe: CanvasRenderingContext2D | undefined;
function probeCtx(): CanvasRenderingContext2D {
  probe ??= document.createElement('canvas').getContext('2d')!;
  return probe;
}

/** Move a layer (shape or group) by (du, dv) in UV. */
export function moveLayer(l: SkinLayer, du: number, dv: number): void {
  if (l.fade) {
    l.fade.from = [l.fade.from[0] + du, l.fade.from[1] + dv];
    l.fade.to = [l.fade.to[0] + du, l.fade.to[1] + dv];
  }
  if (l.type === 'group') {
    for (const c of l.children) moveLayer(c, du, dv);
    return;
  }
  if (l.box) {
    l.box.x += du;
    l.box.y += dv;
  }
  if (l.type === 'shape' && l.points) l.points = l.points.map(([u, v]) => [u + du, v + dv]);
}

/**
 * Where the copies of a layer are, in pixels of a W×H image: the offsets its own repeat and every repeated group
 * above it add up to (the original first).
 */
export function repeatOffsets(chain: SkinLayer[], W: number, H: number): Px[] {
  let out: Px[] = [[0, 0]];
  for (const l of chain) {
    const r = l.repeat;
    if (!r || r.count < 2) continue;
    const next: Px[] = [];
    for (const o of out) for (let i = 0; i < r.count; i++) next.push([o[0] + i * r.step[0] * W, o[1] + i * r.step[1] * H]);
    out = next;
  }
  return out;
}

/** A layer's outline in pixels of a w×h image: the shape, or an image's box. */
export function leafPath(l: SkinLeaf, w: number, h: number): Path2D {
  return l.type === 'shape' ? shapePath(l, w, h) : boxPath(l, w, h);
}

export class SkinTools {
  tool: SkinTool = 'select';
  /** selected layer ids (top-level selection; children of a selected group move with it) */
  selection: string[] = [];
  /** polygon being drawn: its points so far */
  private poly: UV[] | undefined;
  /** pointer in UV (for the polygon's rubber band) */
  private hover: UV | undefined;
  /**
   * Selected points (Q3) of the one polygon/line selected (`pointsOf`), by index: dragged together, moved / scaled
   * / rotated with G / S / R or the handles box, deleted with Delete. Cleared when the selection changes.
   */
  points: number[] = [];
  private pointsOf: string | undefined;
  /** the handles box around selected points (a toggle on the tool rail, remembered) */
  private boxOn = (() => {
    try {
      return localStorage.getItem(POINT_BOX_KEY) === '1';
    } catch {
      return false;
    }
  })();
  /** G / S / R in progress: the shape as it was, the points, the pivot and where the pointer started (pixels) */
  private modal: { mode: PointMode; id: string; json: string; idx: number[]; pivot: Px; start: Px; cur: Px; axis?: 'x' | 'y'; typed: string } | undefined;
  /** the guide selected (a click on it): Delete removes it, arrows nudge it, its knob turns it */
  guideSel: string | undefined;
  /** the guides the current drag snapped to (drawn brighter) */
  snapHit: string[] = [];
  private showGuides = stored(GUIDES_KEY, true);
  private snapping = stored(SNAP_KEY, true);
  /** the pointer on screen (client pixels; the rulers mark it) */
  private hoverClient: Px | undefined;
  private drag:
    | { kind: 'move'; start: UV; orig: Map<string, string>; moved: boolean; x: number; y: number; snapPts: Px[] }
    | { kind: 'guide'; id: string; isNew: boolean; grab: UV; moved: boolean; x: number; y: number }
    | { kind: 'guideTurn'; id: string; pivot: Px; moved: boolean; x: number; y: number }
    | { kind: 'box'; start: UV; at: UV; x: number; y: number; shift: boolean; base: string[]; basePts: number[]; ptsOf?: string; moved: boolean }
    | { kind: 'draw'; start: UV; id?: string; x: number; y: number; shift: boolean; into?: string }
    | { kind: 'handle'; handle: Handle; orig: Map<string, string>; pivot: Px; a0: number; base: number; c0: Px; moved: boolean; x: number; y: number; idx?: number[]; dirs?: number[] }
    | undefined;

  constructor(
    private readonly view: SkinView,
    private readonly canvas: HTMLCanvasElement,
    private readonly overlay: HTMLCanvasElement,
    private readonly host: ToolHost,
  ) {
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    // the text tool's press must not take the focus from the text box it opens (the mousedown after the
    // pointerdown would blur it, finishing the text at once)
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0 && (this.tool === 'text' || this.typing)) e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('dblclick', (e) => {
      if (this.tool === 'polygon' && this.poly) {
        e.preventDefault();
        this.closePolygon();
      } else if (this.tool === 'select') {
        const leaf = this.pick(this.uvOf(e));
        const doc = this.host.doc();
        // double-click on a selected text (or a text inside the selected group): type in it
        if (doc && leaf?.type === 'text' && (this.selection.includes(leaf.id) || ancestors(doc, leaf.id)?.some((g) => this.selection.includes(g.id)))) this.editText(leaf.id);
        else if (!this.editPointAt(e)) this.enterGroupAt(e);
      }
    });
  }

  setTool(t: SkinTool): void {
    this.cancelDrawing();
    this.tool = t;
    this.canvas.style.cursor = t === 'select' ? 'default' : t === 'text' ? 'text' : 'crosshair';
    this.host.changed();
  }

  /** Drop ids that no longer exist (after undo, delete, open), and selected points the shape no longer has. */
  prune(): void {
    const doc = this.host.doc();
    this.selection = doc ? this.selection.filter((id) => findLayer(doc, id)) : [];
    const n = this.pointShape(doc)?.points?.length ?? 0;
    this.points = this.points.filter((i) => i < n);
    if (doc && !this.guideOf(doc, this.guideSel)) this.guideSel = undefined;
  }

  select(ids: string[]): void {
    this.selection = ids;
    this.guideSel = undefined;
    // the selected points belong to the one shape selected; anything else drops them
    if (!(ids.length === 1 && ids[0] === this.pointsOf)) this.points = [];
    this.host.changed();
  }

  /** The polygon/line whose points can be selected now: the one shape selected (and editable), if it has points. */
  private pointShape(doc: SkinDoc | undefined): SkinShape | undefined {
    const t = doc && this.target(doc);
    return t?.kind === 'points' ? t.shape : undefined;
  }

  /** The selected points of the selected polygon/line (indices). */
  private selectedPoints(doc: SkinDoc | undefined): number[] {
    const s = this.pointShape(doc);
    return s && s.id === this.pointsOf ? this.points.filter((i) => i < (s.points?.length ?? 0)) : [];
  }

  private setPoints(id: string | undefined, idx: number[]): void {
    this.pointsOf = id;
    this.points = [...new Set(idx)].sort((a, b) => a - b);
    this.host.changed();
  }

  /** The handles box around selected points: their bounds with a margin, so its handles never sit on a point. */
  private pointsBoxOf(shape: SkinShape, idx: number[], W: number, H: number): PxBox {
    const b = pointsBox(idx.map((i) => shape.points![i]!).map(([u, v]) => [u * W, v * H] as Px));
    const m = (10 * H) / this.view.screenMap().k; // 10 screen pixels
    return [b[0] - m, b[1] - m, b[2] + m, b[3] + m];
  }

  /** Esc with points selected: unselect them (the shape stays selected). */
  clearPoints(): boolean {
    if (!this.selectedPoints(this.host.doc()).length) return false;
    this.setPoints(this.pointsOf, []);
    return true;
  }

  /** The handles box around selected points (two or more): shown or not (remembered). */
  get pointBox(): boolean {
    return this.boxOn;
  }
  set pointBox(on: boolean) {
    this.boxOn = on;
    try {
      localStorage.setItem(POINT_BOX_KEY, on ? '1' : '0');
    } catch {
      // no storage: just for now
    }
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

  /** The topmost visible, unlocked shape or image (by its box) under a UV point. */
  pick(uv: UV): SkinLeaf | undefined {
    const doc = this.host.doc();
    if (!doc) return undefined;
    const W = doc.width;
    const H = doc.height;
    const { k } = this.view.screenMap();
    const tol = (NEAR * H) / k; // screen pixels -> image pixels
    const ctx = probeCtx();
    const shapes = [...walkLayers(doc.layers)].map((w) => w.layer).filter((l): l is SkinLeaf => l.type !== 'group');
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]!;
      const f = effectiveFlags(doc, s.id);
      if (!f.visible || f.locked) continue;
      const path = leafPath(s, W, H);
      // the original or any repeated copy (of the layer or of a group above it)
      for (const [ox, oy] of repeatOffsets([...(ancestors(doc, s.id) ?? []), s], W, H)) {
        const x = uv[0] * W - ox;
        const y = uv[1] * H - oy;
        if (s.type === 'shape' && s.kind === 'line') {
          ctx.lineWidth = Math.max((s.width ?? 0.005) * H, tol);
          if (ctx.isPointInStroke(path, x, y)) return s;
        } else if (ctx.isPointInPath(path, x, y)) return s;
      }
    }
    return undefined;
  }

  /**
   * The layer a click selects: the shape's outermost group, unless the selection is already inside that group
   * (then the layer at that level), like Figma. Double-click goes one level deeper (enterGroupAt).
   */
  pickLayer(uv: UV): SkinLayer | undefined {
    const doc = this.host.doc();
    const s = this.pick(uv);
    if (!doc || !s) return undefined;
    const path: SkinLayer[] = [...(ancestors(doc, s.id) ?? []), s];
    const entered = new Set(this.selection.flatMap((id) => (ancestors(doc, id) ?? []).map((g) => g.id)));
    let depth = 0;
    while (depth < path.length - 1 && entered.has(path[depth]!.id)) depth++;
    return path[depth];
  }

  /** Double-click: select the layer one level deeper than the selection under the pointer (into a group). */
  private enterGroupAt(e: MouseEvent): void {
    const doc = this.host.doc();
    const s = doc && this.pick(this.uvOf(e));
    if (!doc || !s) return;
    const path: SkinLayer[] = [...(ancestors(doc, s.id) ?? []), s];
    let j = -1;
    path.forEach((l, i) => this.selection.includes(l.id) && (j = i));
    const next = path[Math.min(j + 1, path.length - 1)]!;
    if (this.selection.length !== 1 || this.selection[0] !== next.id) this.select([next.id]);
  }

  // ------------------------------------------------------------------ on the car (S5)

  /** A move started on the car: the selection as it was, and the skin UV pressed. */
  private carDrag: { start: UV; orig: Map<string, string>; moved: boolean } | undefined;

  /**
   * A press on the car at a skin UV (Select tool only). On a layer: selects it like a click on the flat skin
   * (Shift adds / removes, no drag) and, without Shift, starts moving the selection. Returns whether the press
   * was taken (the caller then holds the camera still).
   */
  carDown(uv: UV, shift: boolean): boolean {
    const doc = this.host.doc();
    if (!doc || this.tool !== 'select') return false;
    const hit = this.pickLayer(uv);
    if (!hit) return false;
    if (shift) {
      this.select(this.selection.includes(hit.id) ? this.selection.filter((id) => id !== hit.id) : [...this.selection, hit.id]);
      return true;
    }
    if (!this.selection.includes(hit.id)) this.select([hit.id]);
    this.carDrag = { start: uv, orig: this.snapshotSelection(doc), moved: false };
    return true;
  }

  /** The pointer is over this skin UV on the car now: the selection (or the handle being dragged) follows. */
  carMove(uv: UV, shift = false): void {
    const h = this.drag;
    if (h?.kind === 'handle') {
      h.moved = true;
      this.dragHandle(h, uv, shift);
      return;
    }
    const d = this.carDrag;
    if (!d) return;
    d.moved = true;
    this.applyMove(d.orig, uv[0] - d.start[0], uv[1] - d.start[1]);
  }

  /** The press on the car is over: one undo step if anything moved. */
  carUp(): void {
    const h = this.drag;
    if (h?.kind === 'handle') {
      this.drag = undefined;
      if (h.moved) this.host.endLive(true);
      return;
    }
    const d = this.carDrag;
    this.carDrag = undefined;
    if (d?.moved) this.host.endLive(true);
  }

  get carDragging(): boolean {
    return !!this.carDrag || this.drag?.kind === 'handle';
  }

  /** The selected, unlocked layers as JSON (where a move starts from). */
  private snapshotSelection(doc: SkinDoc): Map<string, string> {
    const orig = new Map<string, string>();
    for (const id of this.selection) {
      const f = findLayer(doc, id);
      if (f && !effectiveFlags(doc, id).locked && !linkedMirror(doc, id)) orig.set(id, JSON.stringify(f.layer));
    }
    return orig;
  }

  /** Put the layers back where a move started, moved by (du, dv) in UV (live: one undo step when it ends). */
  private applyMove(orig: Map<string, string>, du: number, dv: number): void {
    this.host.live((doc) => {
      for (const [id, json] of orig) {
        const f = findLayer(doc, id);
        if (!f) continue;
        const l = JSON.parse(json) as SkinLayer;
        moveLayer(l, du, dv);
        f.list[f.index] = l;
      }
    });
  }

  private down(e: PointerEvent): void {
    // G / S / R in progress: left click keeps it, right click goes back
    if (this.modal) {
      if (e.button === 0) this.endTransform(true);
      else if (e.button === 2) this.endTransform(false);
      e.preventDefault();
      return;
    }
    // left button only; Ctrl = locate, Alt = pan (skinView)
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const uv = this.uvOf(e);
    const doc = this.host.doc();
    if (!doc) return;
    // a click while typing finishes the text (and does nothing else, like an image editor)
    if (this.typing) {
      e.preventDefault();
      this.finishText();
      return;
    }
    // a press on a ruler (any tool): drag out a new guide (top ruler: horizontal, left ruler: vertical)
    const ruler = this.rulerAt(e);
    if (ruler) {
      if (ruler !== 'corner') this.startNewGuide(doc, uv, ruler === 'top' ? 0 : Math.PI / 2, e);
      return;
    }
    if (this.tool === 'text') {
      e.preventDefault();
      const leaf = this.pick(uv);
      if (leaf?.type === 'text' && !effectiveFlags(doc, leaf.id).locked && !linkedMirror(doc, leaf.id)) this.editText(leaf.id);
      else this.newText(this.snapUv(uv, e));
      return;
    }
    this.canvas.setPointerCapture(e.pointerId);
    if (this.tool === 'select') {
      const handle = this.handleAt(e); // Shift on a handle: keep proportions / snap, not add to the selection
      if (handle?.kind === 'point') {
        // points (Q3): Shift+click adds / takes off; a click selects it (unless it is selected) and drags them all
        const id = this.pointShape(doc)!.id;
        const sel = this.selectedPoints(doc);
        if (e.shiftKey) {
          this.setPoints(id, sel.includes(handle.index) ? sel.filter((i) => i !== handle.index) : [...sel, handle.index]);
          return;
        }
        if (!sel.includes(handle.index)) this.setPoints(id, [handle.index]);
      }
      if (handle) {
        this.startHandle(doc, handle, uv, e);
        return;
      }
      // guides (the selected one's rotate knob first) before the layers under them
      const knobOf = this.guideKnobAt(doc, e);
      if (knobOf) {
        this.drag = { kind: 'guideTurn', id: knobOf.id, pivot: [knobOf.at[0] * doc.width, knobOf.at[1] * doc.height], moved: false, x: e.clientX, y: e.clientY };
        return;
      }
      const guide = this.guideNear(doc, uv);
      if (guide) {
        this.selectGuide(guide.id);
        this.drag = { kind: 'guide', id: guide.id, isNew: false, grab: [uv[0] - guide.at[0], uv[1] - guide.at[1]], moved: false, x: e.clientX, y: e.clientY };
        return;
      }
      const hit = this.pickLayer(uv);
      if (!hit) {
        // empty spot: a drag selects with a box (Q2; a polygon/line's points when one is selected), a click unselects
        const ptsOf = this.pointShape(doc)?.id;
        this.drag = { kind: 'box', start: uv, at: uv, x: e.clientX, y: e.clientY, shift: e.shiftKey, base: [...this.selection], basePts: this.selectedPoints(doc), ptsOf, moved: false };
        return;
      }
      if (e.shiftKey) {
        this.select(this.selection.includes(hit.id) ? this.selection.filter((id) => id !== hit.id) : [...this.selection, hit.id]);
        return;
      }
      if (!this.selection.includes(hit.id)) this.select([hit.id]);
      const orig = this.snapshotSelection(doc);
      // what snaps when the selection moves: polygon/line corners, box layers' corners, edges and centre
      const snapPts = snapPointsOfLayers([...orig.values()].map((j) => JSON.parse(j) as SkinLayer), doc.width, doc.height);
      this.drag = { kind: 'move', start: uv, orig, moved: false, x: e.clientX, y: e.clientY, snapPts };
      return;
    }
    if (this.tool === 'polygon') {
      this.addPolygonPoint(this.snapUv(uv, e), e);
      return;
    }
    this.drag = { kind: 'draw', start: this.snapUv(uv, e), x: e.clientX, y: e.clientY, shift: e.shiftKey, into: this.drawGroup(this.host.doc()!)?.id };
  }

  /**
   * Draw on one part (usability item 5): the clipped group new shapes go into: the one the selection is in (or
   * is), when it isn't locked. Undefined: new shapes go on top as before.
   */
  drawGroup(doc: SkinDoc): SkinGroup | undefined {
    const id = this.selection[this.selection.length - 1];
    const g = id ? clipGroupOf(doc, id) : undefined;
    return g && !effectiveFlags(doc, g.id).locked ? g : undefined;
  }

  /** The list a new layer goes into: the clipped group's children, else the top of the document. */
  private drawList(doc: SkinDoc, into: string | undefined): SkinLayer[] {
    const g = into ? findLayer(doc, into)?.layer : undefined;
    return g?.type === 'group' ? g.children : doc.layers;
  }
  /** The clipped group a polygon being drawn goes into (taken at its first point). */
  private polyInto: string | undefined;

  private move(e: PointerEvent): void {
    this.hover = this.uvOf(e);
    this.hoverClient = [e.clientX, e.clientY];
    if (this.modal) {
      this.moveTransform(this.hover);
      return;
    }
    const d = this.drag;
    if (!d) {
      this.canvas.style.cursor = this.hoverCursor(e);
      // the polygon's rubber band ends where the next click lands
      if (this.tool === 'polygon' && this.poly) this.hover = this.snapUv(this.hover, e);
      return;
    }
    const uv = this.hover;
    const far = Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK;
    if (d.kind === 'guide' || d.kind === 'guideTurn') {
      if (!d.moved && !far && !(d.kind === 'guide' && d.isNew)) return;
      d.moved = true;
      this.dragGuide(d, uv, e.shiftKey);
      return;
    }
    if (d.kind === 'handle') {
      if (!d.moved && !far) return;
      d.moved = true;
      // a dragged point, box corner or edge, or fade end lands on a guide
      const h = d.handle.kind;
      this.dragHandle(d, h === 'point' || h === 'resize' || h === 'fade' ? this.snapUv(uv, e) : uv, e.shiftKey, this.snapsNow(e));
      return;
    }
    if (d.kind === 'box') {
      if (!d.moved && !far) return;
      d.moved = true;
      d.at = uv;
      this.boxSelect(d);
      return;
    }
    if (d.kind === 'move') {
      if (!d.moved && !far) return;
      // a drag of linked mirrors only: they follow their originals
      if (!d.moved && !d.orig.size) this.followsNote(this.host.doc()!);
      d.moved = true;
      let du = uv[0] - d.start[0];
      let dv = uv[1] - d.start[1];
      // the moved corners (and a box layer's edges and centre) land on guides
      const doc = this.host.doc();
      if (doc && d.snapPts.length && this.snapsNow(e)) {
        const W = doc.width;
        const H = doc.height;
        const pts = d.snapPts.map(([x, y]) => [x + du * W, y + dv * H] as Px);
        const s = snapDelta(pts, doc.guides ?? [], this.snapTol(doc), W, H);
        this.snapHit = s.hit;
        du += s.d[0] / W;
        dv += s.d[1] / H;
      }
      this.applyMove(d.orig, du, dv);
      return;
    }
    if (!d.id && !far) return;
    d.shift = e.shiftKey;
    const end = this.snapUv(uv, e);
    this.host.live((doc) => {
      const shape = this.shapeFromDrag(doc, d.start, end, d.shift, d.id);
      if (!d.id) {
        d.id = shape.id;
        this.drawList(doc, d.into).push(shape);
      } else {
        const f = findLayer(doc, d.id);
        if (f) f.list[f.index] = shape;
      }
    });
  }

  private up(e: PointerEvent): void {
    // the browser can merge the last moves of a quick drag into the release: where it was let go counts
    if (this.drag && !this.modal) this.move(e);
    const d = this.drag;
    this.drag = undefined;
    this.snapHit = [];
    if (!d) return;
    if (d.kind === 'guide' || d.kind === 'guideTurn') {
      this.endGuideDrag(d, e);
      return;
    }
    if (d.kind === 'move' || d.kind === 'handle') {
      if (d.moved) this.host.endLive(true);
      return;
    }
    if (d.kind === 'box') {
      // a click on an empty spot: nothing selected (Shift: as it was)
      if (!d.moved && !d.shift) this.select([]);
      else this.host.changed();
      return;
    }
    if (!d.id) return; // a click with a drawing tool: nothing drawn
    this.host.endLive(true);
    this.select([d.id]);
    if (!e.shiftKey) this.setTool('select');
  }

  /**
   * The selection box (Q2), live while it is dragged: the layers wholly inside it (what they draw, repeats
   * included; visible and unlocked; at the top level), Shift adds them to what was selected. With a polygon/line
   * selected, its points inside the box instead (Q3), when there are any.
   */
  private boxSelect(d: Extract<NonNullable<SkinTools['drag']>, { kind: 'box' }>): void {
    const doc = this.host.doc();
    if (!doc) return;
    const W = doc.width;
    const H = doc.height;
    const r: PxBox = [Math.min(d.start[0], d.at[0]) * W, Math.min(d.start[1], d.at[1]) * H, Math.max(d.start[0], d.at[0]) * W, Math.max(d.start[1], d.at[1]) * H];
    const inside = (b: PxBox | undefined) => !!b && b[0] >= r[0] && b[1] >= r[1] && b[2] <= r[2] && b[3] <= r[3];
    const shape = d.ptsOf ? findLayer(doc, d.ptsOf)?.layer : undefined;
    if (shape?.type === 'shape' && shape.points) {
      const hit = shape.points.flatMap(([u, v], i) => (inside([u * W, v * H, u * W, v * H]) ? [i] : []));
      if (hit.length) {
        this.selection = [shape.id];
        this.setPoints(shape.id, d.shift ? [...d.basePts, ...hit] : hit);
        return;
      }
    }
    const inBox = doc.layers.filter((l) => {
      const f = effectiveFlags(doc, l.id);
      return f.visible && !f.locked && inside(drawnBox(l, W, H));
    });
    const ids = d.shift ? [...new Set([...d.base, ...inBox.map((l) => l.id)])] : inBox.map((l) => l.id);
    if (ids.length !== this.selection.length || ids.some((id, i) => id !== this.selection[i]) || this.points.length) this.select(ids);
  }

  /** The selection box being dragged, in UV (for the overlay). */
  get selectionBox(): [UV, UV] | undefined {
    const d = this.drag;
    return d?.kind === 'box' && d.moved ? [d.start, d.at] : undefined;
  }

  // ------------------------------------------------------------------ guides and snapping

  /** Guides and rulers shown (off: hidden, and nothing snaps to them). Remembered. */
  get guidesShown(): boolean {
    return this.showGuides;
  }
  set guidesShown(on: boolean) {
    this.showGuides = on;
    store(GUIDES_KEY, on);
    if (!on) this.guideSel = undefined;
    this.host.changed();
  }

  /** Snapping to guides on (Alt while dragging turns it off for that move). Remembered. */
  get snapOn(): boolean {
    return this.snapping;
  }
  set snapOn(on: boolean) {
    this.snapping = on;
    store(SNAP_KEY, on);
    this.host.changed();
  }

  /** Whether a move now snaps: snapping on, guides shown and there, Alt not held. */
  private snapsNow(e: { altKey: boolean }): boolean {
    return this.snapping && this.showGuides && !e.altKey && !!this.host.doc()?.guides?.length;
  }

  /** How far snapping reaches, in image pixels. */
  private snapTol(doc: SkinDoc): number {
    return (SNAP * doc.height) / this.view.screenMap().k;
  }

  /** A pointer spot pulled onto the guides near it (onto their crossing when two are near), when snapping. */
  private snapUv(uv: UV, e: { altKey: boolean }): UV {
    const doc = this.host.doc();
    if (!doc || !this.snapsNow(e)) {
      this.snapHit = [];
      return uv;
    }
    const W = doc.width;
    const H = doc.height;
    const s = snapDelta([[uv[0] * W, uv[1] * H]], doc.guides ?? [], this.snapTol(doc), W, H);
    this.snapHit = s.hit;
    return [uv[0] + s.d[0] / W, uv[1] + s.d[1] / H];
  }

  /** Which ruler the pointer is on (screen strip along the top and left edges of the flat view), if shown. */
  private rulerAt(e: { clientX: number; clientY: number }): 'top' | 'left' | 'corner' | undefined {
    if (!this.showGuides) return undefined;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const top = y < RULER;
    const left = x < RULER;
    return top && left ? 'corner' : top ? 'top' : left ? 'left' : undefined;
  }

  private guideOf(doc: SkinDoc, id: string | undefined): SkinGuide | undefined {
    return id ? doc.guides?.find((g) => g.id === id) : undefined;
  }

  /** The guide a press at this UV grabs, if any is near enough (guides shown). */
  private guideNear(doc: SkinDoc, uv: UV): SkinGuide | undefined {
    if (!this.showGuides || !doc.guides?.length) return undefined;
    const tol = (GUIDE_NEAR * doc.height) / this.view.screenMap().k;
    return guideAt(doc.guides, [uv[0] * doc.width, uv[1] * doc.height], tol, doc.width, doc.height);
  }

  /** The selected guide's pivot and rotate knob, in canvas pixels. */
  private guideKnob(doc: SkinDoc): { g: SkinGuide; pivot: Px; knob: Px } | undefined {
    const g = this.showGuides ? this.guideOf(doc, this.guideSel) : undefined;
    if (!g) return undefined;
    const pivot = this.screenOf(doc)([g.at[0] * doc.width, g.at[1] * doc.height]);
    return { g, pivot, knob: [pivot[0] + Math.cos(g.angle) * GUIDE_KNOB, pivot[1] + Math.sin(g.angle) * GUIDE_KNOB] };
  }

  /** The guide whose rotate knob is under the pointer. */
  private guideKnobAt(doc: SkinDoc, e: MouseEvent): SkinGuide | undefined {
    const k = this.guideKnob(doc);
    if (!k) return undefined;
    const r = this.canvas.getBoundingClientRect();
    return Math.hypot(k.knob[0] - (e.clientX - r.left), k.knob[1] - (e.clientY - r.top)) <= NEAR ? k.g : undefined;
  }

  /** Where a guide is, for the status line: "y = 512 px", "x = 1024 px", or a point and its angle. */
  guideText(g: SkinGuide): string {
    const doc = this.host.doc();
    const W = doc?.width ?? 1;
    const H = doc?.height ?? 1;
    const x = Math.round(g.at[0] * W);
    const y = Math.round(g.at[1] * H);
    if (g.angle === 0) return `horizontal, y = ${y} px`;
    if (Math.abs(g.angle - Math.PI / 2) < 1e-9) return `vertical, x = ${x} px`;
    // on screen, counter-clockwise from horizontal
    const deg = Math.round((normAngle(-g.angle) * 1800) / Math.PI) / 10;
    return `through ${x}, ${y} px at ${deg}°`;
  }

  private guideNote(g: SkinGuide | undefined): void {
    if (g) this.host.note(`Guide ${this.guideText(g)}: drag to move, drag the knob to turn (Shift: 15° steps), arrows nudge, Delete or drag onto a ruler removes`);
  }

  /** Select a guide (the layer selection is dropped, so Delete and the arrows act on the guide). */
  selectGuide(id: string | undefined): void {
    this.selection = [];
    this.points = [];
    this.guideSel = id;
    const doc = this.host.doc();
    this.guideNote(doc && this.guideOf(doc, id));
    this.host.changed();
  }

  /** Esc with a guide selected: unselect it. */
  clearGuide(): boolean {
    if (!this.guideSel) return false;
    this.guideSel = undefined;
    this.host.changed();
    return true;
  }

  /** Delete with a guide selected: remove it (one undo step). */
  deleteGuide(): boolean {
    const id = this.guideSel;
    if (!id) return false;
    this.host.edit((d) => {
      d.guides = (d.guides ?? []).filter((g) => g.id !== id);
    });
    this.guideSel = undefined;
    this.host.note('Guide removed');
    this.host.changed();
    return true;
  }

  /** Remove every guide (one undo step). */
  clearGuides(): void {
    const n = this.host.doc()?.guides?.length ?? 0;
    if (!n) return this.host.note('No guides to clear: drag one out of the rulers along the top and left edges');
    this.host.edit((d) => {
      d.guides = [];
    });
    this.guideSel = undefined;
    this.host.note(`Removed ${n} guide(s); Ctrl+Z brings them back`);
    this.host.changed();
  }

  private startNewGuide(doc: SkinDoc, uv: UV, angle: number, e: PointerEvent): void {
    this.canvas.setPointerCapture(e.pointerId);
    const id = newGuideId(doc.guides ?? []);
    this.host.live((d) => (d.guides ??= []).push({ id, at: [uv[0], uv[1]], angle }));
    this.selectGuide(id);
    this.drag = { kind: 'guide', id, isNew: true, grab: [0, 0], moved: false, x: e.clientX, y: e.clientY };
  }

  private dragGuide(d: Extract<NonNullable<SkinTools['drag']>, { kind: 'guide' | 'guideTurn' }>, uv: UV, shift: boolean): void {
    this.host.live((doc) => {
      const g = this.guideOf(doc, d.id);
      if (!g) return;
      if (d.kind === 'guide') g.at = [uv[0] - d.grab[0], uv[1] - d.grab[1]];
      else {
        let a = Math.atan2(uv[1] * doc.height - d.pivot[1], uv[0] * doc.width - d.pivot[0]);
        if (shift) a = Math.round(a / ROT_SNAP) * ROT_SNAP;
        g.angle = normAngle(a);
      }
    });
    const doc = this.host.doc();
    this.guideNote(doc && this.guideOf(doc, d.id));
  }

  /** A guide drag is over: dropped on a ruler or outside the view removes it; else one undo step if it changed. */
  private endGuideDrag(d: Extract<NonNullable<SkinTools['drag']>, { kind: 'guide' | 'guideTurn' }>, e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom;
    if (d.kind === 'guide' && (this.rulerAt(e) || outside)) {
      if (d.isNew) this.host.endLive(false);
      else {
        this.host.live((doc) => {
          doc.guides = (doc.guides ?? []).filter((g) => g.id !== d.id);
        });
        this.host.endLive(true);
      }
      this.guideSel = undefined;
      this.host.note(d.isNew ? '' : 'Guide removed');
      this.host.changed();
      return;
    }
    this.host.endLive((d.kind === 'guide' && d.isNew) || d.moved);
    this.host.changed();
  }

  /** The cursor over the flat view when nothing is dragged. */
  private hoverCursor(e: MouseEvent): string {
    const ruler = this.rulerAt(e);
    if (ruler) return ruler === 'top' ? 'row-resize' : ruler === 'left' ? 'col-resize' : 'default';
    if (this.tool !== 'select') return this.tool === 'text' ? 'text' : 'crosshair';
    const h = this.handleAt(e);
    if (h) return this.cursorFor(h);
    const doc = this.host.doc();
    if (doc && this.guideKnobAt(doc, e)) return 'grab';
    if (doc && this.guideNear(doc, this.uvOf(e))) return 'move';
    return 'default';
  }

  // ------------------------------------------------------------------ G / S / R on points (Q3)

  /** What the status line says during G / S / R. */
  get transformText(): string | undefined {
    const m = this.modal;
    if (!m) return undefined;
    const v = this.transformValue(m);
    const what =
      m.mode === 'grab'
        ? `Move ${Math.round(v.d[0])}, ${Math.round(v.d[1])} px`
        : m.mode === 'scale'
          ? `Scale ${v.s.toFixed(3)}`
          : `Rotate ${((v.a * 180) / Math.PI).toFixed(1)}°`;
    const axis = m.axis ? ` along ${m.axis.toUpperCase()}` : '';
    const typed = m.typed ? ` [${m.typed}]` : '';
    return `${what}${axis}${typed} · ${this.points.length} point(s): move the mouse${m.mode === 'rotate' ? '' : ', X / Y for an axis'}, or type a number; click or Enter keeps, Esc or right-click goes back`;
  }

  /** Start moving (G), scaling (S) or rotating (R) the selected points about their centre. False: no points selected. */
  startTransform(mode: PointMode): boolean {
    const doc = this.host.doc();
    const shape = this.pointShape(doc);
    const idx = this.selectedPoints(doc);
    if (!doc || !shape || !idx.length || this.drag || this.typing) return false;
    if (this.modal) {
      // another key during one: switch to it, from the same start
      this.modal.mode = mode;
      this.modal.axis = undefined;
      this.modal.typed = '';
      this.applyTransform();
      return true;
    }
    const W = doc.width;
    const H = doc.height;
    const b = pointsBox(idx.map((i) => shape.points![i]!).map(([u, v]) => [u * W, v * H] as Px));
    const pivot: Px = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    const at: Px = this.hover ? [this.hover[0] * W, this.hover[1] * H] : [pivot[0] + 1, pivot[1]];
    // a pointer right on the centre gives no direction to scale or turn from
    const start: Px = Math.hypot(at[0] - pivot[0], at[1] - pivot[1]) < 1e-6 ? [pivot[0] + 1, pivot[1]] : at;
    this.modal = { mode, id: shape.id, json: JSON.stringify(shape), idx, pivot, start, cur: start, typed: '' };
    this.applyTransform();
    return true;
  }

  /** A key during G / S / R (all keys go here while it runs). */
  transformKey(e: KeyboardEvent): boolean {
    const m = this.modal;
    if (!m) return false;
    const k = e.key;
    if (k === 'Escape') this.endTransform(false);
    else if (k === 'Enter') this.endTransform(true);
    else if (!e.ctrlKey && !e.metaKey && !e.altKey && (k === 'g' || k === 's' || k === 'r')) this.startTransform(k === 'g' ? 'grab' : k === 's' ? 'scale' : 'rotate');
    else if ((k === 'x' || k === 'y') && m.mode !== 'rotate') {
      m.axis = m.axis === k ? undefined : k;
      this.applyTransform();
    } else if (/^[0-9.]$/.test(k) || (k === '-' && !m.typed)) {
      m.typed += k;
      this.applyTransform();
    } else if (k === 'Backspace') {
      m.typed = m.typed.slice(0, -1);
      this.applyTransform();
    }
    e.preventDefault();
    return true;
  }

  private moveTransform(uv: UV): void {
    const m = this.modal;
    const doc = this.host.doc();
    if (!m || !doc) return;
    m.cur = [uv[0] * doc.width, uv[1] * doc.height];
    if (!m.typed) this.applyTransform();
  }

  /** The move (pixels), scale and angle the pointer or the typed number give now. */
  private transformValue(m: NonNullable<SkinTools['modal']>): { d: Px; s: number; a: number } {
    const n = Number(m.typed);
    const typed = m.typed !== '' && m.typed !== '-' && Number.isFinite(n) ? n : undefined;
    const rel = (p: Px): Px => [p[0] - m.pivot[0], p[1] - m.pivot[1]];
    const [sx, sy] = rel(m.start);
    const [cx, cy] = rel(m.cur);
    let d: Px = typed !== undefined ? (m.axis === 'y' ? [0, typed] : [typed, 0]) : [m.cur[0] - m.start[0], m.cur[1] - m.start[1]];
    if (m.axis === 'x') d = [d[0], 0];
    if (m.axis === 'y') d = [0, d[1]];
    const s = typed ?? Math.hypot(cx, cy) / Math.max(1e-6, Math.hypot(sx, sy));
    const a = typed !== undefined ? (typed * Math.PI) / 180 : Math.atan2(cy, cx) - Math.atan2(sy, sx);
    return { d, s, a };
  }

  private applyTransform(): void {
    const m = this.modal;
    if (!m) return;
    const v = this.transformValue(m);
    // R by the mouse (not a typed angle): an edge between the turned points lines up with a guide when near
    const doc = this.host.doc();
    if (m.mode === 'rotate' && !m.typed && doc && this.snapsNow({ altKey: false })) {
      const s = snapTurn(v.a, edgeDirs([JSON.parse(m.json) as SkinShape], doc.width, doc.height, m.idx), doc.guides ?? [], TURN_SNAP);
      v.a = s.a;
      this.snapHit = s.hit;
    }
    const f = (p: Px): Px => {
      if (m.mode === 'grab') return [p[0] + v.d[0], p[1] + v.d[1]];
      if (m.mode === 'rotate') return rotatePx(p, v.a, m.pivot);
      const kx = m.axis === 'y' ? 1 : v.s;
      const ky = m.axis === 'x' ? 1 : v.s;
      return [m.pivot[0] + (p[0] - m.pivot[0]) * kx, m.pivot[1] + (p[1] - m.pivot[1]) * ky];
    };
    this.host.live((doc) => {
      const at = findLayer(doc, m.id);
      if (!at) return;
      const l = JSON.parse(m.json) as SkinShape;
      mapPoints(l, m.idx, f, doc.width, doc.height);
      at.list[at.index] = l;
    });
  }

  /** G / S / R done: keep it (one undo step) or put the points back. */
  endTransform(keep: boolean): void {
    if (!this.modal) return;
    this.modal = undefined;
    this.snapHit = [];
    this.host.endLive(keep);
    this.host.changed();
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

  // ------------------------------------------------------------------ handles

  /** What the handles act on: one box shape, one polygon/line, or the bounds of the rest. */
  private target(doc: SkinDoc): Target | undefined {
    const ls = this.editable(doc);
    const one = ls.length === 1 ? ls[0] : undefined;
    if (one && isBoxed(one)) return { kind: 'box', shape: one };
    if (one?.type === 'shape') return one.box ? { kind: 'box', shape: one } : { kind: 'points', shape: one };
    const box = layersBox(ls, doc.width, doc.height);
    return box ? { kind: 'bounds', layers: ls, box } : undefined;
  }

  /** Document pixels -> flat-view canvas pixels. */
  private screenOf(doc: SkinDoc): (p: Px) => Px {
    const { ox, oy, k, aspect } = this.view.screenMap();
    return (p) => [ox + (p[0] / doc.width) * aspect * k, oy + (p[1] / doc.height) * k];
  }

  /** The selection's handles (canvas pixels), or none (other tools, while drawing a polygon). */
  handles(): Handle[] {
    const doc = this.host.doc();
    if (!doc || this.tool !== 'select' || this.poly) return [];
    const t = this.target(doc);
    if (!t) return [];
    const W = doc.width;
    const H = doc.height;
    const scr = this.screenOf(doc);
    const out: Handle[] = [];
    let top: Px;
    let up: Px;
    if (t.kind === 'box') {
      const s = t.shape;
      const b = s.box!;
      const c: Px = [b.x * W, b.y * H];
      const hw = (b.w * W) / 2;
      const hh = (b.h * H) / 2;
      for (const hy of [-1, 0, 1]) {
        for (const hx of [-1, 0, 1]) {
          if (!hx && !hy) continue;
          out.push({ kind: 'resize', hx, hy, at: scr(rotatePx([c[0] + hx * hw, c[1] + hy * hh], s.rotation, c)), dir: rotatePx([hx, hy], s.rotation, [0, 0]) });
        }
      }
      top = scr(rotatePx([c[0], c[1] - hh], s.rotation, c));
      up = [Math.sin(s.rotation), -Math.cos(s.rotation)];
    } else {
      let box = t.kind === 'points' ? layerBox(t.shape, W, H)! : t.box;
      const sel = t.kind === 'points' ? this.selectedPoints(doc) : [];
      // the handles box (Q3, a toggle): scale and rotate the selected points, not the shape
      const ptsBox = sel.length >= 2 && this.boxOn && t.kind === 'points';
      if (t.kind === 'points') (t.shape.points ?? []).forEach(([u, v], index) => out.push({ kind: 'point', index, at: scr([u * W, v * H]), on: sel.includes(index) }));
      if (ptsBox) box = this.pointsBoxOf(t.shape, sel, W, H);
      if (t.kind !== 'points' || ptsBox) {
        const corners: Px[] = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
        const dirs: Px[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        corners.forEach((p, corner) => out.push({ kind: 'scale', corner, at: scr(p), dir: dirs[corner]!, ...(ptsBox ? { pts: true } : {}) }));
      }
      top = scr([(box[0] + box[2]) / 2, box[1]]);
      up = [0, -1];
      if (ptsBox) {
        out.push({ kind: 'rotate', from: top, at: [top[0], top[1] - ROT_GAP], pts: true });
        return out;
      }
    }
    out.push({ kind: 'rotate', from: top, at: [top[0] + up[0] * ROT_GAP, top[1] + up[1] * ROT_GAP] });
    // one faded layer: where its fade starts and ends (after the others, so a tie goes to resizing)
    const ls = this.editable(doc);
    const f = ls.length === 1 ? ls[0]!.fade : undefined;
    if (f) {
      out.push({ kind: 'fade', end: 0, at: scr([f.from[0] * W, f.from[1] * H]) });
      out.push({ kind: 'fade', end: 1, at: scr([f.to[0] * W, f.to[1] * H]) });
    }
    // one repeated layer: a handle on the second copy's centre sets the step
    const rep = ls.length === 1 ? ls[0]!.repeat : undefined;
    const rb = rep && rep.count > 1 ? layerBox(ls[0]!, W, H) : undefined;
    if (rep && rb) {
      const c: Px = [(rb[0] + rb[2]) / 2, (rb[1] + rb[3]) / 2];
      out.push({ kind: 'repeat', from: scr(c), at: scr([c[0] + rep.step[0] * W, c[1] + rep.step[1] * H]) });
    }
    return out;
  }

  /** The selection's handles with the skin UV each sits on (for showing and dragging them on the car). */
  handlesUv(): Array<{ handle: Handle; uv: UV }> {
    const { ox, oy, k, aspect } = this.view.screenMap();
    return this.handles().map((handle) => ({ handle, uv: [(handle.at[0] - ox) / (aspect * k), (handle.at[1] - oy) / k] as UV }));
  }

  /** A press on one of the handles shown on the car, at this skin UV: drag it like on the flat skin. */
  carHandleDown(handle: Handle, uv: UV): boolean {
    const doc = this.host.doc();
    if (!doc || this.tool !== 'select' || !this.target(doc)) return false;
    this.startHandle(doc, handle, uv, { clientX: 0, clientY: 0 } as PointerEvent);
    if (this.drag?.kind === 'handle') this.drag.moved = false;
    return true;
  }

  /** The handle under the pointer (points and resize first, then rotate). */
  private handleAt(e: MouseEvent): Handle | undefined {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: Handle | undefined;
    let bd = NEAR;
    for (const h of this.handles()) {
      const d = Math.hypot(h.at[0] - x, h.at[1] - y);
      if (d < bd || (d === bd && !best)) {
        bd = d;
        best = h;
      }
    }
    return best;
  }

  private cursorFor(h: Handle | undefined): string {
    if (!h) return 'default';
    if (h.kind === 'rotate') return 'grab';
    if (h.kind === 'point' || h.kind === 'fade' || h.kind === 'repeat') return 'move';
    return resizeCursor(h.dir);
  }

  private startHandle(doc: SkinDoc, handle: Handle, uv: UV, e: PointerEvent): void {
    const t = this.target(doc)!;
    const W = doc.width;
    const H = doc.height;
    const orig = new Map<string, string>();
    for (const l of t.kind === 'bounds' ? t.layers : [t.shape]) orig.set(l.id, JSON.stringify(l));
    // selected points (Q3): a point handle drags them all; the handles box scales / turns them about their bounds
    const sel = this.selectedPoints(doc);
    const idx = handle.kind === 'point' ? (sel.includes(handle.index) ? sel : [handle.index]) : (handle.kind === 'scale' || handle.kind === 'rotate') && handle.pts ? sel : undefined;
    const ptsBox = (handle.kind === 'scale' || handle.kind === 'rotate') && handle.pts && t.kind === 'points';
    const box = ptsBox ? this.pointsBoxOf(t.shape, sel, W, H) : t.kind === 'bounds' ? t.box : layerBox(t.shape, W, H)!;
    // rotate about the shape's centre (a box) or the bounds' centre; scale about the opposite corner
    let pivot: Px = t.kind === 'box' ? [t.shape.box!.x * W, t.shape.box!.y * H] : [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    let c0: Px = pivot;
    if (handle.kind === 'scale') {
      const corners: Px[] = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
      c0 = corners[handle.corner]!;
      pivot = corners[(handle.corner + 2) % 4]!;
    }
    const p: Px = [uv[0] * W, uv[1] * H];
    // turning: the edges that can line up with a guide (of the selected points only, when they are what turns)
    const dirs = handle.kind === 'rotate' ? edgeDirs(t.kind === 'bounds' ? t.layers : [t.shape], W, H, handle.pts ? sel : undefined) : undefined;
    this.drag = {
      kind: 'handle',
      ...(dirs ? { dirs } : {}),
      handle,
      orig,
      pivot,
      a0: Math.atan2(p[1] - pivot[1], p[0] - pivot[0]),
      base: t.kind === 'box' ? t.shape.rotation : 0,
      c0,
      moved: false,
      x: e.clientX,
      y: e.clientY,
      ...(idx ? { idx } : {}),
    };
  }

  private dragHandle(d: Extract<NonNullable<SkinTools['drag']>, { kind: 'handle' }>, uv: UV, shift: boolean, snap = false): void {
    // a turn lines an edge up with a guide when it comes near its direction (not with Shift: 15° steps)
    const turn = (a: number, doc: SkinDoc): number => {
      if (!snap || shift || !d.dirs?.length) return a;
      const s = snapTurn(a, d.dirs, doc.guides ?? [], TURN_SNAP);
      this.snapHit = s.hit;
      return s.a;
    };
    this.host.live((doc) => {
      const W = doc.width;
      const H = doc.height;
      const p: Px = [uv[0] * W, uv[1] * H];
      const h = d.handle;
      for (const [id, json] of d.orig) {
        const f = findLayer(doc, id);
        if (!f) continue;
        const l = JSON.parse(json) as SkinLayer;
        // images keep their proportions on a corner unless Shift; shapes the other way round
        if (h.kind === 'resize' && l.type !== 'group') resizeBox(l, h.hx, h.hy, p, isBoxed(l) ? !shift : shift, W, H);
        else if (h.kind === 'point' && l.type === 'shape') {
          // the selected points move with the one dragged (it follows the pointer)
          const o = l.points?.[h.index];
          if (o && d.idx && d.idx.length > 1) mapPoints(l, d.idx, (q) => [q[0] + p[0] - o[0] * W, q[1] + p[1] - o[1] * H], W, H);
          else setPoint(l, h.index, p, W, H);
        } else if ((h.kind === 'rotate' || h.kind === 'scale') && h.pts && l.type === 'shape' && d.idx) {
          if (h.kind === 'rotate') {
            let a = Math.atan2(p[1] - d.pivot[1], p[0] - d.pivot[0]) - d.a0;
            if (shift) a = Math.round(a / ROT_SNAP) * ROT_SNAP;
            a = turn(a, doc);
            mapPoints(l, d.idx, (q) => rotatePx(q, a, d.pivot), W, H);
          } else {
            const v: Px = [d.c0[0] - d.pivot[0], d.c0[1] - d.pivot[1]];
            const len2 = v[0] * v[0] + v[1] * v[1];
            const k = len2 > 0 ? Math.max(0.01, ((p[0] - d.pivot[0]) * v[0] + (p[1] - d.pivot[1]) * v[1]) / len2) : 1;
            mapPoints(l, d.idx, (q) => [d.pivot[0] + (q[0] - d.pivot[0]) * k, d.pivot[1] + (q[1] - d.pivot[1]) * k], W, H);
          }
        }
        else if (h.kind === 'fade' && l.fade) l.fade[h.end ? 'to' : 'from'] = [uv[0], uv[1]];
        else if (h.kind === 'repeat' && l.repeat) {
          // the second copy's centre follows the pointer
          const b = layerBox(l, W, H);
          if (b) l.repeat.step = [(p[0] - (b[0] + b[2]) / 2) / W, (p[1] - (b[1] + b[3]) / 2) / H];
        }
        else if (h.kind === 'rotate') {
          let a = Math.atan2(p[1] - d.pivot[1], p[0] - d.pivot[0]) - d.a0;
          // Shift: the resulting angle in 15° steps
          if (shift) a = Math.round((d.base + a) / ROT_SNAP) * ROT_SNAP - d.base;
          a = turn(a, doc);
          rotateLayer(l, a, d.pivot, W, H);
        } else if (h.kind === 'scale') {
          const v: Px = [d.c0[0] - d.pivot[0], d.c0[1] - d.pivot[1]];
          const len2 = v[0] * v[0] + v[1] * v[1];
          const s = len2 > 0 ? Math.max(0.01, ((p[0] - d.pivot[0]) * v[0] + (p[1] - d.pivot[1]) * v[1]) / len2) : 1;
          scaleLayer(l, s, s, d.pivot, W, H);
        }
        f.list[f.index] = l;
      }
    });
  }

  /** Double-click with one polygon/line selected: on a point removes it, on an edge adds one there. Returns whether it did. */
  private editPointAt(e: MouseEvent): boolean {
    const doc = this.host.doc();
    const t = doc && this.target(doc);
    if (!doc || t?.kind !== 'points') return false;
    const W = doc.width;
    const H = doc.height;
    const uv = this.uvOf(e);
    const p: Px = [uv[0] * W, uv[1] * H];
    const tol = (NEAR * H) / this.view.screenMap().k;
    const id = t.shape.id;
    const at = pointNear(t.shape, p, tol, W, H);
    const seg = at === undefined ? segmentNear(t.shape, p, tol, W, H) : undefined;
    if (at === undefined && !seg) return false;
    e.preventDefault();
    this.host.edit((d) => {
      const f = findLayer(d, id);
      if (f?.layer.type !== 'shape') return;
      if (at !== undefined) removePoint(f.layer, at);
      else insertPoint(f.layer, seg!.index, seg!.at, W, H);
    });
    return true;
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
    if (!this.poly) this.polyInto = this.drawGroup(this.host.doc()!)?.id;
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
      this.drawList(doc, this.polyInto).push({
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

  /**
   * Add an image layer (its picture already loaded) in the middle of what the flat view shows: a fifth of the
   * image height tall, in its own proportions, on top (inside the selected group if the selection is one group).
   * It becomes the selection. Metallic/roughness (and the tint colour) come from the fill for new shapes.
   */
  placeImage(file: string, size: [number, number], name: string): void {
    const doc = this.host.doc();
    if (!doc) return;
    const r = this.canvas.getBoundingClientRect();
    const [cu, cv] = r.width > 0 ? this.view.toUV(r.left + r.width / 2, r.top + r.height / 2) : [0.5, 0.5];
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    let hPx = doc.height / 5;
    let wPx = (hPx * size[0]) / size[1];
    if (wPx > doc.width / 2) {
      hPx *= doc.width / 2 / wPx;
      wPx = doc.width / 2;
    }
    let id = '';
    this.host.edit((d) => {
      id = newLayerId(d);
      const layer: SkinImage = {
        id,
        name,
        visible: true,
        locked: false,
        opacity: 1,
        type: 'image',
        file,
        size,
        box: { x: clamp(cu), y: clamp(cv), w: wPx / d.width, h: hPx / d.height },
        rotation: 0,
        tint: false,
        material: { ...this.host.newMaterial() },
      };
      const only = this.selection.length === 1 ? findLayer(d, this.selection[0]!) : undefined;
      if (only?.layer.type === 'group' && !effectiveFlags(d, only.layer.id).locked) only.layer.children.push(layer);
      else this.drawList(d, this.drawGroup(d)?.id).push(layer);
    });
    this.select([id]);
    this.setTool('select');
  }

  // ------------------------------------------------------------------ text

  /** The type settings new texts start with: the last text typed in or styled (main.ts updates it from the style pane). */
  textStyle: TextStyle = { ...structuredClone(TEXT_DEFAULTS) };
  /** The text being typed in: its layer, whether it is new (dropped if left empty), and the box typed into. */
  private typing: { id: string; isNew: boolean; el: HTMLTextAreaElement; done: boolean; was: string } | undefined;

  get typingText(): string | undefined {
    return this.typing?.id;
  }

  /** A new text at a skin spot (Text tool click): empty, in the last type settings, then typing starts. */
  newText(uv: UV): void {
    const doc = this.host.doc();
    if (!doc) return;
    const id = newLayerId(doc);
    const into = this.drawGroup(doc)?.id;
    const t = this.textStyle;
    this.host.live((d) => {
      const layer: SkinText = {
        id,
        name: 'Text',
        visible: true,
        locked: false,
        opacity: 1,
        type: 'text',
        text: '',
        font: { ...t.font },
        size: t.size,
        tracking: t.tracking,
        leading: t.leading,
        scaleX: t.scaleX,
        align: t.align,
        ...(t.outline ? { outline: { ...t.outline } } : {}),
        box: { x: uv[0], y: uv[1], w: 0, h: 0 },
        rotation: 0,
        material: { ...this.host.newMaterial() },
      };
      this.drawList(d, into).push(layer);
    });
    this.selection = [id];
    this.openTextBox(id, true);
  }

  /** Type in a text that is there (double-click, or a Text tool click on it). */
  editText(id: string): void {
    const doc = this.host.doc();
    const f = doc && findLayer(doc, id);
    if (!doc || f?.layer.type !== 'text') return;
    if (effectiveFlags(doc, id).locked || linkedMirror(doc, id)) return this.host.note(`${f.layer.name} is locked or a linked mirror: it can't be typed in`);
    this.selection = [id];
    // the state before typing: one undo step when it ends
    this.host.live(() => {});
    this.openTextBox(id, false);
  }

  private openTextBox(id: string, isNew: boolean): void {
    const el = document.createElement('textarea');
    el.className = 'skinTextBox';
    el.spellcheck = false;
    el.setAttribute('aria-label', 'Text');
    const doc = this.host.doc()!;
    const l = findLayer(doc, id)!.layer as SkinText;
    el.value = l.text;
    this.typing = { id, isNew, el, done: false, was: l.text };
    el.addEventListener('input', () => {
      const value = el.value;
      this.host.live((d) => {
        const t = findLayer(d, id)?.layer;
        if (t?.type !== 'text') return;
        // the layer's name follows its text until it is renamed
        if (t.name === 'Text' || t.name === textName(t.text)) t.name = textName(value);
        t.text = value;
      });
      this.placeTextBox();
    });
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        this.finishText();
      }
    });
    el.addEventListener('blur', () => setTimeout(() => this.typing?.el === el && this.finishText(), 0));
    document.body.appendChild(el);
    this.placeTextBox();
    this.host.changed();
    // focused at once, so no key typed right after the click is lost (the click's mousedown can't take it: see the
    // constructor)
    el.focus();
    el.select();
  }

  /**
   * Lay the text box over the text on the flat skin, in the same face, size, spacing and turn: its own letters are
   * invisible (the skin shows the real ones as they are typed), only the caret and the selection show.
   */
  placeTextBox(): void {
    const t = this.typing;
    const doc = this.host.doc();
    const l = t && doc && findLayer(doc, t.id)?.layer;
    if (!t || l?.type !== 'text') return;
    const { k } = this.view.screenMap();
    const px = Math.max(1, l.size * k);
    const use = this.host.fonts()?.use(l.font, px) ?? { css: `${px}px Arial, sans-serif`, stretch: 'normal' as CanvasFontStretch };
    const [cx, cy] = this.view.toClient(l.box.x, l.box.y);
    const st = t.el.style;
    st.font = use.css;
    st.fontStretch = { 'ultra-condensed': '50%', 'extra-condensed': '62.5%', condensed: '75%', 'semi-condensed': '87.5%', normal: '100%', 'semi-expanded': '112.5%', expanded: '125%', 'extra-expanded': '150%', 'ultra-expanded': '200%' }[use.stretch];
    st.letterSpacing = `${(l.tracking / 1000) * px}px`;
    st.lineHeight = String(l.leading);
    st.textAlign = l.align;
    st.left = `${cx}px`;
    st.top = `${cy}px`;
    st.transform = `translate(-50%, -50%) rotate(${l.rotation}rad) scale(${l.scaleX * (l.flip ? -1 : 1)}, 1)`;
    const lines = t.el.value.split('\n');
    t.el.rows = lines.length;
    // wide enough for the longest line (field-sizing grows it exactly where supported)
    const m = document.createElement('canvas').getContext('2d')!;
    setTextFont(m, use, l, px);
    st.width = `${Math.ceil(Math.max(px * 0.5, ...lines.map((x) => m.measureText(x).width)) + px * 0.2)}px`;
  }

  /** Stop typing: an empty new text is dropped (no undo step), an emptied one is deleted; else one undo step. */
  finishText(): void {
    const t = this.typing;
    if (!t || t.done) return;
    t.done = true;
    this.typing = undefined;
    t.el.remove();
    const doc = this.host.doc();
    const l = doc && findLayer(doc, t.id)?.layer;
    if (l?.type !== 'text' || !l.text.trim()) {
      if (t.isNew) this.host.endLive(false);
      else {
        this.host.live((d) => {
          const f = findLayer(d, t.id);
          if (f) f.list.splice(f.index, 1);
        });
        this.host.endLive(true);
        this.host.note('The text was emptied: removed');
      }
      this.selection = this.selection.filter((id) => id !== t.id);
      this.host.changed();
      return;
    }
    this.textStyle = { font: { ...l.font }, size: l.size, tracking: l.tracking, leading: l.leading, scaleX: l.scaleX, align: l.align, ...(l.outline ? { outline: { ...l.outline } } : {}) };
    // typed in but left as it was: no undo step
    this.host.endLive(t.isNew || l.text !== t.was);
    this.host.changed();
  }

  /** Esc: drop the polygon being drawn. Returns whether there was one. */
  cancelDrawing(): boolean {
    if (this.modal) {
      this.endTransform(false);
      return true;
    }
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

  /** Ctrl+A: every top-level layer that is visible and not locked. */
  selectAll(): void {
    const doc = this.host.doc();
    if (!doc) return;
    this.select(doc.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  }

  /**
   * Selected layers that can be changed (not locked, not following an original as a linked mirror), outermost
   * only (a layer inside a selected group moves with it). `view`: linked mirrors too (the style pane shows them).
   */
  editable(doc: SkinDoc, view = false): SkinLayer[] {
    return outermost(doc, this.selection)
      .map((id) => findLayer(doc, id)!.layer)
      .filter((l) => !effectiveFlags(doc, l.id).locked && (view || !linkedMirror(doc, l.id)));
  }

  /** Selected layers that can be deleted, duplicated or grouped: linked mirrors too (only their shape and style are locked). */
  arrangeable(doc: SkinDoc): SkinLayer[] {
    return outermost(doc, this.selection)
      .map((id) => findLayer(doc, id)!.layer)
      .filter((l) => !effectiveFlags(doc, l.id).locked);
  }

  /** The selection is only linked mirrors: say why nothing changes. Returns whether it said so. */
  followsNote(doc: SkinDoc): boolean {
    if (!this.selection.length || this.editable(doc).length) return false;
    const m = this.selection.map((id) => linkedMirror(doc, id)).find((x) => !!x);
    if (!m) return false;
    const o = m.mirror && findLayer(doc, m.mirror.of)?.layer;
    this.host.note(`Linked: ${m.name} follows ${o?.name ?? 'its original'}. Change the original, or unlink the mirror in its style to change it on its own.`);
    return true;
  }

  /** Whether G would do something: not on nothing, and not on a single group (that would only wrap it again). */
  canGroup(doc: SkinDoc): boolean {
    const ls = this.arrangeable(doc);
    return ls.length > 1 || (ls.length === 1 && ls[0]!.type !== 'group');
  }

  /** G: the selected layers into a new group (where the topmost of them was); the group becomes the selection. */
  groupSelection(): void {
    const doc = this.host.doc();
    if (!doc || !this.canGroup(doc)) return;
    const ids = this.arrangeable(doc).map((l) => l.id);
    let id: string | undefined;
    this.host.edit((d) => (id = groupLayers(d, ids, newLayerId(d))));
    if (id) this.select([id]);
  }

  /** Shift+G: the selected groups are replaced by their children, which become the selection. */
  ungroupSelection(): void {
    const doc = this.host.doc();
    const ids = doc ? this.arrangeable(doc).map((l) => l.id) : [];
    if (!doc || !ids.some((id) => findLayer(doc, id)?.layer.type === 'group')) return;
    let out: string[] = [];
    this.host.edit((d) => (out = ungroupLayers(d, ids)));
    this.select(out);
  }

  /** Shift+H / Shift+V: mirror the selection as one set across its centre (it stays in place). */
  flipSelection(axis: 'h' | 'v'): void {
    const doc = this.host.doc();
    const n = doc ? this.editable(doc).length : 0;
    if (doc && this.followsNote(doc)) return;
    if (!doc || !n) return this.host.note('Flip: select a layer first');
    this.host.edit((d) => flipLayers(this.editable(d), axis, d.width, d.height));
    this.host.note(`Flipped ${n === 1 ? this.editable(doc)[0]!.name : `${n} layers`} ${axis === 'h' ? 'left/right' : 'upside down'}`);
  }

  /** The copied style (Ctrl+Alt+C), kept while the editor is open; pasted with Ctrl+Alt+V, also in another project. */
  styleClip: LayerStyle | undefined;

  copyStyleOfSelection(): void {
    const doc = this.host.doc();
    const ls = doc ? outermost(doc, this.selection).map((id) => findLayer(doc, id)!.layer) : [];
    if (!doc || ls.length !== 1) return this.host.note(ls.length ? 'Copy style: select one layer (its style is copied)' : 'Copy style: select a layer first');
    this.styleClip = copyStyle(ls[0]!, doc.width, doc.height);
    this.host.note(`Copied the style of ${ls[0]!.name}; Ctrl+Alt+V pastes it onto the selected layers`);
    this.host.changed();
  }

  pasteStyleOnSelection(): void {
    const doc = this.host.doc();
    const s = this.styleClip;
    const n = doc ? this.editable(doc).length : 0;
    if (!s) return this.host.note('Paste style: copy a style first (Ctrl+Alt+C)');
    if (doc && this.followsNote(doc)) return;
    if (!doc || !n) return this.host.note('Paste style: select the layers to paste onto');
    this.host.edit((d) => this.editable(d).forEach((l) => pasteStyle(l, s, d.width, d.height)));
    this.host.note(`Pasted the style of ${s.name} onto ${n === 1 ? this.editable(doc)[0]!.name : `${n} layers`}`);
  }

  clearStyleOfSelection(): void {
    const doc = this.host.doc();
    const n = doc ? this.editable(doc).length : 0;
    if (doc && this.followsNote(doc)) return;
    if (!doc || !n) return this.host.note('Clear style: select a layer first');
    this.host.edit((d) => this.editable(d).forEach((l) => clearStyle(l)));
    this.host.note(`Cleared the effects of ${n === 1 ? this.editable(doc)[0]!.name : `${n} layers`} (pattern, fade, repeat, opacity)`);
  }

  nudge(du: number, dv: number): void {
    const doc = this.host.doc();
    const g = doc && this.guideOf(doc, this.guideSel);
    if (g) {
      // the selected guide
      this.host.edit((d) => {
        const x = this.guideOf(d, g.id);
        if (x) x.at = [x.at[0] + du, x.at[1] + dv];
      });
      this.guideNote(this.guideOf(this.host.doc()!, g.id));
      return;
    }
    const pts = this.selectedPoints(doc);
    if (doc && pts.length) {
      // selected points (Q3): just them
      const id = this.pointsOf!;
      this.host.edit((d) => {
        const f = findLayer(d, id);
        if (f?.layer.type === 'shape') mapPoints(f.layer, pts, (q) => [q[0] + du * d.width, q[1] + dv * d.height], d.width, d.height);
      });
      return;
    }
    if (doc && this.followsNote(doc)) return;
    if (!doc || !this.editable(doc).length) return;
    this.host.edit((d) => {
      for (const l of this.editable(d)) moveLayer(l, du, dv);
    });
  }

  deleteSelection(): void {
    if (this.deleteGuide()) return;
    const doc = this.host.doc();
    const pts = this.selectedPoints(doc);
    if (doc && pts.length) {
      // selected points (Q3): those points, as long as the shape keeps enough to be one
      const id = this.pointsOf!;
      let kept = 0;
      this.host.edit((d) => {
        const f = findLayer(d, id);
        if (f?.layer.type !== 'shape') return;
        for (const i of [...pts].sort((a, b) => b - a)) if (!removePoint(f.layer, i)) kept++;
      });
      this.setPoints(id, []);
      if (kept) this.host.note(`${kept} point(s) kept: a ${(findLayer(doc, id)?.layer as SkinShape | undefined)?.kind === 'line' ? 'line needs 2' : 'polygon needs 3'}`);
      return;
    }
    if (!doc || !this.arrangeable(doc).length) return;
    this.host.edit((d) => {
      for (const l of this.arrangeable(d)) {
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
      for (const id of outermost(d, this.selection)) {
        const f = findLayer(d, id);
        if (!f) continue;
        const copy = cloneLayer(f.layer, nextId);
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
    if (this.typing) this.placeTextBox();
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
    this.drawGuides(ctx, dpr, doc);
    ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
    for (const id of this.selection) {
      const f = findLayer(doc, id);
      if (!f) continue;
      for (const { layer } of walkLayers([f.layer])) {
        if (layer.type === 'group') continue;
        const path = leafPath(layer, W, H);
        outline(path);
        // repeated copies (of the layer or a group above it): a thin dashed outline each
        const offs = repeatOffsets([...(ancestors(doc, layer.id) ?? []), layer], W, H).slice(1);
        if (!offs.length) continue;
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(62,166,255,0.8)';
        for (const [ox, oy] of offs) {
          ctx.translate(ox, oy);
          ctx.stroke(path);
          ctx.translate(-ox, -oy);
        }
        ctx.restore();
      }
    }
    this.drawHandles(ctx, dpr);
    const sb = this.selectionBox;
    if (sb) {
      // the selection box (Q2)
      ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
      const [x0, y0] = [Math.min(sb[0][0], sb[1][0]) * W, Math.min(sb[0][1], sb[1][1]) * H];
      const [bw, bh] = [Math.abs(sb[1][0] - sb[0][0]) * W, Math.abs(sb[1][1] - sb[0][1]) * H];
      ctx.fillStyle = 'rgba(62,166,255,0.12)';
      ctx.fillRect(x0, y0, bw, bh);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#3ea6ff';
      ctx.strokeRect(x0, y0, bw, bh);
      ctx.setLineDash([]);
    }
    if (this.poly) {
      ctx.setTransform(dpr, 0, 0, dpr, dpr * ox, dpr * oy);
      const p = new Path2D();
      this.poly.forEach(([u, v], i) => (i ? p.lineTo(u * W, v * H) : p.moveTo(u * W, v * H)));
      if (this.hover) p.lineTo(this.hover[0] * W, this.hover[1] * H);
      outline(p);
      ctx.fillStyle = '#3ea6ff';
      for (const [u, v] of this.poly) ctx.fillRect(u * W - 3, v * H - 3, 6, 6);
    }
    this.drawRulers(ctx, dpr, doc, w, h);
  }

  /** The guides across the whole view: cyan, the ones snapped to now magenta, the selected one yellow with its pivot and knob. */
  private drawGuides(ctx: CanvasRenderingContext2D, dpr: number, doc: SkinDoc): void {
    if (!this.showGuides || !doc.guides?.length) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const scr = this.screenOf(doc);
    const far = (this.canvas.clientWidth + this.canvas.clientHeight) * 2;
    for (const g of doc.guides) {
      const p = scr([g.at[0] * doc.width, g.at[1] * doc.height]);
      const c = Math.cos(g.angle);
      const s = Math.sin(g.angle);
      const hit = this.snapHit.includes(g.id);
      const sel = g.id === this.guideSel;
      ctx.lineWidth = hit || sel ? 1.5 : 1;
      ctx.strokeStyle = hit ? '#ff4fd8' : sel ? '#ffd400' : 'rgba(0, 214, 255, 0.85)';
      ctx.beginPath();
      ctx.moveTo(p[0] - c * far, p[1] - s * far);
      ctx.lineTo(p[0] + c * far, p[1] + s * far);
      ctx.stroke();
    }
    const k = this.guideKnob(doc);
    if (!k) return;
    ctx.strokeStyle = '#ffd400';
    ctx.fillStyle = '#ffd400';
    ctx.beginPath();
    ctx.arc(k.pivot[0], k.pivot[1], 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(k.knob[0], k.knob[1], 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  /** The rulers along the top and left edges, in image pixels, with the pointer marked. */
  private drawRulers(ctx: CanvasRenderingContext2D, dpr: number, doc: SkinDoc, w: number, h: number): void {
    if (!this.showGuides) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { ox, oy, k } = this.view.screenMap();
    // screen pixels per image pixel (the same across and down)
    const s = k / doc.height;
    const step = rulerStep(s, 56);
    const minor = step / (step * s >= 100 ? 10 : 5);
    ctx.fillStyle = 'rgba(37, 37, 38, 0.92)';
    ctx.fillRect(0, 0, w, RULER);
    ctx.fillRect(0, RULER, RULER, h - RULER);
    ctx.strokeStyle = '#8a8a8a';
    ctx.fillStyle = '#c8c8c8';
    ctx.font = '9px sans-serif';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 1;
    ctx.beginPath();
    // top: x = ox + px * s
    for (let t = Math.ceil(-ox / s / minor) * minor; ox + t * s < w; t += minor) {
      const x = Math.round(ox + t * s) + 0.5;
      if (x < RULER) continue;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, major ? 2 : RULER - 5);
      if (major) ctx.fillText(String(Math.round(t)), x + 2, 2);
    }
    // left: y = oy + px * s; labels turned up the edge
    for (let t = Math.ceil(-oy / s / minor) * minor; oy + t * s < h; t += minor) {
      const y = Math.round(oy + t * s) + 0.5;
      if (y < RULER) continue;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      ctx.moveTo(RULER, y);
      ctx.lineTo(major ? 2 : RULER - 5, y);
      if (major) {
        ctx.save();
        ctx.translate(2, y - 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(String(Math.round(t)), 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();
    // the pointer
    const hc = this.hoverClient;
    if (hc) {
      const r = this.canvas.getBoundingClientRect();
      const x = hc[0] - r.left;
      const y = hc[1] - r.top;
      ctx.strokeStyle = '#3ea6ff';
      ctx.beginPath();
      if (x > RULER && x < w) {
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, RULER);
      }
      if (y > RULER && y < h) {
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(RULER, Math.round(y) + 0.5);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(128, 128, 128, 0.6)';
    ctx.beginPath();
    ctx.moveTo(0, RULER + 0.5);
    ctx.lineTo(w, RULER + 0.5);
    ctx.moveTo(RULER + 0.5, 0);
    ctx.lineTo(RULER + 0.5, h);
    ctx.stroke();
  }

  private drawHandles(ctx: CanvasRenderingContext2D, dpr: number): void {
    const hs = this.handles();
    if (!hs.length) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const scale = hs.filter((h) => h.kind === 'scale');
    if (scale.length === 4) {
      // the bounds the corner handles scale
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#3ea6ff';
      ctx.beginPath();
      scale.forEach((h, i) => (i ? ctx.lineTo(...h.at) : ctx.moveTo(...h.at)));
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const fades = hs.filter((h): h is Extract<Handle, { kind: 'fade' }> => h.kind === 'fade');
    if (fades.length === 2) {
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ff9f1c';
      ctx.beginPath();
      ctx.moveTo(...fades[0]!.at);
      ctx.lineTo(...fades[1]!.at);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const h of hs) {
      if (h.kind === 'repeat') {
        // a teal ring on the second copy, joined to the original's centre
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#2ec4b6';
        ctx.beginPath();
        ctx.moveTo(...h.from);
        ctx.lineTo(...h.at);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(h.at[0], h.at[1], 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.stroke();
        continue;
      }
      if (h.kind === 'fade') {
        // a diamond: filled at the start (opaque end), hollow at the end
        const r = 5;
        ctx.beginPath();
        ctx.moveTo(h.at[0], h.at[1] - r);
        ctx.lineTo(h.at[0] + r, h.at[1]);
        ctx.lineTo(h.at[0], h.at[1] + r);
        ctx.lineTo(h.at[0] - r, h.at[1]);
        ctx.closePath();
        ctx.fillStyle = h.end ? '#fff' : '#ff9f1c';
        ctx.strokeStyle = '#ff9f1c';
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
        continue;
      }
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#3ea6ff';
      ctx.fillStyle = '#fff';
      if (h.kind === 'rotate') {
        ctx.beginPath();
        ctx.moveTo(...h.from);
        ctx.lineTo(...h.at);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(h.at[0], h.at[1], 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        continue;
      }
      const r = h.kind === 'point' ? (h.on ? 4.5 : 3.5) : 4;
      // a selected point (Q3): filled blue
      if (h.kind === 'point' && h.on) ctx.fillStyle = '#3ea6ff';
      ctx.fillRect(h.at[0] - r, h.at[1] - r, r * 2, r * 2);
      ctx.strokeRect(h.at[0] - r, h.at[1] - r, r * 2, r * 2);
    }
  }
}
