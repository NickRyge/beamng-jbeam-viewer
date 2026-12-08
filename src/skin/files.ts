// Skin project files on disk (host side, no vscode): save/open the project JSON and write an export.
// Exports go into a folder next to the project, named after it, and never over a file the vehicle uses.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  exportFileNames,
  imageFiles,
  IMAGES_DIR,
  nameFromFile,
  parseSkinDoc,
  parseSkinHistory,
  safeImageName,
  serializeSkinDoc,
  serializeSkinHistory,
  SKIN_MAPS,
  type SkinDoc,
  type SkinHistory,
  type SkinExportMap,
} from './project';

/**
 * Write a file whole or not at all: into a temporary file next to it, then renamed over it, so a crash or a full
 * disk mid-write leaves the old file (autosave writes often). Where the rename is refused (the file held open
 * elsewhere on Windows), it is written in place.
 */
export async function writeFileSafely(file: string, data: string | Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data);
  try {
    await fs.rename(tmp, file);
  } catch {
    await fs.rm(tmp, { force: true });
    await fs.writeFile(file, data);
  }
}

/** Write the project file; the project takes the file's name. Returns the document as written. */
export async function writeProject(file: string, doc: SkinDoc): Promise<SkinDoc> {
  const saved: SkinDoc = { ...doc, name: nameFromFile(file) };
  await writeFileSafely(file, serializeSkinDoc(saved));
  return saved;
}

/** The undo history of a project: `<dir>/<name>/history.json`, next to its images and exports. */
export function historyFile(projectFile: string): string {
  return path.join(exportDir(projectFile), 'history.json');
}

/** Save the newest undo / redo steps next to the project (so undo still works after closing or a crash). */
export async function writeHistory(projectFile: string, h: SkinHistory): Promise<void> {
  await writeFileSafely(historyFile(projectFile), serializeSkinHistory(h));
}

/** The saved undo history of a project (empty if there is none, or it doesn't fit the project). */
export async function readHistory(projectFile: string, doc: SkinDoc): Promise<SkinHistory> {
  try {
    return parseSkinHistory(await fs.readFile(historyFile(projectFile), 'utf8'), doc);
  } catch {
    return { undo: [], redo: [] };
  }
}

/** Read and check a project file; the project takes the file's name. */
export async function readProject(file: string): Promise<{ doc: SkinDoc } | { error: string }> {
  const r = parseSkinDoc(await fs.readFile(file, 'utf8'));
  return 'doc' in r ? { doc: { ...r.doc, name: nameFromFile(file) } } : r;
}

/** `<dir>/<name>.skin.json` -> `<dir>/<name>/` */
export function exportDir(projectFile: string): string {
  return path.join(path.dirname(projectFile), nameFromFile(projectFile));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The picture format from its first bytes (what the webview can decode), or undefined. */
export function imageKind(bytes: Uint8Array): 'png' | 'jpeg' | 'webp' | undefined {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WEBP') return 'webp';
  return undefined;
}

/** Biggest picture file the editor takes in. */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The project's image store (host side): picture bytes by file name, for the images placed or opened in the
 * current project. A picture keeps its file name unless another picture already has it (then `name_2.png`, ...);
 * the same picture placed twice is stored once.
 */
export class ImageStore {
  private readonly files = new Map<string, Uint8Array>();

  clear(): void {
    this.files.clear();
  }

  get(file: string): Uint8Array | undefined {
    return this.files.get(file);
  }

  /** Take in a picture picked by the user; returns its file name in the project, or why it can't be used. */
  add(fileName: string, bytes: Uint8Array): { file: string } | { error: string } {
    if (bytes.length > MAX_IMAGE_BYTES) return { error: `${fileName} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
    const kind = imageKind(bytes);
    if (!kind) return { error: `${fileName} is not a PNG, JPEG or WebP picture` };
    const safe = safeImageName(fileName) ?? `image.${kind === 'jpeg' ? 'jpg' : kind}`;
    const dot = safe.lastIndexOf('.');
    for (let n = 1; ; n++) {
      const file = n === 1 ? safe : `${safe.slice(0, dot)}_${n}${safe.slice(dot)}`;
      const had = this.files.get(file);
      if (had && !sameBytes(had, bytes)) continue;
      this.files.set(file, bytes);
      return { file };
    }
  }

  /**
   * Write the pictures a document uses into `<project dir>/<name>/images/`. A picture not in the store but
   * already in that folder is left as it is. Returns the files written and the ones it has no picture for.
   */
  async writeFor(projectFile: string, doc: SkinDoc): Promise<{ written: string[]; missing: string[] }> {
    const dir = path.join(exportDir(projectFile), IMAGES_DIR);
    const written: string[] = [];
    const missing: string[] = [];
    for (const f of imageFiles(doc)) {
      const bytes = this.files.get(f);
      const target = path.join(dir, f);
      if (bytes) {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(target, bytes);
        written.push(target);
      } else if (!(await exists(target))) missing.push(f);
    }
    return { written, missing };
  }

  /** Load the pictures an opened document uses from its images folder (replacing the store). */
  async readFor(projectFile: string, doc: SkinDoc): Promise<{ images: Array<{ file: string; bytes: Uint8Array }>; missing: string[] }> {
    this.clear();
    const dir = path.join(exportDir(projectFile), IMAGES_DIR);
    const images: Array<{ file: string; bytes: Uint8Array }> = [];
    const missing: string[] = [];
    for (const f of imageFiles(doc)) {
      try {
        const bytes = new Uint8Array(await fs.readFile(path.join(dir, f)));
        this.files.set(f, bytes);
        images.push({ file: f, bytes });
      } catch {
        missing.push(f);
      }
    }
    return { images, missing };
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/** Width and height from a PNG's IHDR, or undefined if the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/**
 * Write one export: each map as `<name>[_metallic|_roughness].png` (and `<name>_normal.normal.png` with relief) in the
 * project's export folder.
 * `isProtected(file)` says whether a target is a file the vehicle uses now (the current skin): then nothing is written.
 */
/** The folder rendered pictures go into: <project dir>/<name>/renders/. */
export const RENDERS_DIR = 'renders';

/**
 * Write rendered pictures (flat skin, car views) into <project dir>/<name>/renders/, replacing earlier ones of the
 * same name. Names must be plain PNG file names; every file must be a PNG.
 */
export async function writeRenders(projectFile: string, files: Array<{ name: string; bytes: Uint8Array }>): Promise<string[]> {
  const dir = path.join(exportDir(projectFile), RENDERS_DIR);
  const targets = files.map((f) => {
    if (!/^[A-Za-z0-9_.-]+\.png$/.test(f.name)) throw new Error(`"${f.name}" is not a plain PNG file name`);
    if (!pngSize(f.bytes)) throw new Error(`${f.name} is not a PNG`);
    return { file: path.join(dir, f.name), bytes: f.bytes };
  });
  await fs.mkdir(dir, { recursive: true });
  for (const t of targets) await fs.writeFile(t.file, t.bytes);
  return targets.map((t) => t.file);
}

export async function writeExport(
  projectFile: string,
  doc: SkinDoc,
  files: Array<{ map: SkinExportMap; bytes: Uint8Array }>,
  isProtected: (file: string) => boolean,
): Promise<string[]> {
  const dir = exportDir(projectFile);
  const names = exportFileNames(nameFromFile(projectFile));
  // the normal map only when the skin has relief (an old one is left as it is)
  const maps: SkinExportMap[] = [...SKIN_MAPS, ...(files.some((f) => f.map === 'normal') ? (['normal'] as const) : [])];
  const targets = maps.map((map) => {
    const f = files.find((x) => x.map === map);
    if (!f) throw new Error(`export is missing the ${map} map`);
    const sz = pngSize(f.bytes);
    if (!sz) throw new Error(`the ${map} map is not a PNG`);
    if (sz.width !== doc.width || sz.height !== doc.height) throw new Error(`the ${map} map is ${sz.width}×${sz.height}, expected ${doc.width}×${doc.height}`);
    return { file: path.join(dir, names[map]), bytes: f.bytes };
  });
  const hit = targets.find((t) => isProtected(t.file));
  if (hit) throw new Error(`${hit.file} is a texture this vehicle uses now; exports never overwrite the current skin`);
  await fs.mkdir(dir, { recursive: true });
  for (const t of targets) await fs.writeFile(t.file, t.bytes);
  return targets.map((t) => t.file);
}
