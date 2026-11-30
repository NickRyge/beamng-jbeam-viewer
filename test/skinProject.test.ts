import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exportDir, pngSize, readProject, writeExport, writeProject } from '../src/skin/files';
import {
  ancestors,
  blankSkin,
  effectiveFlags,
  exportFileNames,
  groupLayers,
  idMaker,
  moveLayers,
  nameFromFile,
  outermost,
  parseSkinDoc,
  safeName,
  serializeSkinDoc,
  ungroupLayers,
  type SkinDoc,
  type SkinLayer,
} from '../src/skin/project';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skin-project-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A minimal PNG header (signature + IHDR size); enough for the size check. */
function fakePng(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

describe('skin project document', () => {
  it('blank skin follows the aspect; names are file-safe', () => {
    expect(blankSkin('etk800', 2)).toMatchObject({ version: 1, vehicle: 'etk800', width: 4096, height: 2048 });
    expect(blankSkin('pickup', 1).height).toBe(4096);
    expect(safeName(' politi patrol / v2 ')).toBe('politi_patrol_v2');
    expect(safeName('...')).toBe('new_skin');
    expect(nameFromFile('C:\\mods\\x\\skins\\Politi.skin.json')).toBe('Politi');
    expect(nameFromFile('/a/b/other.json')).toBe('other');
    expect(exportFileNames('politi')).toEqual({ color: 'politi.png', metallic: 'politi_metallic.png', roughness: 'politi_roughness.png' });
  });

  it('round-trips through JSON and reports what is wrong instead of guessing', () => {
    const doc = { ...blankSkin('etk800'), background: { color: '#e8eef0', metallic: 0.08, roughness: 0.08 } };
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    expect(parseSkinDoc('{')).toMatchObject({ error: expect.stringContaining('not valid JSON') });
    expect(parseSkinDoc('[]')).toEqual({ error: 'expected a JSON object' });
    expect(parseSkinDoc(JSON.stringify({ ...doc, version: 2 }))).toMatchObject({ error: expect.stringContaining('unsupported version 2') });
    expect(parseSkinDoc(JSON.stringify({ ...doc, width: 0 }))).toMatchObject({ error: expect.stringContaining('width/height') });
    expect(parseSkinDoc(JSON.stringify({ ...doc, background: { ...doc.background, color: 'red' } }))).toEqual({ error: 'background.color: expected #rrggbb' });
    expect(parseSkinDoc(JSON.stringify({ ...doc, background: { ...doc.background, roughness: 2 } }))).toEqual({ error: 'background.roughness: expected a number 0..1' });
    // colours are stored lower case; unknown keys are dropped
    const r = parseSkinDoc(JSON.stringify({ ...doc, extra: 1, background: { ...doc.background, color: '#E8EEF0' } }));
    expect(r).toEqual({ doc });
  });
});

describe('skin layers', () => {
  const mat = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  const doc: SkinDoc = {
    ...blankSkin('etk800'),
    layers: [
      { id: 'l1', name: 'Navy', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0.3, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.05 }, material: mat },
      {
        id: 'l2',
        name: 'Ticks',
        visible: false,
        locked: true,
        opacity: 0.5,
        type: 'group',
        open: true,
        children: [{ id: 'l3', name: 'Tick', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'line', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1]], width: 0.004, material: mat }],
      },
    ],
  };

  it('round-trips shapes and groups; reports bad layers', () => {
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = (layer: unknown) => parseSkinDoc(JSON.stringify({ ...doc, layers: [layer] }));
    const rect = doc.layers[0]!;
    expect(bad({ ...rect, kind: 'star' })).toMatchObject({ error: 'layers[0].kind: expected rect, ellipse, polygon or line' });
    expect(bad({ ...rect, box: { x: 0, y: 0, w: -1, h: 1 } })).toMatchObject({ error: expect.stringContaining('layers[0].box') });
    expect(bad({ ...rect, kind: 'polygon', box: undefined, points: [[0, 0], [1, 1]] })).toMatchObject({ error: 'layers[0].points: expected at least 3 [u, v] points' });
    expect(bad({ ...rect, type: 'thing' })).toMatchObject({ error: 'layers[0].type: expected "shape" or "group"' });
    expect(parseSkinDoc(JSON.stringify({ ...doc, layers: [rect, { ...rect }] }))).toMatchObject({ error: 'layers[1].id: "l1" is used twice' });
    // older files without layers open with none
    const { layers: _l, ...noLayers } = doc;
    expect(parseSkinDoc(JSON.stringify(noLayers))).toMatchObject({ doc: { layers: [] } });
  });

  it('hands out unused ids; groups pass hidden/locked down', () => {
    const next = idMaker(doc);
    expect([next(), next()]).toEqual(['l4', 'l5']);
    expect(effectiveFlags(doc, 'l1')).toEqual({ visible: true, locked: false });
    expect(effectiveFlags(doc, 'l3')).toEqual({ visible: false, locked: true });
    expect(effectiveFlags(doc, 'nope')).toEqual({ visible: false, locked: true });
  });
});

describe('skin layer tree edits (S2c)', () => {
  const mat = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  const r = (id: string, opacity = 1): SkinLayer => ({ id, name: id, visible: true, locked: false, opacity, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, material: mat });
  const g = (id: string, children: SkinLayer[], extra: Partial<SkinLayer> = {}): SkinLayer => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'group', open: true, children, ...extra }) as SkinLayer;
  // draw order: a, G(b, c), d  (d on top)
  const make = (): SkinDoc => ({ ...blankSkin('etk800'), layers: [r('a'), g('G', [r('b'), r('c')]), r('d')] });
  /** the tree as nested id lists, draw order */
  const shape = (ls: SkinLayer[]): unknown[] => ls.map((l) => (l.type === 'group' ? { [l.id]: shape(l.children) } : l.id));

  it('finds ancestors and keeps only outermost ids, in draw order', () => {
    const doc = make();
    expect(ancestors(doc, 'c')!.map((x) => x.id)).toEqual(['G']);
    expect(ancestors(doc, 'a')).toEqual([]);
    expect(ancestors(doc, 'zz')).toBeUndefined();
    expect(outermost(doc, ['d', 'c', 'G', 'zz', 'a'])).toEqual(['a', 'G', 'd']);
  });

  it('groups layers in place of the topmost one, keeping their order, across lists', () => {
    let doc = make();
    expect(groupLayers(doc, ['d', 'a'], 'N')).toBe('N');
    expect(shape(doc.layers)).toEqual([{ G: ['b', 'c'] }, { N: ['a', 'd'] }]);
    expect(doc.layers[1]).toMatchObject({ name: 'Group N', visible: true, opacity: 1, open: true });
    // a child of G with a top-level layer: the group lands where the topmost (d) was
    doc = make();
    groupLayers(doc, ['c', 'a', 'd'], 'N', 'Mine');
    expect(shape(doc.layers)).toEqual([{ G: ['b'] }, { N: ['a', 'c', 'd'] }]);
    // inside a group: stays inside
    doc = make();
    groupLayers(doc, ['b', 'c'], 'N');
    expect(shape(doc.layers)).toEqual(['a', { G: [{ N: ['b', 'c'] }] }, 'd']);
    expect(groupLayers(doc, ['nope'], 'X')).toBeUndefined();
  });

  it('ungroups in place, passing opacity, hidden and locked down', () => {
    const doc: SkinDoc = { ...blankSkin('etk800'), layers: [r('a'), g('G', [r('b', 0.5), r('c')], { opacity: 0.5, visible: false, locked: true }), r('d')] };
    expect(ungroupLayers(doc, ['G', 'd'])).toEqual(['b', 'c', 'd']);
    expect(shape(doc.layers)).toEqual(['a', 'b', 'c', 'd']);
    expect(doc.layers.slice(1, 3).map((l) => [l.opacity, l.visible, l.locked])).toEqual([
      [0.25, false, true],
      [0.5, false, true],
    ]);
  });

  it('moves layers above / below / into, keeping their order; refuses moves into themselves', () => {
    let doc = make();
    expect(moveLayers(doc, ['a'], 'd', 'above')).toBe(true);
    expect(shape(doc.layers)).toEqual([{ G: ['b', 'c'] }, 'd', 'a']);
    doc = make();
    expect(moveLayers(doc, ['d', 'a'], 'b', 'below')).toBe(true);
    expect(shape(doc.layers)).toEqual([{ G: ['a', 'd', 'b', 'c'] }]);
    doc = make();
    (doc.layers[1] as { open: boolean }).open = false;
    expect(moveLayers(doc, ['a'], 'G', 'into')).toBe(true);
    expect(shape(doc.layers)).toEqual([{ G: ['b', 'c', 'a'] }, 'd']);
    expect((doc.layers[0] as { open: boolean }).open).toBe(true);
    // out of a group to the top of the document
    doc = make();
    expect(moveLayers(doc, ['b'], undefined, 'above')).toBe(true);
    expect(shape(doc.layers)).toEqual(['a', { G: ['c'] }, 'd', 'b']);
    // refused: into itself, into its own child, into a shape, onto itself
    doc = make();
    const before = JSON.stringify(doc.layers);
    expect(moveLayers(doc, ['G'], 'b', 'above')).toBe(false);
    expect(moveLayers(doc, ['G'], 'G', 'into')).toBe(false);
    expect(moveLayers(doc, ['a'], 'd', 'into')).toBe(false);
    expect(moveLayers(doc, ['a', 'd'], 'd', 'below')).toBe(false);
    expect(JSON.stringify(doc.layers)).toBe(before);
  });
});

describe('skin project files', () => {
  it('saves and opens; the project takes the file name', async () => {
    const file = path.join(tmp, 'skins', 'Politi.skin.json');
    const saved = await writeProject(file, blankSkin('etk800'));
    expect(saved.name).toBe('Politi');
    expect(fs.readFileSync(file, 'utf8')).toBe(serializeSkinDoc(saved));
    expect(await readProject(file)).toEqual({ doc: saved });
    fs.writeFileSync(path.join(tmp, 'bad.skin.json'), '{"version":1}');
    expect(await readProject(path.join(tmp, 'bad.skin.json'))).toEqual({ error: 'vehicle: missing' });
  });

  it('exports three PNGs into <project dir>/<name>/, checking size and never over a protected file', async () => {
    const file = path.join(tmp, 'skins', 'Politi.skin.json');
    const doc = { ...blankSkin('etk800'), width: 1024, height: 512 };
    const files = (['color', 'metallic', 'roughness'] as const).map((map) => ({ map, bytes: fakePng(1024, 512) }));
    expect(exportDir(file)).toBe(path.join(tmp, 'skins', 'Politi'));
    const written = await writeExport(file, doc, files, () => false);
    expect(written.map((f) => path.relative(tmp, f))).toEqual(['Politi.png', 'Politi_metallic.png', 'Politi_roughness.png'].map((n) => path.join('skins', 'Politi', n)));
    expect(pngSize(fs.readFileSync(written[0]!))).toEqual({ width: 1024, height: 512 });

    await expect(writeExport(file, doc, files.slice(1), () => false)).rejects.toThrow('missing the color map');
    await expect(writeExport(file, doc, [{ map: 'color', bytes: new Uint8Array(40) }, ...files.slice(1)], () => false)).rejects.toThrow('not a PNG');
    await expect(writeExport(file, { ...doc, width: 2048 }, files, () => false)).rejects.toThrow('expected 2048×512');
    // a target the vehicle uses: nothing is written
    const other = path.join(tmp, 'skins', 'Guarded.skin.json');
    await expect(writeExport(other, doc, files, (f) => f.endsWith('Guarded_metallic.png'))).rejects.toThrow('never overwrite the current skin');
    expect(fs.existsSync(exportDir(other))).toBe(false);
  });
});
