// Skin editor project document (docs/texture-editor-spec.md section 2): plain JSON in UV space, shared by the
// host (save/open/export) and the webview (editing, rasterizing). No vscode or DOM imports.
import { parseGuide, type SkinGuide } from './guides';

/** What every element paints: colour plus the two data maps (0..1). */
export interface SkinMaterial {
  /** #rrggbb */
  color: string;
  metallic: number;
  roughness: number;
  /** A tiled texture mixing this material (where the tile is black) with `pattern.to` (where it is white). */
  pattern?: SkinPattern;
  /** Relief (2026-12-07): the layer raised (a thick sticker) or sunk (an engraving) on the car, as a normal map. */
  relief?: SkinRelief;
}

/**
 * A layer's relief: a height made from its outline (bevelled by `edge`), and/or from a tile's brightness (its fill
 * pattern's, or a tile of its own), turned into the skin's normal map. Overlapping reliefs add up.
 */
export interface SkinRelief {
  /** 'shape': the outline only; 'pattern': the fill pattern's tile (no pattern: the outline); 'tile': `tile` */
  source: 'shape' | 'pattern' | 'tile';
  /** -1 (sunk) .. 1 (raised); 1 = RELIEF_DEPTH export pixels high */
  height: number;
  /** bevel width at the outline, export pixels (0: a sharp step) */
  edge: number;
  /** source 'tile': the tile (like a pattern's: built-in or a picture, size in export pixels, rotation, stretched) */
  tile?: Omit<SkinPattern, 'to'>;
}
/** How high a relief of height 1 stands, in export pixels (the normal map's slopes follow from it). */
export const RELIEF_DEPTH = 4;

/** Built-in pattern tiles (generated, no files). */
export const BUILTIN_TILES = ['prism', 'dots', 'lines', 'noise'] as const;
export type BuiltinTile = (typeof BUILTIN_TILES)[number];

/**
 * A greyscale tile repeated over the image, anchored at the image's top-left corner so it runs on seamlessly
 * across shapes (like the reflective film of the police skin: a 10 px tile varying colour, metallic and
 * roughness together). Each map gets base + (to - base) * tile value.
 */
export interface SkinPattern {
  /** `builtin:<name>` or a picture in the project's images folder (its brightness is the tile value) */
  tile: string;
  /** tile width in export pixels (the height follows the tile's proportions) */
  size: number;
  /** radians, clockwise on screen */
  rotation: number;
  /** stretch the tile's darkest..brightest values to 0..1 (a tile cut from a data map keeps its full swing) */
  normalize: boolean;
  /** the material where the tile is white */
  to: { color: string; metallic: number; roughness: number };
}

/** UV point: u right, v down (like the skin PNGs), 0..1 across the image. */
export type UV = [number, number];

interface LayerBase {
  /** Unique in the document; stable across edits (selection and undo use it). */
  id: string;
  name: string;
  visible: boolean;
  /** Locked layers draw but can't be selected or changed on the canvas. */
  locked: boolean;
  /** 0..1 */
  opacity: number;
  /** Fades the layer (with all its children) out along a line, like the police skin's tick rows. */
  fade?: SkinFade;
  /** Draws the layer `count` times, each copy `step` further on (one tick drawn once, repeated along the row). */
  repeat?: SkinRepeat;
  /** This layer is a copy mirrored to the other side of the car (item 6). */
  mirror?: SkinMirrorLink;
}

/**
 * A mirrored copy's link to its original. Linked: it follows the original (redone through the car after each
 * change; its own place and style are locked). Its shape is saved too, so it opens and exports without the car.
 */
export interface SkinMirrorLink {
  /** the original's id */
  of: string;
  linked: boolean;
  /** pictures stay mirrored instead of reading forwards */
  mirrored?: boolean;
}

/** Copies of a layer along a line: copy i is moved by i * step (UV). A fade on the layer covers all copies once. */
export interface SkinRepeat {
  /** copies in all, the original included (1..1000) */
  count: number;
  step: UV;
}

/**
 * A linear fade: opacity stops along the line from `from` to `to` (UV), applied as a mask over the whole layer.
 * Before `from` / after `to` the first / last stop holds.
 */
export interface SkinFade {
  from: UV;
  to: UV;
  /** [position 0..1 along from -> to, opacity 0..1], by position */
  stops: Array<[number, number]>;
}

/** "0:100 50:80 100:0" (position %, opacity %) -> stops, or undefined if it doesn't read. */
export function parseStops(text: string): Array<[number, number]> | undefined {
  const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
  const out: Array<[number, number]> = [];
  for (const p of parts) {
    const m = /^(-?[\d.]+)%?:(-?[\d.]+)%?$/.exec(p);
    if (!m) return undefined;
    const at = Number(m[1]) / 100;
    const op = Number(m[2]) / 100;
    if (!Number.isFinite(at) || !Number.isFinite(op)) return undefined;
    out.push([Math.min(1, Math.max(0, at)), Math.min(1, Math.max(0, op))]);
  }
  if (out.length < 2) return undefined;
  return out.sort((a, b) => a[0] - b[0]);
}

/** stops -> "0:100 50:80 100:0" */
export function formatStops(stops: Array<[number, number]>): string {
  const r = (v: number) => String(Math.round(v * 1000) / 10);
  return stops.map(([a, o]) => `${r(a)}:${r(o)}`).join(' ');
}

/** The opacity a fade gives at position t (0..1 along it). */
export function fadeAt(stops: Array<[number, number]>, t: number): number {
  if (!stops.length) return 1;
  if (t <= stops[0]![0]) return stops[0]![1];
  for (let i = 1; i < stops.length; i++) {
    const [a, oa] = stops[i - 1]!;
    const [b, ob] = stops[i]!;
    if (t <= b) return b > a ? oa + ((ob - oa) * (t - a)) / (b - a) : ob;
  }
  return stops[stops.length - 1]![1];
}

export type ShapeKind = 'rect' | 'ellipse' | 'polygon' | 'line';

/**
 * A filled shape (rect, ellipse, polygon) or a stroked line, painting all three maps from its material.
 * rect/ellipse: `box` (centre + size in UV) turned by `rotation` about its centre. polygon/line: `points`
 * (rotation is applied to the points, so it stays 0). Rotations are in image pixels (an angle on screen),
 * not in UV, so a turned rectangle stays a rectangle on a 2:1 image.
 */
export interface SkinShape extends LayerBase {
  type: 'shape';
  kind: ShapeKind;
  box?: { x: number; y: number; w: number; h: number };
  /** radians, clockwise on screen */
  rotation: number;
  points?: UV[];
  /** line width as a fraction of the image height */
  width?: number;
  material: SkinMaterial;
}

/**
 * A picture (e.g. a logo PNG) placed in a box like a rectangle. Its alpha is where it paints; the colour map
 * takes the picture's own colours, or the material colour through its alpha (`tint`); metallic and roughness
 * always come from the material. The file is copied into the project (`<project dir>/<name>/images/<file>`).
 */
export interface SkinImage extends LayerBase {
  type: 'image';
  /** file name in the project's images folder */
  file: string;
  /** the picture's own size in pixels (for its proportions) */
  size: [number, number];
  box: { x: number; y: number; w: number; h: number };
  /** radians, clockwise on screen */
  rotation: number;
  tint: boolean;
  /** Mirrored left/right in its own frame, before the rotation (Flip H; Flip V is this plus a half turn). */
  flip?: boolean;
  material: SkinMaterial;
}

/** A font by name, as the font picker lists it: the typographic family and style ("Bahnschrift", "Bold Condensed"). */
export interface SkinFont {
  family: string;
  style: string;
}

export type TextAlign = 'left' | 'center' | 'right';

/**
 * Text in a font installed on the computer (any face the system has, like Photoshop). Placed like a picture: the
 * text block fills `box` (centre + size in UV), turned by `rotation`, mirrored by `flip`. The editor measures the
 * block from the text and its type settings and keeps `box` in step (dragging the box's corners changes `size`;
 * its sides change `scaleX`), so the project opens and exports in the same place on a computer without the font
 * (drawn in a stand-in font, fitted to the box). Paints all three maps from its material, like a shape.
 */
export interface SkinText extends LayerBase {
  type: 'text';
  /** lines separated by "\n" */
  text: string;
  font: SkinFont;
  /** font size (em) as a fraction of the image height */
  size: number;
  /** letter spacing in 1/1000 em (Photoshop's tracking) */
  tracking: number;
  /** distance from one line to the next, in em (1.2 = 120 %) */
  leading: number;
  /** horizontal scale of the letters (1 = as designed) */
  scaleX: number;
  align: TextAlign;
  box: { x: number; y: number; w: number; h: number };
  /** radians, clockwise on screen */
  rotation: number;
  /** mirrored left/right in its own frame (Flip H), like a picture */
  flip?: boolean;
  /** a line around the letters (drawn under the fill); width as a fraction of the image height */
  outline?: { color: string; width: number };
  material: SkinMaterial;
}

/** The text settings a new text layer starts from and the style pane edits. */
export const TEXT_DEFAULTS = { font: { family: 'Arial', style: 'Bold' }, size: 0.05, tracking: 0, leading: 1.2, scaleX: 1, align: 'center' as TextAlign };

/** Text layer name from its text (the first line, shortened). */
export function textName(text: string): string {
  const first = text.split('\n').find((x) => x.trim()) ?? '';
  const t = first.trim();
  return t.length > 40 ? `${t.slice(0, 39)}…` : t || 'Text';
}

/** Fonts the document's text layers use (each once, as "family|style"). */
export function fontsUsed(doc: SkinDoc): SkinFont[] {
  const out = new Map<string, SkinFont>();
  for (const { layer: l } of walkLayers(doc.layers)) if (l.type === 'text') out.set(`${l.font.family}|${l.font.style}`, l.font);
  return [...out.values()];
}

export interface SkinGroup extends LayerBase {
  type: 'group';
  /** drawn in order: the last child is on top */
  children: SkinLayer[];
  /** layers panel: children shown */
  open: boolean;
  /**
   * Draw on parts (usability item 5; several since Q1): everything in the group shows only on these parts' pieces
   * of the skin sheet (their skin-UV triangles; mesh names, as the car view names them; never empty, each once).
   * Parts the car lacks are left out; with none of them on the car the group is drawn unclipped (the editor
   * says so). Older files say `{part}` for one part; they open as `{parts: [part]}`.
   * `faces` (mesh subparts, 2026-12-07): a part listed there shows only on the triangles chosen for it, each kept
   * as its skin-UV centroid in the 0..1 tile (u, v, u, v, ...; see skin/subpart.ts); a part not listed shows whole.
   * An empty list shows nothing of that part.
   * `steps` (lasso, 2026-12-07): drawn after the faces, in order: a lasso area (a polygon on the sheet, u, v, ...)
   * or brushed triangles (points like faces), added or `cut`. A part with steps but no faces starts from nothing.
   * Whatever they make is kept inside the part's triangles.
   */
  clip?: { parts: string[]; faces?: Record<string, number[]>; steps?: Record<string, SubpartStep[]> };
}

/** One step of a mesh subpart (see SkinGroup.clip): a lasso area or brushed triangles, added or cut. */
export type SubpartStep = { lasso: number[]; cut?: true } | { tris: number[]; cut?: true };

/** Whether a clip shows only part of a part (faces or steps for it): else the whole part. */
export function hasSubpart(clip: SkinGroup['clip'], part: string): boolean {
  return !!clip && (clip.faces?.[part] !== undefined || clip.steps?.[part] !== undefined);
}

export type SkinLayer = SkinShape | SkinImage | SkinText | SkinGroup;
/** Anything that paints by itself (not a group). */
export type SkinLeaf = SkinShape | SkinImage | SkinText;
/** Layers placed whole in a turned box that keep their own left/right (a picture, a text): flips mirror them. */
export type SkinBoxed = SkinImage | SkinText;
export const isBoxed = (l: SkinLayer): l is SkinBoxed => l.type === 'image' || l.type === 'text';

/** Image file types the editor places (decoded by the webview). */
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp'] as const;
/** The project's image folder relative to its export folder. */
export const IMAGES_DIR = 'images';

/** A safe file name for an image in the project folder (no folders, a known extension), never empty. */
export function safeImageName(name: string): string | undefined {
  const base = name.replace(/^.*[\\/]/, '');
  const m = /^(.*)\.([A-Za-z0-9]+)$/.exec(base);
  if (!m || !(IMAGE_EXTS as readonly string[]).includes(m[2]!.toLowerCase())) return undefined;
  return `${safeName(m[1]!)}.${m[2]!.toLowerCase()}`;
}

/** The image files a document uses (each once). */
export function imageFiles(doc: SkinDoc): string[] {
  const files: string[] = [];
  const tile = (m: SkinMaterial | undefined) => {
    const t = m?.pattern?.tile;
    if (t && !t.startsWith('builtin:')) files.push(t);
  };
  tile(doc.background);
  for (const { layer: l } of walkLayers(doc.layers)) {
    if (l.type === 'image') files.push(l.file);
    if (l.type !== 'group') {
      tile(l.material);
      const rt = l.material.relief?.tile?.tile;
      if (rt && !rt.startsWith('builtin:')) files.push(rt);
    }
  }
  return [...new Set(files)];
}

export interface SkinDoc {
  version: 1;
  /** Project name; also the export folder and file names. Follows the file name on save. */
  name: string;
  vehicle: string;
  /** Export size in pixels (the canvas aspect follows it). */
  width: number;
  height: number;
  background: SkinMaterial;
  /** Drawn in order over the background: the last layer is on top (the layers panel lists it first). */
  layers: SkinLayer[];
  /** Guide lines on the flat skin (src/skin/guides.ts): saved and undone with the project, never exported. */
  guides?: SkinGuide[];
}

/** One exported map. Colour is RGBA; metallic/roughness are red-only or grey (the shaders read .r). */
export type SkinMap = 'color' | 'metallic' | 'roughness';
/** An export's files: the three maps, and the normal map when the skin has relief. */
export type SkinExportMap = SkinMap | 'normal';
export const SKIN_MAPS: readonly SkinMap[] = ['color', 'metallic', 'roughness'];
/** How data maps are written: red channel only (like the police skin's files) or the value in R, G and B. */
export type DataMode = 'red' | 'grey';

export const PROJECT_EXT = '.skin.json';
/** Export widths offered (height = width / aspect). */
export const EXPORT_WIDTHS = [1024, 2048, 4096, 8192] as const;

export function blankSkin(vehicle: string, aspect = 2, width = 4096): SkinDoc {
  return {
    version: 1,
    name: 'new_skin',
    vehicle,
    width,
    height: Math.max(1, Math.round(width / aspect)),
    background: { color: '#ffffff', metallic: 0, roughness: 0.5 },
    layers: [],
  };
}

/** A file-name-safe project name (letters, digits, _ - .), never empty. */
export function safeName(name: string): string {
  const s = name
    .trim()
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return s || 'new_skin';
}

/** Project name from a project file name (`police.skin.json` -> `police`). */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '');
  return safeName(base.toLowerCase().endsWith(PROJECT_EXT) ? base.slice(0, -PROJECT_EXT.length) : base.replace(/\.json$/i, ''));
}

/** File names of one export (in the project's export folder). */
export function exportFileNames(name: string): Record<SkinExportMap, string> {
  const n = safeName(name);
  // ".normal.png": the game's name for a normal map (read as data, not colour)
  return { color: `${n}.png`, metallic: `${n}_metallic.png`, roughness: `${n}_roughness.png`, normal: `${n}_normal.normal.png` };
}

// ---------------------------------------------------------------- layer tree helpers

/** Every layer, depth first in draw order, with its parent list and index. */
export function* walkLayers(layers: SkinLayer[], parent?: SkinGroup): Generator<{ layer: SkinLayer; list: SkinLayer[]; index: number; parent?: SkinGroup }> {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    yield { layer, list: layers, index: i, parent };
    if (layer.type === 'group') yield* walkLayers(layer.children, layer);
  }
}

export function findLayer(doc: SkinDoc, id: string): { layer: SkinLayer; list: SkinLayer[]; index: number; parent?: SkinGroup } | undefined {
  for (const w of walkLayers(doc.layers)) if (w.layer.id === id) return w;
  return undefined;
}

/** How a clip's parts read in the editor: "door_FL", "door_FL + door_RL", "door_FL + 3 more". */
export function clipLabel(parts: readonly string[]): string {
  return parts.length <= 2 ? parts.join(' + ') : `${parts[0]} + ${parts.length - 1} more`;
}

/**
 * A clip with its parts set to `parts` (none: undefined, the group is no longer clipped): subparts of parts that
 * stay are kept, those of parts taken off dropped.
 */
export function withClipParts(clip: SkinGroup['clip'], parts: string[]): SkinGroup['clip'] {
  if (!parts.length) return undefined;
  const out: NonNullable<SkinGroup['clip']> = { parts };
  const faces = Object.fromEntries(Object.entries(clip?.faces ?? {}).filter(([p]) => parts.includes(p)));
  if (Object.keys(faces).length) out.faces = faces;
  const steps = Object.fromEntries(Object.entries(clip?.steps ?? {}).filter(([p]) => parts.includes(p)));
  if (Object.keys(steps).length) out.steps = steps;
  return out;
}

/** A clip's parts with `part` added, or taken out if it is there (never the last one: undefined then). */
export function toggleClipPart(parts: readonly string[], part: string): string[] | undefined {
  if (!parts.includes(part)) return [...parts, part];
  return parts.length > 1 ? parts.filter((p) => p !== part) : undefined;
}

/** The clipped group a layer is in, or is (the nearest one going up), if any (usability item 5). */
export function clipGroupOf(doc: SkinDoc, id: string): SkinGroup | undefined {
  const path: SkinLayer[] = [];
  const find = (list: SkinLayer[]): boolean => {
    for (const l of list) {
      path.push(l);
      if (l.id === id || (l.type === 'group' && find(l.children))) return true;
      path.pop();
    }
    return false;
  };
  if (!find(doc.layers)) return undefined;
  for (let i = path.length - 1; i >= 0; i--) {
    const l = path[i]!;
    if (l.type === 'group' && l.clip) return l;
  }
  return undefined;
}

/** Hands out layer ids not used in the document, nor by earlier calls (for adding several layers at once). */
export function idMaker(doc: SkinDoc): () => string {
  const used = new Set([...walkLayers(doc.layers)].map((w) => w.layer.id));
  let n = 0;
  return () => {
    do n++;
    while (used.has(`l${n}`));
    used.add(`l${n}`);
    return `l${n}`;
  };
}

/** A layer id not used in the document. */
export function newLayerId(doc: SkinDoc): string {
  return idMaker(doc)();
}

/** Hidden by itself or by a hidden / locked group above it. */
export function effectiveFlags(doc: SkinDoc, id: string): { visible: boolean; locked: boolean } {
  const path: SkinLayer[] = [];
  const find = (list: SkinLayer[]): boolean => {
    for (const l of list) {
      path.push(l);
      if (l.id === id || (l.type === 'group' && find(l.children))) return true;
      path.pop();
    }
    return false;
  };
  if (!find(doc.layers)) return { visible: false, locked: true };
  return { visible: path.every((l) => l.visible), locked: path.some((l) => l.locked) };
}

/** The linked mirror a layer belongs to (itself, or a group above it), if any: such a layer follows its original. */
export function linkedMirror(doc: SkinDoc, id: string): SkinLayer | undefined {
  const f = findLayer(doc, id);
  if (f?.layer.mirror?.linked) return f.layer;
  return ancestors(doc, id)?.find((g) => g.mirror?.linked);
}

/** The mirror made from a layer, if it has one. */
export function mirrorOf(doc: SkinDoc, id: string): SkinLayer | undefined {
  for (const { layer } of walkLayers(doc.layers)) if (layer.mirror?.of === id) return layer;
  return undefined;
}

/** The groups above a layer, outermost first (empty for a top-level layer; undefined if it isn't there). */
export function ancestors(doc: SkinDoc, id: string): SkinGroup[] | undefined {
  const path: SkinGroup[] = [];
  const find = (list: SkinLayer[]): boolean => {
    for (const l of list) {
      if (l.id === id) return true;
      if (l.type === 'group') {
        path.push(l);
        if (find(l.children)) return true;
        path.pop();
      }
    }
    return false;
  };
  return find(doc.layers) ? path : undefined;
}

/** The ids that exist and have no ancestor among the ids, in draw order (a selected group carries its children). */
export function outermost(doc: SkinDoc, ids: readonly string[]): string[] {
  const want = new Set(ids);
  const out: string[] = [];
  const visit = (list: SkinLayer[]) => {
    for (const l of list) {
      if (want.has(l.id)) out.push(l.id);
      else if (l.type === 'group') visit(l.children);
    }
  };
  visit(doc.layers);
  return out;
}

/** Take layers out of the tree (outermost ids only), returning them in draw order. */
function detach(doc: SkinDoc, ids: string[]): SkinLayer[] {
  const out: SkinLayer[] = [];
  for (const id of ids) {
    const f = findLayer(doc, id);
    if (!f) continue;
    f.list.splice(f.index, 1);
    out.push(f.layer);
  }
  return out;
}

/**
 * Put the layers into a new group, which takes the place of the topmost of them (in that layer's list).
 * Returns the group's id, or undefined when none of the ids exist.
 */
export function groupLayers(doc: SkinDoc, ids: readonly string[], groupId: string, name = `Group ${groupId.replace(/^l/, '')}`): string | undefined {
  const top = outermost(doc, ids);
  if (!top.length) return undefined;
  const at = findLayer(doc, top[top.length - 1]!)!;
  const group: SkinGroup = { id: groupId, name, visible: true, locked: false, opacity: 1, type: 'group', children: [], open: true };
  at.list[at.index] = group; // holds the place; the topmost layer is re-added below as the last child
  const rest = detach(doc, top.slice(0, -1));
  group.children = [...rest, at.layer];
  return groupId;
}

/**
 * Replace each group among the ids by its children, in place. What the group did to its children is kept as
 * far as layers can carry it: hidden / locked pass down, and the group's opacity multiplies into each child's
 * (exact for a single child; overlapping children of a see-through group now show through each other).
 * Returns the ids of the freed children (draw order), plus the non-group ids unchanged.
 */
export function ungroupLayers(doc: SkinDoc, ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of outermost(doc, ids)) {
    const f = findLayer(doc, id);
    if (!f) continue;
    if (f.layer.type !== 'group') {
      out.push(id);
      continue;
    }
    const g = f.layer;
    for (const c of g.children) {
      c.opacity *= g.opacity;
      if (!g.visible) c.visible = false;
      if (g.locked) c.locked = true;
      out.push(c.id);
    }
    f.list.splice(f.index, 1, ...g.children);
  }
  return out;
}

/** Where a drop in the layers list puts layers, relative to the row under the pointer (the list shows top first). */
export type DropPlace = 'above' | 'below' | 'into';

/**
 * Move layers next to another one (above = drawn after it, below = before it) or into a group (on top of its
 * children); with no target, to the top of the document. Their order among themselves is kept. Refused (false)
 * when the target is one of them or inside one of them, or `into` a layer that isn't a group.
 */
export function moveLayers(doc: SkinDoc, ids: readonly string[], targetId: string | undefined, place: DropPlace): boolean {
  const moving = outermost(doc, ids);
  if (!moving.length) return false;
  if (targetId !== undefined) {
    const t = findLayer(doc, targetId);
    if (!t || (place === 'into' && t.layer.type !== 'group')) return false;
    const above = ancestors(doc, targetId) ?? [];
    if (moving.includes(targetId) || above.some((g) => moving.includes(g.id))) return false;
  }
  const layers = detach(doc, moving);
  if (targetId === undefined) {
    doc.layers.push(...layers);
    return true;
  }
  const t = findLayer(doc, targetId)!;
  if (place === 'into' && t.layer.type === 'group') {
    t.layer.children.push(...layers);
    t.layer.open = true;
  } else t.list.splice(place === 'above' ? t.index + 1 : t.index, 0, ...layers);
  return true;
}

// ---------------------------------------------------------------- material presets

/**
 * A saved material ("reflective yellow"), kept by VS Code for every project. A pattern with a picture tile
 * carries the picture (base64), so the preset works in a project that doesn't have it yet.
 */
export interface SkinPreset {
  name: string;
  material: SkinMaterial;
  tile?: { file: string; base64: string };
  /** shipped with the editor (can't be deleted or overwritten) */
  builtin?: boolean;
}

/** Built-in presets: the police skin's materials as measured (2026-11-30, docs/texture-editor-spec.md section 1). */
export const BUILTIN_PRESETS: readonly SkinPreset[] = [
  { name: 'Police navy', builtin: true, material: { color: '#000714', metallic: 21 / 255, roughness: 122 / 255 } },
  { name: 'Police background', builtin: true, material: { color: '#e8eef0', metallic: 21 / 255, roughness: 21 / 255 } },
  {
    name: 'Reflective yellow (prism film)',
    builtin: true,
    material: {
      color: '#ffff06',
      metallic: 137 / 255,
      roughness: 137 / 255,
      pattern: { tile: 'builtin:prism', size: 10, rotation: 0, normalize: true, to: { color: '#c0ef03', metallic: 250 / 255, roughness: 250 / 255 } },
    },
  },
];

/** Check one material (from a preset store); undefined if it isn't one. */
export function parseMaterial(v: unknown): SkinMaterial | undefined {
  const m = material(v, 'material');
  return typeof m === 'string' ? undefined : m;
}

/** Stored presets -> the valid ones (anything broken is dropped, never guessed). */
export function parsePresets(raw: unknown): SkinPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: SkinPreset[] = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    const mat = parseMaterial(o.material);
    if (typeof o.name !== 'string' || !o.name.trim() || !mat) continue;
    const t = o.tile as Record<string, unknown> | undefined;
    const tile = t && typeof t.file === 'string' && safeImageName(t.file) === t.file && typeof t.base64 === 'string' ? { file: t.file, base64: t.base64 } : undefined;
    out.push({ name: o.name.trim(), material: mat, ...(tile ? { tile } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------- copy / paste of layers

/** Marks clipboard text as layers copied from the skin editor. */
export const LAYER_CLIP_MARK = 'beamng-skin-layers';

/** What Ctrl+C puts on the clipboard (as JSON text): the layers, plus the pictures their image layers use (base64). */
export interface LayerClip {
  [LAYER_CLIP_MARK]: 1;
  vehicle: string;
  layers: SkinLayer[];
  images: Record<string, string>;
}

/** Clipboard text -> copied layers (checked like a project file), or undefined if it is anything else. */
export function parseLayerClip(text: string | undefined): { layers: SkinLayer[]; images: Record<string, string>; vehicle: string } | undefined {
  if (!text || !text.includes(LAYER_CLIP_MARK)) return undefined;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!o || o[LAYER_CLIP_MARK] !== 1 || !Array.isArray(o.layers)) return undefined;
  const r = parseSkinDoc(JSON.stringify({ ...blankSkin('clip'), layers: o.layers }));
  if (!('doc' in r) || !r.doc.layers.length) return undefined;
  const images: Record<string, string> = {};
  if (o.images && typeof o.images === 'object') {
    for (const [k, v] of Object.entries(o.images as Record<string, unknown>)) if (typeof v === 'string' && safeImageName(k) === k) images[k] = v;
  }
  return { layers: r.doc.layers, images, vehicle: typeof o.vehicle === 'string' ? o.vehicle : '' };
}

/** A deep copy of a layer with fresh ids (children too), image files renamed through `files`. */
export function cloneLayer(l: SkinLayer, nextId: () => string, files: Record<string, string> = {}): SkinLayer {
  const c = JSON.parse(JSON.stringify(l)) as SkinLayer;
  const fix = (x: SkinLayer) => {
    x.id = nextId();
    // a copy of a mirror is an ordinary layer (the original has one mirror)
    delete x.mirror;
    if (x.type === 'image' && files[x.file]) x.file = files[x.file]!;
    if (x.type === 'group') x.children.forEach(fix);
  };
  fix(c);
  return c;
}

/**
 * Paste layers into a document: copies with fresh ids, right above the topmost of `above` (in its list), else
 * on top of the document. Returns the new ids (draw order).
 */
export function insertLayers(doc: SkinDoc, layers: SkinLayer[], above: readonly string[], files: Record<string, string> = {}): string[] {
  const next = idMaker(doc);
  const copies = layers.map((l) => cloneLayer(l, next, files));
  const sel = outermost(doc, above);
  const top = sel.length ? findLayer(doc, sel[sel.length - 1]!) : undefined;
  if (top) top.list.splice(top.index + 1, 0, ...copies);
  else doc.layers.push(...copies);
  return copies.map((c) => c.id);
}

// ---------------------------------------------------------------- parsing

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const size = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384;
const isUV = (p: unknown): p is UV => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]);

function material(v: unknown, where: string): SkinMaterial | string {
  if (!v || typeof v !== 'object') return `${where}: missing`;
  const m = v as Record<string, unknown>;
  if (typeof m.color !== 'string' || !HEX.test(m.color)) return `${where}.color: expected #rrggbb`;
  if (!unit(m.metallic)) return `${where}.metallic: expected a number 0..1`;
  if (!unit(m.roughness)) return `${where}.roughness: expected a number 0..1`;
  const out: SkinMaterial = { color: m.color.toLowerCase(), metallic: m.metallic, roughness: m.roughness };
  if (m.pattern !== undefined) {
    const p = m.pattern as Record<string, unknown>;
    if (!p || typeof p !== 'object') return `${where}.pattern: expected an object`;
    const t = p.tile;
    const builtin = typeof t === 'string' && t.startsWith('builtin:') && (BUILTIN_TILES as readonly string[]).includes(t.slice(8));
    if (typeof t !== 'string' || (!builtin && safeImageName(t) !== t)) return `${where}.pattern.tile: expected builtin:${BUILTIN_TILES.join('|')} or a picture file name`;
    if (!num(p.size) || p.size <= 0) return `${where}.pattern.size: expected a positive number of pixels`;
    const to = material(p.to, `${where}.pattern.to`);
    if (typeof to === 'string') return to;
    out.pattern = { tile: t, size: p.size, rotation: num(p.rotation) ? p.rotation : 0, normalize: p.normalize !== false, to: { color: to.color, metallic: to.metallic, roughness: to.roughness } };
  }
  if (m.relief !== undefined) {
    const r = m.relief as Record<string, unknown> | null;
    const at = `${where}.relief`;
    if (!r || typeof r !== 'object') return `${at}: expected {source, height, edge}`;
    if (r.source !== 'shape' && r.source !== 'pattern' && r.source !== 'tile') return `${at}.source: expected "shape", "pattern" or "tile"`;
    if (!num(r.height) || r.height < -1 || r.height > 1) return `${at}.height: expected -1..1`;
    if (!num(r.edge) || r.edge < 0) return `${at}.edge: expected pixels >= 0`;
    const relief: SkinRelief = { source: r.source, height: r.height, edge: r.edge };
    if (r.tile !== undefined) {
      const tl = r.tile as Record<string, unknown> | null;
      const t = tl?.tile;
      const builtin = typeof t === 'string' && t.startsWith('builtin:') && (BUILTIN_TILES as readonly string[]).includes(t.slice(8));
      if (!tl || typeof t !== 'string' || (!builtin && safeImageName(t) !== t)) return `${at}.tile.tile: expected builtin:${BUILTIN_TILES.join('|')} or a picture file name`;
      if (!num(tl.size) || tl.size <= 0) return `${at}.tile.size: expected a positive number of pixels`;
      relief.tile = { tile: t, size: tl.size, rotation: num(tl.rotation) ? tl.rotation : 0, normalize: tl.normalize !== false };
    }
    if (relief.source === 'tile' && !relief.tile) return `${at}.tile: source "tile" needs a tile`;
    out.relief = relief;
  }
  return out;
}

/** Whether a document has any relief (the export writes a normal map then). */
export function hasRelief(doc: SkinDoc): boolean {
  for (const { layer } of walkLayers(doc.layers)) if (layer.type !== 'group' && layer.material.relief && layer.material.relief.height !== 0) return true;
  return false;
}

function layer(v: unknown, where: string, ids: Set<string>): SkinLayer | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${where}: expected an object`;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id) return `${where}.id: missing`;
  if (ids.has(o.id)) return `${where}.id: "${o.id}" is used twice`;
  ids.add(o.id);
  const base: LayerBase = {
    id: o.id,
    name: typeof o.name === 'string' ? o.name : o.id,
    visible: o.visible !== false,
    locked: o.locked === true,
    opacity: unit(o.opacity) ? o.opacity : 1,
  };
  if (o.mirror !== undefined) {
    const m = o.mirror as Record<string, unknown>;
    if (!m || typeof m !== 'object' || typeof m.of !== 'string' || !m.of || typeof m.linked !== 'boolean') return `${where}.mirror: expected {of: "<layer id>", linked: true|false}`;
    base.mirror = { of: m.of, linked: m.linked, ...(m.mirrored === true ? { mirrored: true } : {}) };
  }
  if (o.repeat !== undefined) {
    const r = o.repeat as Record<string, unknown>;
    if (!r || typeof r !== 'object' || typeof r.count !== 'number' || !Number.isInteger(r.count) || r.count < 1 || r.count > 1000 || !isUV(r.step))
      return `${where}.repeat: expected {count: 1..1000, step: [du, dv]}`;
    base.repeat = { count: r.count, step: [r.step[0], r.step[1]] };
  }
  if (o.fade !== undefined) {
    const f = o.fade as Record<string, unknown>;
    if (!f || typeof f !== 'object' || !isUV(f.from) || !isUV(f.to)) return `${where}.fade: expected {from: [u, v], to: [u, v], stops}`;
    const stops = f.stops;
    if (!Array.isArray(stops) || stops.length < 2 || !stops.every((s) => Array.isArray(s) && s.length === 2 && unit(s[0]) && unit(s[1])))
      return `${where}.fade.stops: expected at least two [position, opacity] pairs (0..1)`;
    base.fade = {
      from: [f.from[0], f.from[1]],
      to: [f.to[0], f.to[1]],
      stops: (stops as Array<[number, number]>).map(([a, b]) => [a, b] as [number, number]).sort((a, b) => a[0] - b[0]),
    };
  }
  if (o.type === 'group') {
    if (!Array.isArray(o.children)) return `${where}.children: expected a list`;
    const children: SkinLayer[] = [];
    for (let i = 0; i < o.children.length; i++) {
      const c = layer(o.children[i], `${where}.children[${i}]`, ids);
      if (typeof c === 'string') return c;
      children.push(c);
    }
    const g: SkinGroup = { ...base, type: 'group', children, open: o.open !== false };
    if (o.clip !== undefined) {
      const c = o.clip as Record<string, unknown> | null;
      const parts = c && typeof c === 'object' ? (typeof c.part === 'string' && c.parts === undefined ? [c.part] : c.parts) : undefined;
      if (!Array.isArray(parts) || !parts.length || parts.some((p) => typeof p !== 'string' || !p)) return `${where}.clip: expected {parts: ["<mesh name>", ...]}`;
      g.clip = { parts: [...new Set(parts as string[])] };
      if (c!.faces !== undefined) {
        const f = c!.faces as Record<string, unknown> | null;
        if (!f || typeof f !== 'object' || Array.isArray(f)) return `${where}.clip.faces: expected {"<mesh name>": [u, v, u, v, ...]}`;
        const faces: Record<string, number[]> = {};
        for (const [part, pts] of Object.entries(f)) {
          if (!g.clip.parts.includes(part)) return `${where}.clip.faces: ${part} is not one of the clip's parts`;
          if (!Array.isArray(pts) || pts.length % 2 || pts.some((x) => !num(x) || x < 0 || x > 1)) return `${where}.clip.faces.${part}: expected [u, v, u, v, ...] between 0 and 1`;
          faces[part] = pts as number[];
        }
        if (Object.keys(faces).length) g.clip.faces = faces;
      }
      if (c!.steps !== undefined) {
        const f = c!.steps as Record<string, unknown> | null;
        if (!f || typeof f !== 'object' || Array.isArray(f)) return `${where}.clip.steps: expected {"<mesh name>": [{lasso: [u, v, ...]} or {tris: [u, v, ...]}, ...]}`;
        const steps: Record<string, SubpartStep[]> = {};
        for (const [part, list] of Object.entries(f)) {
          const at = `${where}.clip.steps.${part}`;
          if (!g.clip.parts.includes(part)) return `${where}.clip.steps: ${part} is not one of the clip's parts`;
          if (!Array.isArray(list)) return `${at}: expected a list of steps`;
          const out: SubpartStep[] = [];
          for (let i = 0; i < list.length; i++) {
            const st = list[i] as Record<string, unknown> | null;
            const pts = st && typeof st === 'object' ? (st.lasso ?? st.tris) : undefined;
            const lasso = !!st && st.lasso !== undefined;
            if (!st || (st.lasso !== undefined) === (st.tris !== undefined) || !Array.isArray(pts) || pts.length % 2 || (lasso && pts.length < 6))
              return `${at}[${i}]: expected {lasso: [u, v, ...] (3 points or more)} or {tris: [u, v, ...]}, and cut: true to take away`;
            if (pts.some((x) => !num(x) || x < (lasso ? -1 : 0) || x > (lasso ? 2 : 1))) return `${at}[${i}]: points out of range`;
            if (st.cut !== undefined && st.cut !== true) return `${at}[${i}].cut: expected true or nothing`;
            const step: SubpartStep = lasso ? { lasso: pts as number[] } : { tris: pts as number[] };
            if (st.cut) step.cut = true;
            out.push(step);
          }
          steps[part] = out;
        }
        if (Object.keys(steps).length) g.clip.steps = steps;
      }
    }
    return g;
  }
  if (o.type === 'image') {
    if (typeof o.file !== 'string' || safeImageName(o.file) !== o.file) return `${where}.file: expected a file name like logo.png`;
    const sz = o.size;
    if (!Array.isArray(sz) || sz.length !== 2 || !size(sz[0]) || !size(sz[1])) return `${where}.size: expected [width, height] in pixels`;
    const b = o.box as Record<string, unknown> | undefined;
    if (!b || !num(b.x) || !num(b.y) || !num(b.w) || !num(b.h) || b.w < 0 || b.h < 0) return `${where}.box: expected {x, y, w, h} (w, h >= 0)`;
    const mat = material(o.material, `${where}.material`);
    if (typeof mat === 'string') return mat;
    return {
      ...base,
      type: 'image',
      file: o.file,
      size: [sz[0], sz[1]],
      box: { x: b.x, y: b.y, w: b.w, h: b.h },
      rotation: num(o.rotation) ? o.rotation : 0,
      tint: o.tint === true,
      ...(o.flip === true ? { flip: true } : {}),
      material: mat,
    };
  }
  if (o.type === 'text') {
    if (typeof o.text !== 'string') return `${where}.text: expected a string`;
    const f = o.font as Record<string, unknown> | undefined;
    if (!f || typeof f.family !== 'string' || !f.family.trim() || typeof f.style !== 'string' || !f.style.trim()) return `${where}.font: expected {family, style}`;
    if (!num(o.size) || o.size <= 0) return `${where}.size: expected a positive number (fraction of the image height)`;
    const b = o.box as Record<string, unknown> | undefined;
    if (!b || !num(b.x) || !num(b.y) || !num(b.w) || !num(b.h) || b.w < 0 || b.h < 0) return `${where}.box: expected {x, y, w, h} (w, h >= 0)`;
    const align = o.align === 'left' || o.align === 'right' ? o.align : 'center';
    const mat = material(o.material, `${where}.material`);
    if (typeof mat === 'string') return mat;
    const t: SkinText = {
      ...base,
      type: 'text',
      text: o.text,
      font: { family: f.family.trim(), style: f.style.trim() },
      size: o.size,
      tracking: num(o.tracking) ? o.tracking : 0,
      leading: num(o.leading) && o.leading > 0 ? o.leading : TEXT_DEFAULTS.leading,
      scaleX: num(o.scaleX) && o.scaleX > 0 ? o.scaleX : 1,
      align,
      box: { x: b.x, y: b.y, w: b.w, h: b.h },
      rotation: num(o.rotation) ? o.rotation : 0,
      ...(o.flip === true ? { flip: true } : {}),
      material: mat,
    };
    if (o.outline !== undefined) {
      const ol = o.outline as Record<string, unknown> | null;
      if (!ol || typeof ol.color !== 'string' || !HEX.test(ol.color) || !num(ol.width) || ol.width <= 0) return `${where}.outline: expected {color: "#rrggbb", width > 0}`;
      t.outline = { color: ol.color.toLowerCase(), width: ol.width };
    }
    return t;
  }
  if (o.type !== 'shape') return `${where}.type: expected "shape", "image", "text" or "group"`;
  const kind = o.kind;
  if (kind !== 'rect' && kind !== 'ellipse' && kind !== 'polygon' && kind !== 'line') return `${where}.kind: expected rect, ellipse, polygon or line`;
  const mat = material(o.material, `${where}.material`);
  if (typeof mat === 'string') return mat;
  const shape: SkinShape = { ...base, type: 'shape', kind, rotation: num(o.rotation) ? o.rotation : 0, material: mat };
  if (kind === 'rect' || kind === 'ellipse') {
    const b = o.box as Record<string, unknown> | undefined;
    if (!b || !num(b.x) || !num(b.y) || !num(b.w) || !num(b.h) || b.w < 0 || b.h < 0) return `${where}.box: expected {x, y, w, h} (w, h >= 0)`;
    shape.box = { x: b.x, y: b.y, w: b.w, h: b.h };
  } else {
    const min = kind === 'line' ? 2 : 3;
    if (!Array.isArray(o.points) || o.points.length < min || !o.points.every(isUV)) return `${where}.points: expected at least ${min} [u, v] points`;
    shape.points = (o.points as UV[]).map(([u, v]) => [u, v]);
    if (kind === 'line') {
      if (!num(o.width) || o.width <= 0) return `${where}.width: expected a positive number`;
      shape.width = o.width;
    }
  }
  return shape;
}

/** Parse and check a project file. Unknown keys are dropped; anything wrong is reported, not guessed. */
export function parseSkinDoc(text: string): { doc: SkinDoc } | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `not valid JSON (${e instanceof Error ? e.message : String(e)})` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'expected a JSON object' };
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return { error: `unsupported version ${JSON.stringify(o.version)} (this viewer reads version 1)` };
  if (typeof o.vehicle !== 'string' || !o.vehicle) return { error: 'vehicle: missing' };
  if (!size(o.width) || !size(o.height)) return { error: 'width/height: expected whole numbers 1..16384' };
  const bg = material(o.background, 'background');
  if (typeof bg === 'string') return { error: bg };
  const layers: SkinLayer[] = [];
  if (o.layers !== undefined) {
    if (!Array.isArray(o.layers)) return { error: 'layers: expected a list' };
    const ids = new Set<string>();
    for (let i = 0; i < o.layers.length; i++) {
      const l = layer(o.layers[i], `layers[${i}]`, ids);
      if (typeof l === 'string') return { error: l };
      layers.push(l);
    }
  }
  const guides: SkinGuide[] = [];
  if (o.guides !== undefined) {
    if (!Array.isArray(o.guides)) return { error: 'guides: expected a list' };
    const ids = new Set<string>();
    for (let i = 0; i < o.guides.length; i++) {
      const g = parseGuide(o.guides[i], `guides[${i}]`, ids);
      if (typeof g === 'string') return { error: g };
      guides.push(g);
    }
  }
  return {
    doc: {
      version: 1,
      name: safeName(typeof o.name === 'string' ? o.name : ''),
      vehicle: o.vehicle,
      width: o.width,
      height: o.height,
      background: bg,
      layers,
      ...(guides.length ? { guides } : {}),
    },
  };
}

/** The project file's text (stable key order, 2-space indent, trailing newline). */
export function serializeSkinDoc(doc: SkinDoc): string {
  const d: SkinDoc = { version: 1, name: doc.name, vehicle: doc.vehicle, width: doc.width, height: doc.height, background: doc.background, layers: doc.layers, ...(doc.guides?.length ? { guides: doc.guides } : {}) };
  return `${JSON.stringify(d, null, 2)}\n`;
}

// ---------------------------------------------------------------- history file

/** Undo steps kept on disk next to the project (the editor keeps more while it runs). */
export const HISTORY_STEPS = 30;

/**
 * Undo / redo steps: each a document snapshot (size, background, layers) as JSON text, oldest first; the last
 * undo step is the one Ctrl+Z goes back to, the last redo step the one Ctrl+Y brings back.
 */
export interface SkinHistory {
  undo: string[];
  redo: string[];
}

/** The snapshot of a document an undo step holds (the same in the editor and the history file); guides always (undo puts back none too). */
export function skinSnapshot(d: Pick<SkinDoc, 'width' | 'height' | 'background' | 'layers' | 'guides'>): string {
  return JSON.stringify({ width: d.width, height: d.height, background: d.background, layers: d.layers, guides: d.guides ?? [] });
}

/** The history file's text: the newest HISTORY_STEPS of each list, as JSON objects (readable, diffable). */
export function serializeSkinHistory(h: SkinHistory): string {
  const steps = (l: string[]) => l.slice(-HISTORY_STEPS).map((s) => JSON.parse(s) as unknown);
  return `${JSON.stringify({ version: 1, undo: steps(h.undo), redo: steps(h.redo) })}\n`;
}

/**
 * Read a history file for a project. Each step is checked like a project file; a bad step ends its list there
 * (the steps before it can't be reached without it), so only the newest good ones are kept. A missing or broken
 * file is an empty history, never an error: the project itself is what matters.
 */
export function parseSkinHistory(text: string, doc: Pick<SkinDoc, 'name' | 'vehicle'>): SkinHistory {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { undo: [], redo: [] };
  }
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (o.version !== 1) return { undo: [], redo: [] };
  const list = (v: unknown): string[] => {
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const step of v.slice(-HISTORY_STEPS)) {
      const r = step && typeof step === 'object' ? parseSkinDoc(JSON.stringify({ ...step, version: 1, name: doc.name, vehicle: doc.vehicle })) : undefined;
      if (r && 'doc' in r) out.push(skinSnapshot(r.doc));
      else out.length = 0; // a bad step: drop it and everything older
    }
    return out;
  };
  return { undo: list(o.undo), redo: list(o.redo) };
}
