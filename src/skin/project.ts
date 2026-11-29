// Skin editor project document (docs/texture-editor-spec.md section 2): plain JSON in UV space, shared by the
// host (save/open/export) and the webview (editing, rasterizing). No vscode or DOM imports.

/** What every element paints: colour plus the two data maps (0..1). */
export interface SkinMaterial {
  /** #rrggbb */
  color: string;
  metallic: number;
  roughness: number;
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

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const size = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384;

function material(v: unknown, where: string): SkinMaterial | string {
  if (!v || typeof v !== 'object') return `${where}: missing`;
  const m = v as Record<string, unknown>;
  if (typeof m.color !== 'string' || !HEX.test(m.color)) return `${where}.color: expected #rrggbb`;
  if (!unit(m.metallic)) return `${where}.metallic: expected a number 0..1`;
  if (!unit(m.roughness)) return `${where}.roughness: expected a number 0..1`;
  return { color: m.color.toLowerCase(), metallic: m.metallic, roughness: m.roughness };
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
  return {
    doc: { version: 1, name: safeName(typeof o.name === 'string' ? o.name : ''), vehicle: o.vehicle, width: o.width, height: o.height, background: bg },
  };
}

/** The project file's text (stable key order, 2-space indent, trailing newline). */
export function serializeSkinDoc(doc: SkinDoc): string {
  const d: SkinDoc = { version: 1, name: doc.name, vehicle: doc.vehicle, width: doc.width, height: doc.height, background: doc.background };
  return `${JSON.stringify(d, null, 2)}\n`;
}
