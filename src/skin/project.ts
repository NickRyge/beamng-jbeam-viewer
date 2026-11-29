// Skin editor project document (docs/texture-editor-spec.md section 2): plain JSON in UV space, shared by the
// host (save/open/export) and the webview (editing, rasterizing). No vscode or DOM imports.

/** What every element paints: colour plus the two data maps (0..1). */
export interface SkinMaterial {
  /** #rrggbb */
  color: string;
  metallic: number;
  roughness: number;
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

export interface SkinGroup extends LayerBase {
  type: 'group';
  /** drawn in order: the last child is on top */
  children: SkinLayer[];
  /** layers panel: children shown */
  open: boolean;
}

export type SkinLayer = SkinShape | SkinGroup;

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
}

/** One exported map. Colour is RGBA; metallic/roughness are red-only or grey (the shaders read .r). */
export type SkinMap = 'color' | 'metallic' | 'roughness';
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
export function exportFileNames(name: string): Record<SkinMap, string> {
  const n = safeName(name);
  return { color: `${n}.png`, metallic: `${n}_metallic.png`, roughness: `${n}_roughness.png` };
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
  return { color: m.color.toLowerCase(), metallic: m.metallic, roughness: m.roughness };
}

function layer(v: unknown, where: string, ids: Set<string>): SkinLayer | string {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${where}: expected an object`;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id) return `${where}.id: missing`;
  if (ids.has(o.id)) return `${where}.id: "${o.id}" is used twice`;
  ids.add(o.id);
  const base = {
    id: o.id,
    name: typeof o.name === 'string' ? o.name : o.id,
    visible: o.visible !== false,
    locked: o.locked === true,
    opacity: unit(o.opacity) ? o.opacity : 1,
  };
  if (o.type === 'group') {
    if (!Array.isArray(o.children)) return `${where}.children: expected a list`;
    const children: SkinLayer[] = [];
    for (let i = 0; i < o.children.length; i++) {
      const c = layer(o.children[i], `${where}.children[${i}]`, ids);
      if (typeof c === 'string') return c;
      children.push(c);
    }
    return { ...base, type: 'group', children, open: o.open !== false };
  }
  if (o.type !== 'shape') return `${where}.type: expected "shape" or "group"`;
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
  return {
    doc: { version: 1, name: safeName(typeof o.name === 'string' ? o.name : ''), vehicle: o.vehicle, width: o.width, height: o.height, background: bg, layers },
  };
}

/** The project file's text (stable key order, 2-space indent, trailing newline). */
export function serializeSkinDoc(doc: SkinDoc): string {
  const d: SkinDoc = { version: 1, name: doc.name, vehicle: doc.vehicle, width: doc.width, height: doc.height, background: doc.background, layers: doc.layers };
  return `${JSON.stringify(d, null, 2)}\n`;
}
