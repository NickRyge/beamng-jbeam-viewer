// Font files for text layers: read a TrueType / OpenType font (or a .ttc collection) just far enough to list its
// faces (family, style, weight, width, italic; each named instance of a variable font is a face of its own), and
// cut one face out of a collection so a browser can load it. Reads only the tables it needs, through `read`, so a
// whole font folder is scanned without loading every file. No vscode or DOM imports.

/** One face of a font file, as the font picker lists it. */
export interface FontFaceInfo {
  /** typographic family (name ID 16, else 1), e.g. "Bahnschrift" */
  family: string;
  /** typographic style (name ID 17, else 2; a variable font's instance name), e.g. "Bold Condensed" */
  style: string;
  /** 1..1000 (OS/2 usWeightClass, or the instance's wght) */
  weight: number;
  /** percent of normal width, 50..200 (OS/2 usWidthClass, or the instance's wdth) */
  width: number;
  italic: boolean;
  /** face index in a collection (0 for a single font) */
  index: number;
  /** a variable font: the axis ranges the face is drawn from (the browser picks the instance from weight/width) */
  variable?: { weight?: [number, number]; width?: [number, number] };
}

/** A face in the list the host sends the webview (`id`: ask for its bytes with it; the file stays on the host). */
export interface FontListEntry extends Omit<FontFaceInfo, 'index'> {
  id: number;
}

/** Reads `length` bytes at `offset` (fewer at the end of the file). */
export type FontRead = (offset: number, length: number) => Uint8Array;

const WIDTH_CLASS = [50, 62.5, 75, 87.5, 100, 112.5, 125, 150, 200];
const tag = (b: Uint8Array, o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

interface TableRec {
  offset: number;
  length: number;
}

function tableDir(read: FontRead, at: number): Map<string, TableRec> | undefined {
  const head = read(at, 12);
  if (head.length < 12) return undefined;
  const ver = view(head).getUint32(0);
  // 0x00010000 TrueType, 'OTTO' CFF, 'true' old Apple TrueType
  if (ver !== 0x00010000 && ver !== 0x4f54544f && ver !== 0x74727565) return undefined;
  const n = view(head).getUint16(4);
  const recs = read(at + 12, n * 16);
  if (recs.length < n * 16) return undefined;
  const dv = view(recs);
  const out = new Map<string, TableRec>();
  for (let i = 0; i < n; i++) out.set(tag(recs, i * 16), { offset: dv.getUint32(i * 16 + 8), length: dv.getUint32(i * 16 + 12) });
  return out;
}

/** Offsets of the fonts in the file: one for a single font, several for a collection; empty if it isn't a font. */
function faceOffsets(read: FontRead): number[] {
  const h = read(0, 12);
  if (h.length < 12) return [];
  if (tag(h, 0) !== 'ttcf') return [0];
  const n = view(h).getUint32(8);
  if (n < 1 || n > 1000) return [];
  const offs = read(12, n * 4);
  return Array.from({ length: n }, (_, i) => view(offs).getUint32(i * 4));
}

/** The name table's strings by name ID (English Windows names first, then any Windows, Unicode or Mac name). */
function names(read: FontRead, t: TableRec | undefined): Map<number, string> {
  const out = new Map<number, string>();
  if (!t) return out;
  const b = read(t.offset, t.length);
  if (b.length < 6) return out;
  const dv = view(b);
  const count = dv.getUint16(2);
  const strings = dv.getUint16(4);
  const rank = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (r + 12 > b.length) break;
    const platform = dv.getUint16(r);
    const encoding = dv.getUint16(r + 2);
    const lang = dv.getUint16(r + 4);
    const id = dv.getUint16(r + 6);
    const len = dv.getUint16(r + 8);
    const off = strings + dv.getUint16(r + 10);
    if (off + len > b.length) continue;
    let score: number;
    let text: string;
    if (platform === 3 && (encoding === 1 || encoding === 10 || encoding === 0)) {
      score = lang === 0x409 ? 4 : 3;
      text = utf16be(b.subarray(off, off + len));
    } else if (platform === 0) {
      score = 2;
      text = utf16be(b.subarray(off, off + len));
    } else if (platform === 1 && encoding === 0) {
      score = lang === 0 ? 1 : 0;
      text = String.fromCharCode(...b.subarray(off, off + len));
    } else continue;
    text = text.replace(/\0/g, '').trim();
    if (!text || (rank.get(id) ?? -1) >= score) continue;
    rank.set(id, score);
    out.set(id, text);
  }
  return out;
}

function utf16be(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i]! << 8) | b[i + 1]!);
  return s;
}

const fixed = (dv: DataView, o: number) => dv.getInt32(o) / 65536;

/** Every face of a font file (empty if it isn't a TrueType / OpenType font or collection). */
export function readFontFaces(read: FontRead): FontFaceInfo[] {
  const out: FontFaceInfo[] = [];
  faceOffsets(read).forEach((at, index) => {
    const dir = tableDir(read, at);
    if (!dir) return;
    const nm = names(read, dir.get('name'));
    const family = nm.get(16) ?? nm.get(1);
    if (!family || family.startsWith('@')) return; // "@Font": the vertical-writing copy of a CJK font
    const style = nm.get(17) ?? nm.get(2) ?? 'Regular';
    let weight = /bold/i.test(style) ? 700 : 400;
    let width = 100;
    let italic = /italic|oblique/i.test(style);
    const os2 = dir.get('OS/2');
    if (os2 && os2.length >= 64) {
      const dv = view(read(os2.offset, 64));
      weight = dv.getUint16(4) || weight;
      width = WIDTH_CLASS[dv.getUint16(6) - 1] ?? 100;
      italic = (dv.getUint16(62) & 0x201) !== 0 || italic; // ITALIC or OBLIQUE
    } else {
      const head = dir.get('head');
      if (head && head.length >= 46) italic = (view(read(head.offset, 46)).getUint16(44) & 2) !== 0 || italic;
    }
    const fvar = dir.get('fvar');
    if (fvar) {
      const b = read(fvar.offset, fvar.length);
      const dv = view(b);
      const axesAt = dv.getUint16(4);
      const axisCount = dv.getUint16(8);
      const axisSize = dv.getUint16(10);
      const instCount = dv.getUint16(12);
      const instSize = dv.getUint16(14);
      const axes: Array<{ tag: string; min: number; max: number }> = [];
      for (let i = 0; i < axisCount; i++) {
        const a = axesAt + i * axisSize;
        if (a + 20 > b.length) break;
        axes.push({ tag: tag(b, a), min: fixed(dv, a + 4), max: fixed(dv, a + 12) });
      }
      const range = (t: string): [number, number] | undefined => {
        const a = axes.find((x) => x.tag === t);
        return a ? [a.min, a.max] : undefined;
      };
      const variable = { ...(range('wght') ? { weight: range('wght') } : {}), ...(range('wdth') ? { width: range('wdth') } : {}) };
      const instAt = axesAt + axisCount * axisSize;
      const seen = new Set<string>();
      for (let i = 0; i < instCount; i++) {
        const r = instAt + i * instSize;
        if (r + 4 + axisCount * 4 > b.length) break;
        const name = nm.get(dv.getUint16(r));
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const at = (t: string) => {
          const k = axes.findIndex((x) => x.tag === t);
          return k < 0 ? undefined : fixed(dv, r + 4 + k * 4);
        };
        const ital = at('ital');
        out.push({
          family,
          style: name,
          weight: Math.round(at('wght') ?? weight),
          width: at('wdth') ?? width,
          italic: ital !== undefined ? ital >= 0.5 : /italic|oblique/i.test(name) || italic,
          index,
          variable,
        });
      }
      if (seen.size) return;
    }
    out.push({ family, style, weight, width, italic, index });
  });
  return out;
}

/** A font file's bytes -> its faces. */
export function fontFacesOf(bytes: Uint8Array): FontFaceInfo[] {
  return readFontFaces((o, n) => bytes.subarray(o, Math.min(bytes.length, o + n)));
}

/**
 * One face of a font file as a font of its own (browsers load the first font of a collection only).
 * A single font comes back as it is.
 */
export function extractFace(bytes: Uint8Array, index: number): Uint8Array {
  const read: FontRead = (o, n) => bytes.subarray(o, Math.min(bytes.length, o + n));
  const offs = faceOffsets(read);
  if (tag(bytes, 0) !== 'ttcf') return bytes;
  const at = offs[index];
  if (at === undefined) throw new Error(`no face ${index} in this collection (${offs.length} faces)`);
  const src = view(bytes);
  const n = src.getUint16(at + 4);
  let size = 12 + n * 16;
  const recs = Array.from({ length: n }, (_, i) => {
    const r = at + 12 + i * 16;
    const rec = { tag: src.getUint32(r), sum: src.getUint32(r + 4), offset: src.getUint32(r + 8), length: src.getUint32(r + 12), to: 0 };
    rec.to = size;
    size += (rec.length + 3) & ~3;
    return rec;
  });
  const out = new Uint8Array(size);
  const dv = view(out);
  out.set(bytes.subarray(at, at + 12), 0);
  recs.forEach((r, i) => {
    const o = 12 + i * 16;
    dv.setUint32(o, r.tag);
    dv.setUint32(o + 4, r.sum);
    dv.setUint32(o + 8, r.to);
    dv.setUint32(o + 12, r.length);
    out.set(bytes.subarray(r.offset, r.offset + r.length), r.to);
  });
  return out;
}

/** The face that best stands in for a family + style: the same style, else the nearest weight / width / italic. */
export function matchFace<T extends Pick<FontFaceInfo, 'family' | 'style' | 'weight' | 'width' | 'italic'>>(faces: readonly T[], family: string, style: string): T | undefined {
  const fam = faces.filter((f) => f.family.toLowerCase() === family.toLowerCase());
  if (!fam.length) return undefined;
  const exact = fam.find((f) => f.style.toLowerCase() === style.toLowerCase());
  if (exact) return exact;
  const want = { weight: /black|heavy/i.test(style) ? 900 : /semi ?bold|demi/i.test(style) ? 600 : /bold/i.test(style) ? 700 : /medium/i.test(style) ? 500 : /light/i.test(style) ? 300 : 400, italic: /italic|oblique/i.test(style), width: /condensed|narrow/i.test(style) ? 75 : 100 };
  const cost = (f: T) => Math.abs(f.weight - want.weight) + (f.italic !== want.italic ? 1000 : 0) + Math.abs(f.width - want.width) * 16;
  return [...fam].sort((a, b) => cost(a) - cost(b))[0];
}
