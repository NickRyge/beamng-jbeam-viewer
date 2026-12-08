import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exportDir, historyFile, ImageStore, imageKind, pngSize, readHistory, readProject, writeExport, writeHistory, writeProject, writeRenders } from '../src/skin/files';
import {
  ancestors,
  blankSkin,
  cloneLayer,
  effectiveFlags,
  exportFileNames,
  groupLayers,
  HISTORY_STEPS,
  idMaker,
  imageFiles,
  insertLayers,
  LAYER_CLIP_MARK,
  moveLayers,
  nameFromFile,
  outermost,
  parseLayerClip,
  parseSkinDoc,
  parseSkinHistory,
  safeImageName,
  safeName,
  serializeSkinDoc,
  serializeSkinHistory,
  skinSnapshot,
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
    expect(exportFileNames('politi')).toEqual({ color: 'politi.png', metallic: 'politi_metallic.png', roughness: 'politi_roughness.png', normal: 'politi_normal.normal.png' });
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
    expect(bad({ ...rect, type: 'thing' })).toMatchObject({ error: 'layers[0].type: expected "shape", "image", "text" or "group"' });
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

describe('skin image layers (S3)', () => {
  const mat = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  const img = (id: string, file: string) => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'image' as const, file, size: [400, 100] as [number, number], box: { x: 0.5, y: 0.5, w: 0.2, h: 0.1 }, rotation: 0.2, tint: true, material: mat });
  const doc: SkinDoc = { ...blankSkin('etk800'), layers: [img('l1', 'politi.png'), { id: 'g', name: 'g', visible: true, locked: false, opacity: 1, type: 'group', open: true, children: [img('l2', 'politi.png'), img('l3', 'crest.jpg')] }] };

  it('round-trips image layers and lists their files once; reports bad ones', () => {
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    expect(imageFiles(doc)).toEqual(['politi.png', 'crest.jpg']);
    const bad = (layer: unknown) => parseSkinDoc(JSON.stringify({ ...doc, layers: [layer] }));
    expect(bad({ ...img('x', 'a.png'), file: '../a.png' })).toMatchObject({ error: 'layers[0].file: expected a file name like logo.png' });
    expect(bad({ ...img('x', 'a.gif') })).toMatchObject({ error: expect.stringContaining('.file') });
    expect(bad({ ...img('x', 'a.png'), size: [0, 5] })).toMatchObject({ error: expect.stringContaining('.size') });
    expect(bad({ ...img('x', 'a.png'), box: undefined })).toMatchObject({ error: expect.stringContaining('.box') });
  });

  it('makes safe image names and tells formats by their bytes', () => {
    expect(safeImageName(String.raw`C:\logos\POLITI logo (1).PNG`)).toBe('POLITI_logo_1.png');
    expect(safeImageName('/home/x/crest.JPG')).toBe('crest.jpg');
    expect(safeImageName('x.gif')).toBeUndefined();
    expect(imageKind(fakePng(4, 4))).toBe('png');
    expect(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(imageKind(new TextEncoder().encode('RIFF____WEBPVP8 '))).toBe('webp');
    expect(imageKind(new TextEncoder().encode('GIF89a'))).toBeUndefined();
  });

  it('stores pictures under unique names, writes them next to the project and reads them back', async () => {
    const store = new ImageStore();
    const a = fakePng(4, 4);
    const b = fakePng(8, 8);
    expect(store.add('politi.png', a)).toEqual({ file: 'politi.png' });
    expect(store.add('politi.png', a)).toEqual({ file: 'politi.png' }); // the same picture again
    expect(store.add('politi.png', b)).toEqual({ file: 'politi_2.png' }); // another picture, same name
    expect(store.add('notes.png', new TextEncoder().encode('hello'))).toEqual({ error: 'notes.png is not a PNG, JPEG or WebP picture' });
    const file = path.join(tmp, 'imgs', 'police.skin.json');
    const d: SkinDoc = { ...blankSkin('etk800'), layers: [img('l1', 'politi.png'), img('l2', 'politi_2.png'), img('l3', 'gone.png')] };
    await writeProject(file, d);
    const w = await store.writeFor(file, d);
    expect(w.written.map((f) => path.relative(tmp, f))).toEqual([path.join('imgs', 'police', 'images', 'politi.png'), path.join('imgs', 'police', 'images', 'politi_2.png')]);
    expect(w.missing).toEqual(['gone.png']);
    // a fresh store (another session) reads them from the images folder
    const fresh = new ImageStore();
    const r = await fresh.readFor(file, d);
    expect(r.images.map((i) => [i.file, i.bytes.length])).toEqual([['politi.png', a.length], ['politi_2.png', b.length]]);
    expect(r.missing).toEqual(['gone.png']);
    expect(fresh.get('politi_2.png')).toEqual(b);
    // saving again without the pictures in memory keeps the files already there
    expect((await new ImageStore().writeFor(file, d)).missing).toEqual(['gone.png']);
  });
});

describe('skin layer copy / paste', () => {
  const mat = { color: '#000714', metallic: 0.08, roughness: 0.48 };
  const r = (id: string): SkinLayer => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, material: mat });
  const im = (id: string, file: string): SkinLayer => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'image', file, size: [4, 2], box: { x: 0.5, y: 0.5, w: 0.1, h: 0.05 }, rotation: 0, tint: false, material: mat });
  const grp = (id: string, children: SkinLayer[]): SkinLayer => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'group', open: true, children });

  it('reads only its own clipboard text, checked like a project file', () => {
    const clip = { [LAYER_CLIP_MARK]: 1, vehicle: 'etk800', layers: [r('l1'), grp('l2', [im('l3', 'logo.png')])], images: { 'logo.png': 'AAAA', '../x.png': 'BBBB' } };
    const got = parseLayerClip(JSON.stringify(clip))!;
    expect(got.layers.map((l) => l.id)).toEqual(['l1', 'l2']);
    expect(got.images).toEqual({ 'logo.png': 'AAAA' }); // unsafe names dropped
    expect(got.vehicle).toBe('etk800');
    expect(parseLayerClip('hello')).toBeUndefined();
    expect(parseLayerClip(`{"${LAYER_CLIP_MARK}": 1, "layers": [{"type": "star"}]}`)).toBeUndefined();
    expect(parseLayerClip(`{"${LAYER_CLIP_MARK}": 1, "layers": []}`)).toBeUndefined();
    expect(parseLayerClip(`{"${LAYER_CLIP_MARK}": 1`)).toBeUndefined();
  });

  it('pastes copies with fresh ids above the selection (else on top), renaming pictures', () => {
    const doc: SkinDoc = { ...blankSkin('etk800'), layers: [r('l1'), grp('l2', [r('l3'), r('l4')]), r('l5')] };
    const pasted = [grp('l2', [im('l3', 'logo.png')]), r('l1')];
    const ids = insertLayers(doc, pasted, ['l3'], { 'logo.png': 'logo_2.png' });
    expect(ids).toEqual(['l6', 'l8']);
    const g = doc.layers[1] as Extract<SkinLayer, { type: 'group' }>;
    // inside the group, right above l3
    expect(g.children.map((l) => l.id)).toEqual(['l3', 'l6', 'l8', 'l4']);
    const copy = g.children[1] as Extract<SkinLayer, { type: 'group' }>;
    expect(copy.children[0]).toMatchObject({ id: 'l7', type: 'image', file: 'logo_2.png' });
    // the clipboard layers themselves are untouched
    expect(pasted[0]!.id).toBe('l2');
    // nothing selected: on top
    expect(insertLayers(doc, [r('x')], [])).toEqual(['l9']);
    expect(doc.layers[doc.layers.length - 1]!.id).toBe('l9');
    expect(cloneLayer(r('a'), () => 'z').id).toBe('z');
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

  it('writes rendered pictures into <project dir>/<name>/renders/ (plain PNG names only)', async () => {
    const file = path.join(tmp, 'skins', 'Politi.skin.json');
    const written = await writeRenders(file, [
      { name: 'Politi_flat.png', bytes: fakePng(64, 32) },
      { name: 'Politi_car_left.png', bytes: fakePng(32, 18) },
    ]);
    expect(written.map((f) => path.relative(tmp, f))).toEqual(['Politi_flat.png', 'Politi_car_left.png'].map((n) => path.join('skins', 'Politi', 'renders', n)));
    expect(pngSize(fs.readFileSync(written[1]!))).toEqual({ width: 32, height: 18 });
    await expect(writeRenders(file, [{ name: '../escape.png', bytes: fakePng(1, 1) }])).rejects.toThrow('plain PNG file name');
    await expect(writeRenders(file, [{ name: 'x.png', bytes: new Uint8Array(40) }])).rejects.toThrow('not a PNG');
  });
});

describe('skin project history file', () => {
  const docWith = (color: string): SkinDoc => ({ ...blankSkin('car', 2, 1024), background: { color, metallic: 0, roughness: 0.5 } });
  const step = (color: string) => skinSnapshot(docWith(color));

  it('keeps the newest 30 undo and redo steps, and reads them back as the editor holds them', () => {
    const undo = Array.from({ length: 40 }, (_, i) => step(`#0000${(i + 16).toString(16)}`));
    const redo = [step('#ff0000')];
    const back = parseSkinHistory(serializeSkinHistory({ undo, redo }), docWith('#ffffff'));
    expect(back.undo).toEqual(undo.slice(-HISTORY_STEPS));
    expect(back.redo).toEqual(redo);
  });

  it('a bad step drops it and everything older (those can not be reached without it); a broken file is no history', () => {
    const o = JSON.parse(serializeSkinHistory({ undo: [step('#000001'), step('#000002'), step('#000003')], redo: [] })) as { undo: Array<Record<string, unknown>> };
    o.undo[1]!.width = -5;
    expect(parseSkinHistory(JSON.stringify(o), docWith('#ffffff')).undo).toEqual([step('#000003')]);
    expect(parseSkinHistory('{ not json', docWith('#ffffff'))).toEqual({ undo: [], redo: [] });
    expect(parseSkinHistory('{"version":7,"undo":[]}', docWith('#ffffff'))).toEqual({ undo: [], redo: [] });
  });

  it('is written next to the project (in <name>/), whole, and a project without one opens with no history', async () => {
    const file = path.join(tmp, 'hist', 'Politi.skin.json');
    const doc = docWith('#123456');
    expect(await readHistory(file, doc)).toEqual({ undo: [], redo: [] });
    await writeProject(file, doc);
    await writeHistory(file, { undo: [step('#000001')], redo: [] });
    await writeHistory(file, { undo: [step('#000001'), step('#000002')], redo: [step('#000003')] });
    expect(historyFile(file)).toBe(path.join(tmp, 'hist', 'Politi', 'history.json'));
    expect(await readHistory(file, doc)).toEqual({ undo: [step('#000001'), step('#000002')], redo: [step('#000003')] });
    // written through a temporary file that is renamed over the old one: nothing left behind
    expect(fs.readdirSync(path.join(tmp, 'hist')).sort()).toEqual(['Politi', 'Politi.skin.json']);
    expect(fs.readdirSync(path.join(tmp, 'hist', 'Politi'))).toEqual(['history.json']);
  });
});
