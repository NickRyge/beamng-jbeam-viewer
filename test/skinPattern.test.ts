import { describe, expect, it } from 'vitest';
import { builtinTile, mixBytes, normalizeTile } from '../src/skin/pattern';
import { blankSkin, BUILTIN_PRESETS, BUILTIN_TILES, imageFiles, parseMaterial, parsePresets, parseSkinDoc, serializeSkinDoc, type SkinDoc, type SkinMaterial } from '../src/skin/project';

// the police skin's yellow film, measured 2026-11-30: metallic = roughness 137..250, colour #ffff06 .. #c0ef03
const film: SkinMaterial = {
  color: '#ffff06',
  metallic: 137 / 255,
  roughness: 137 / 255,
  pattern: { tile: 'film.png', size: 10, rotation: 0, normalize: true, to: { color: '#c0ef03', metallic: 250 / 255, roughness: 250 / 255 } },
};

describe('skin patterns (S4a)', () => {
  it('round-trips a pattern in the material; lists picture tiles; reports bad ones', () => {
    const doc: SkinDoc = {
      ...blankSkin('etk800'),
      layers: [{ id: 'l1', name: 'Yellow', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.5, y: 0.5, w: 0.2, h: 0.1 }, material: film }],
    };
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    expect(imageFiles(doc)).toEqual(['film.png']);
    const builtin = { ...film, pattern: { ...film.pattern!, tile: 'builtin:prism' } };
    expect(imageFiles({ ...doc, layers: [{ ...doc.layers[0]!, material: builtin } as never] })).toEqual([]);
    const bad = (pattern: unknown) => parseSkinDoc(JSON.stringify({ ...doc, layers: [{ ...doc.layers[0], material: { ...film, pattern } }] }));
    expect(bad({ ...film.pattern, tile: 'builtin:stars' })).toMatchObject({ error: expect.stringContaining('pattern.tile') });
    expect(bad({ ...film.pattern, tile: '../x.png' })).toMatchObject({ error: expect.stringContaining('pattern.tile') });
    expect(bad({ ...film.pattern, size: 0 })).toMatchObject({ error: expect.stringContaining('pattern.size') });
    expect(bad({ ...film.pattern, to: { color: 'red', metallic: 0, roughness: 0 } })).toMatchObject({ error: expect.stringContaining('pattern.to.color') });
  });

  it('mixes fill and pattern material per map (the film: 137..250 and #ffff06..#c0ef03)', () => {
    expect(mixBytes(film, film.pattern!.to, 'metallic', 0)).toEqual([137, 137, 137]);
    expect(mixBytes(film, film.pattern!.to, 'roughness', 1)).toEqual([250, 250, 250]);
    expect(mixBytes(film, film.pattern!.to, 'color', 0)).toEqual([255, 255, 6]);
    expect(mixBytes(film, film.pattern!.to, 'color', 1)).toEqual([192, 239, 3]);
    expect(mixBytes(film, film.pattern!.to, 'metallic', 0.5)).toEqual([194, 194, 194]);
  });

  it('stretches a tile to 0..1 (a tile cut from a data map: 137..250 -> 0..1); built-in tiles are in range', () => {
    const t = normalizeTile({ w: 3, h: 1, v: Float32Array.from([137 / 255, 250 / 255, 193.5 / 255]) });
    expect(Array.from(t.v).map((x) => Math.round(x * 100) / 100)).toEqual([0, 1, 0.5]);
    const flat = { w: 1, h: 1, v: Float32Array.from([0.3]) };
    expect(normalizeTile(flat)).toBe(flat);
    for (const name of BUILTIN_TILES) {
      const b = builtinTile(name);
      expect(b.v.length).toBe(b.w * b.h);
      expect(Math.min(...b.v)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...b.v)).toBeLessThanOrEqual(1);
      expect(Math.max(...b.v) - Math.min(...b.v)).toBeGreaterThan(0.5); // a visible texture
    }
    // deterministic (exports match between runs)
    expect(builtinTile('noise').v).toEqual(builtinTile('noise').v);
  });
});

describe('skin material presets (S5)', () => {
  it('built-ins are valid materials (the measured police values)', () => {
    for (const p of BUILTIN_PRESETS) expect(parseMaterial(p.material)).toEqual(p.material);
    const film = BUILTIN_PRESETS.find((p) => p.name.startsWith('Reflective'))!;
    expect(Math.round(film.material.metallic * 255)).toBe(137);
    expect(film.material.pattern!.tile).toBe('builtin:prism');
  });

  it('keeps valid stored presets and drops broken ones', () => {
    const good = { name: ' Yellow ', material: { color: '#ffff06', metallic: 0.5, roughness: 0.5 } };
    const withTile = { name: 'Film', material: { ...good.material, pattern: { tile: 'film.png', size: 10, rotation: 0, normalize: true, to: good.material } }, tile: { file: 'film.png', base64: 'AAAA' } };
    expect(parsePresets([good, withTile, { name: '', material: good.material }, { name: 'x', material: { color: 'red' } }, null, 5])).toEqual([
      { name: 'Yellow', material: good.material },
      { name: 'Film', material: withTile.material, tile: withTile.tile },
    ]);
    expect(parsePresets({})).toEqual([]);
    expect(parsePresets([{ ...withTile, tile: { file: '../x.png', base64: 'A' } }])[0]!.tile).toBeUndefined();
  });
});
