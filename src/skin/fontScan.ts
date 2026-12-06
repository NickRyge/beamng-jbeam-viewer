// The fonts installed on this computer, for text layers: every TrueType / OpenType font in the system and user font
// folders, read with readFontFaces (only the tables it needs). Host side (Node fs); no vscode imports.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractFace, readFontFaces, type FontFaceInfo } from './fonts';

/** A face and the file it comes from. */
export interface InstalledFace extends FontFaceInfo {
  file: string;
}

const FONT_EXT = /\.(ttf|otf|ttc|otc)$/i;

/** The folders fonts are installed in on this platform (system and user). */
export function fontDirs(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const home = os.homedir();
  if (platform === 'win32') {
    return [path.join(env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows', 'Fonts'), ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')] : [])];
  }
  if (platform === 'darwin') return ['/System/Library/Fonts', '/Library/Fonts', path.join(home, 'Library', 'Fonts')];
  return ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.local', 'share', 'fonts'), path.join(home, '.fonts')];
}

function fontFiles(dir: string, out: string[], depth = 0): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // a folder that isn't there (no user fonts) is fine
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth < 4) fontFiles(p, out, depth + 1);
    else if (e.isFile() && FONT_EXT.test(e.name)) out.push(p);
  }
}

/** The faces of one font file (empty if it can't be read). */
export function facesOfFile(file: string): FontFaceInfo[] {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const f = fd;
    return readFontFaces((offset, length) => {
      const b = Buffer.alloc(length);
      const n = fs.readSync(f, b, 0, length, offset);
      return new Uint8Array(b.buffer, b.byteOffset, n);
    });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Every installed face, sorted by family then weight / width / italic. The same family + style is listed once. */
export function scanFonts(dirs: string[] = fontDirs()): InstalledFace[] {
  const files: string[] = [];
  for (const d of dirs) fontFiles(d, files);
  const seen = new Set<string>();
  const out: InstalledFace[] = [];
  for (const file of files) {
    for (const f of facesOfFile(file)) {
      const key = `${f.family}\u0000${f.style}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...f, file });
    }
  }
  return out.sort((a, b) => a.family.localeCompare(b.family) || Number(a.italic) - Number(b.italic) || a.width - b.width || a.weight - b.weight || a.style.localeCompare(b.style));
}

/** The bytes a browser can load for one face (the face cut out of a collection). */
export function faceBytes(face: Pick<InstalledFace, 'file' | 'index'>): Uint8Array {
  const b = fs.readFileSync(face.file);
  return extractFace(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), face.index);
}
