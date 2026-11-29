// Skin project files on disk (host side, no vscode): save/open the project JSON and write an export.
// Exports go into a folder next to the project, named after it, and never over a file the vehicle uses.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exportFileNames, nameFromFile, parseSkinDoc, serializeSkinDoc, SKIN_MAPS, type SkinDoc, type SkinMap } from './project';

/** Write the project file; the project takes the file's name. Returns the document as written. */
export async function writeProject(file: string, doc: SkinDoc): Promise<SkinDoc> {
  const saved: SkinDoc = { ...doc, name: nameFromFile(file) };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, serializeSkinDoc(saved), 'utf8');
  return saved;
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

/** Width and height from a PNG's IHDR, or undefined if the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/**
 * Write one export: each map as `<name>[_metallic|_roughness].png` in the project's export folder.
 * `isProtected(file)` says whether a target is a file the vehicle uses now (the current skin): then nothing is written.
 */
export async function writeExport(
  projectFile: string,
  doc: SkinDoc,
  files: Array<{ map: SkinMap; bytes: Uint8Array }>,
  isProtected: (file: string) => boolean,
): Promise<string[]> {
  const dir = exportDir(projectFile);
  const names = exportFileNames(nameFromFile(projectFile));
  const targets = SKIN_MAPS.map((map) => {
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
