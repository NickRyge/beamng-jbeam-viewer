import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFace, fontFacesOf, matchFace, type FontFaceInfo } from '../src/skin/fonts';
import { fontDirs, scanFonts } from '../src/skin/fontScan';
import { mirrorLayer, type MirrorPlace } from '../src/skin/mirror';
import { fontsUsed, parseSkinDoc, serializeSkinDoc, textName, type SkinDoc, type SkinText } from '../src/skin/project';
import { copyStyle, pasteStyle } from '../src/skin/style';
import { flipLayer, resizeBox, setPlacement } from '../src/skin/transform';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#ffffff', metallic: 0.1, roughness: 0.5 });
const text = (id: string, over: Partial<SkinText> = {}): SkinText => ({
  id,
  name: 'POLITI',
  visible: true,
  locked: false,
  opacity: 1,
  type: 'text',
  text: 'POLITI',
  font: { family: 'Bahnschrift', style: 'Bold Condensed' },
  size: 0.05,
  tracking: 40,
  leading: 1.2,
  scaleX: 1,
  align: 'center',
  box: { x: 0.25, y: 0.5, w: 0.1, h: 0.05 },
  rotation: 0,
  material: mat(),
  ...over,
});
const docOf = (layers: SkinDoc['layers']): SkinDoc => ({ version: 1, name: 't', vehicle: 'car', width: W, height: H, background: mat(), layers });

// a font file of this computer, if it has the usual ones (the reader is checked on real files, never on made-up bytes)
const winFonts = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts');
const has = (f: string) => fs.existsSync(path.join(winFonts, f));

describe('text layers: project file', () => {
  it('a text keeps everything through save and open', () => {
    const doc = docOf([text('l1', { outline: { color: '#0b1e5b', width: 0.002 }, flip: true, align: 'left', text: 'POLITI\n112' })]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
  });

  it('bad text layers are refused, not guessed', () => {
    const bad = (patch: Record<string, unknown>) => {
      const o = JSON.parse(serializeSkinDoc(docOf([text('l1')]))) as { layers: Array<Record<string, unknown>> };
      Object.assign(o.layers[0]!, patch);
      return parseSkinDoc(JSON.stringify(o));
    };
    expect(bad({ font: { family: 'Arial' } })).toMatchObject({ error: expect.stringContaining('font') });
    expect(bad({ size: 0 })).toMatchObject({ error: expect.stringContaining('size') });
    expect(bad({ text: 3 })).toMatchObject({ error: expect.stringContaining('text') });
    expect(bad({ outline: { color: 'red', width: 1 } })).toMatchObject({ error: expect.stringContaining('outline') });
    // optional settings fall back to the defaults
    const ok = bad({ tracking: undefined, leading: undefined, scaleX: undefined, align: 'sideways' });
    expect(ok).toMatchObject({ doc: { layers: [{ tracking: 0, leading: 1.2, scaleX: 1, align: 'center' }] } });
  });

  it('a text layer is named after its first line; the fonts a project uses are listed once', () => {
    expect(textName('\n  POLITI \n112')).toBe('POLITI');
    expect(textName('   ')).toBe('Text');
    expect(textName('x'.repeat(60))).toHaveLength(40);
    const doc = docOf([text('a'), text('b'), text('c', { font: { family: 'Arial', style: 'Black' } })]);
    expect(fontsUsed(doc)).toEqual([
      { family: 'Bahnschrift', style: 'Bold Condensed' },
      { family: 'Arial', style: 'Black' },
    ]);
  });

  it('copy / paste style carries the type settings onto texts only', () => {
    const src = text('a', { font: { family: 'Arial', style: 'Black' }, size: 0.08, tracking: 100, outline: { color: '#000000', width: 0.003 } });
    const s = copyStyle(src, W, H);
    const dst = text('b');
    pasteStyle(dst, s, W, H);
    expect(dst).toMatchObject({ font: { family: 'Arial', style: 'Black' }, size: 0.08, tracking: 100, outline: { color: '#000000', width: 0.003 }, text: 'POLITI' });
    // a style without an outline takes it off
    pasteStyle(dst, copyStyle(text('c'), W, H), W, H);
    expect(dst.outline).toBeUndefined();
  });

  it('resizing the box of a text sets its letters: a corner its size, a side its width (so the measured box comes out the same)', () => {
    // box 200 × 50 px at (500, 500); drag the bottom-right corner (proportions kept) to (800, 575): twice the size
    const t = text('a', { box: { x: 0.25, y: 0.5, w: 0.1, h: 0.05 } });
    resizeBox(t, 1, 1, [800, 575], true, W, H);
    expect(t.box.w).toBeCloseTo(0.2);
    expect(t.box.h).toBeCloseTo(0.1);
    expect(t.size).toBeCloseTo(0.1);
    expect(t.scaleX).toBeCloseTo(1);
    // the right side only: wider letters, same size
    const u = text('b');
    resizeBox(u, 1, 0, [700, 500], false, W, H);
    expect(u.size).toBeCloseTo(0.05);
    expect(u.scaleX).toBeCloseTo(1.5);
    // Placement H: the size follows, the width stays (the letters get narrower in proportion)
    const v = text('c');
    setPlacement(v, 'h', 100, W, H);
    expect(v.size).toBeCloseTo(0.1);
    expect(v.scaleX).toBeCloseTo(0.5);
  });

  it('flip mirrors a text like a picture; a mirror through the car grows its letters with its box', () => {
    const t = text('a');
    flipLayer(t, 'h', [W / 2, H / 2], W, H);
    expect(t.flip).toBe(true);
    expect(t.box.x).toBeCloseTo(0.75);
    // a mirror that also doubles the size: the box and the font size both double, and it still reads forwards
    const place: MirrorPlace = () => ({ M: [[-2, 0], [0, 2]], t: [W, 0], part: 'door_FR', from: 'door_FL', rms: 0 });
    const m = mirrorLayer(text('b'), place, W, H, () => 'm1') as SkinText;
    expect(m.size).toBeCloseTo(0.1);
    expect(m.box.w).toBeCloseTo(0.2);
    expect(m.flip).toBeUndefined();
  });
});

describe('text layers: fonts of this computer', () => {
  it('the nearest face stands in for a style the family lacks', () => {
    const f = (style: string, weight: number, width = 100, italic = false): FontFaceInfo => ({ family: 'Fam', style, weight, width, italic, index: 0 });
    const faces = [f('Regular', 400), f('Bold', 700), f('Bold Italic', 700, 100, true), f('Condensed', 400, 75), f('Black', 900)];
    expect(matchFace(faces, 'fam', 'bold')?.style).toBe('Bold');
    expect(matchFace(faces, 'Fam', 'Semibold')?.style).toBe('Bold');
    expect(matchFace(faces, 'Fam', 'Heavy Italic')?.style).toBe('Bold Italic');
    expect(matchFace(faces, 'Fam', 'Bold Condensed')?.style).toBe('Condensed');
    expect(matchFace(faces, 'Other', 'Regular')).toBeUndefined();
  });

  it.runIf(has('arial.ttf'))('reads a TrueType font: family, style, weight, italic', () => {
    expect(fontFacesOf(fs.readFileSync(path.join(winFonts, 'arial.ttf')))).toEqual([{ family: 'Arial', style: 'Regular', weight: 400, width: 100, italic: false, index: 0 }]);
    if (has('arialbi.ttf')) expect(fontFacesOf(fs.readFileSync(path.join(winFonts, 'arialbi.ttf')))[0]).toMatchObject({ family: 'Arial', style: 'Bold Italic', weight: 700, italic: true });
  });

  it.runIf(has('bahnschrift.ttf'))('lists each named style of a variable font with its weight and width', () => {
    const faces = fontFacesOf(fs.readFileSync(path.join(winFonts, 'bahnschrift.ttf')));
    expect(faces.length).toBeGreaterThanOrEqual(10);
    expect(faces.find((f) => f.style === 'Bold Condensed')).toMatchObject({ family: 'Bahnschrift', weight: 700, width: 75, variable: { weight: [300, 700], width: [75, 100] } });
    expect(faces.find((f) => f.style === 'Light')).toMatchObject({ weight: 300, width: 100 });
  });

  it.runIf(has('cambria.ttc'))('cuts one face out of a collection as a font of its own', () => {
    const bytes = new Uint8Array(fs.readFileSync(path.join(winFonts, 'cambria.ttc')));
    const faces = fontFacesOf(bytes);
    expect(faces.map((f) => f.family)).toEqual(expect.arrayContaining(['Cambria', 'Cambria Math']));
    const math = faces.find((f) => f.family === 'Cambria Math')!;
    const one = extractFace(bytes, math.index);
    expect(String.fromCharCode(...one.subarray(0, 4))).not.toBe('ttcf');
    expect(fontFacesOf(one)).toEqual([{ ...math, index: 0 }]);
  });

  it.runIf(process.platform === 'win32' && has('arial.ttf'))('scans the system and user font folders (each family + style once)', () => {
    expect(fontDirs()[0]!.toLowerCase()).toBe(winFonts.toLowerCase());
    const all = scanFonts();
    expect(all.some((f) => f.family === 'Arial' && f.style === 'Regular')).toBe(true);
    const keys = all.map((f) => `${f.family}|${f.style}`.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a file that is not a font has no faces', () => {
    expect(fontFacesOf(new TextEncoder().encode('not a font at all, just text'))).toEqual([]);
    expect(fontFacesOf(new Uint8Array(0))).toEqual([]);
  });
});
