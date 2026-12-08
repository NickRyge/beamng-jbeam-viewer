import { describe, expect, it } from 'vitest';
import { hasRelief, imageFiles, parseSkinDoc, RELIEF_DEPTH, serializeSkinDoc, type SkinDoc, type SkinShape } from '../src/skin/project';
import { blurAlpha, HEIGHT_STEPS, normalBytes } from '../src/skin/relief';
import { clearStyle, copyStyle, pasteStyle } from '../src/skin/style';

const W = 2000;
const H = 1000;
const base = { visible: true, locked: false, opacity: 1 };
const rect = (id: string, relief?: SkinShape['material']['relief']): SkinShape => ({
  ...base,
  id,
  name: id,
  type: 'shape',
  kind: 'rect',
  rotation: 0,
  box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 },
  material: { color: '#000000', metallic: 0, roughness: 0, ...(relief ? { relief } : {}) },
});
const docOf = (layers: SkinDoc['layers']): SkinDoc => ({ version: 1, name: 't', vehicle: 'car', width: W, height: H, background: { color: '#ffffff', metallic: 0, roughness: 0 }, layers });

describe('relief (2026-12-07)', () => {
  it('a material keeps its relief through save and open; bad reliefs are refused', () => {
    const doc = docOf([
      rect('a', { source: 'shape', height: 0.5, edge: 3 }),
      rect('b', { source: 'tile', height: -1, edge: 0, tile: { tile: 'grain.png', size: 12, rotation: 0.5, normalize: true } }),
    ]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ material: { relief: unknown } }> };
    for (const r of [{ source: 'bump', height: 0.5, edge: 1 }, { source: 'shape', height: 2, edge: 1 }, { source: 'shape', height: 0.5, edge: -1 }, { source: 'tile', height: 0.5, edge: 1 }, { source: 'tile', height: 0.5, edge: 1, tile: { tile: '../x.png', size: 4 } }]) {
      bad.layers[0]!.material.relief = r;
      expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ error: expect.stringContaining('relief') });
    }
  });

  it('the export has a normal map only with relief; a relief picture is kept with the project', () => {
    expect(hasRelief(docOf([rect('a')]))).toBe(false);
    expect(hasRelief(docOf([rect('a', { source: 'shape', height: 0, edge: 3 })]))).toBe(false);
    const doc = docOf([rect('a', { source: 'tile', height: 0.3, edge: 2, tile: { tile: 'grain.png', size: 8, rotation: 0, normalize: true } })]);
    expect(hasRelief(doc)).toBe(true);
    expect(imageFiles(doc)).toEqual(['grain.png']);
  });

  it('copy / paste style carries the relief; clearing the style takes it off', () => {
    const from = rect('a', { source: 'shape', height: -0.4, edge: 5 });
    const to = rect('b');
    pasteStyle(to, copyStyle(from, W, H), W, H);
    expect(to.material.relief).toEqual({ source: 'shape', height: -0.4, edge: 5 });
    clearStyle(to);
    expect(to.material.relief).toBeUndefined();
  });

  it('normal map bytes: flat is (128, 128, 255); slopes tilt x the other way, green is DirectX-style', () => {
    const w = 5;
    const h = 5;
    const zero = new Uint8Array(w * h);
    const at = (up: ArrayLike<number>, down: ArrayLike<number>, x: number, y: number, k = 1) => {
      const out = new Uint8ClampedArray(w * h * 4);
      normalBytes(up, down, w, h, k, out);
      return [...out.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
    };
    expect(at(zero, zero, 2, 2)).toEqual([128, 128, 255, 255]);
    // rising to the right by one relief unit per export pixel: slope RELIEF_DEPTH, the normal leans left (-u)
    const ramp = Uint8Array.from({ length: w * h }, (_, i) => Math.round((i % w) * HEIGHT_STEPS));
    const n = at(ramp, zero, 2, 2);
    expect(n[0]).toBeCloseTo(127.5 - (127.5 * RELIEF_DEPTH) / Math.sqrt(RELIEF_DEPTH ** 2 + 1), -0.5);
    expect(n[1]).toBe(128);
    // at half the export size the same steps are half as steep per export pixel
    expect(at(ramp, zero, 2, 2, 0.5)[0]).toBeGreaterThan(n[0]!);
    // rising down the image: the normal leans up the image, so green (bright = facing down) goes dark
    const rampDown = Uint8Array.from({ length: w * h }, (_, i) => Math.round(Math.floor(i / w) * HEIGHT_STEPS));
    expect(at(rampDown, zero, 2, 2)[1]).toBeLessThan(20);
    expect(at(rampDown, zero, 2, 2)[0]).toBe(128);
  });

  it('a step is a wall of the layer that makes it: only the pixels inside the outline tilt, raised or sunk', () => {
    const w = 6;
    const h = 3;
    const zero = new Uint8Array(w * h);
    // a block from x = 2 to x = 3 (inside), outside at x = 1 and x = 4
    const block = Uint8Array.from({ length: w * h }, (_, i) => (i % w >= 2 && i % w <= 3 ? 64 : 0));
    const row = (up: ArrayLike<number>, down: ArrayLike<number>) => {
      const out = new Uint8ClampedArray(w * h * 4);
      normalBytes(up, down, w, h, 1, out);
      return [0, 1, 2, 3, 4, 5].map((x) => out[(w + x) * 4]!);
    };
    // raised: the left wall on x = 2 leans left (red low), the right wall on x = 3 leans right; outside flat
    expect(row(block, zero).map((r) => Math.sign(r - 128))).toEqual([0, 0, -1, 1, 0, 0]);
    // sunk: the walls inside again, leaning the other way
    expect(row(zero, block).map((r) => Math.sign(r - 128))).toEqual([0, 0, 1, -1, 0, 0]);
    // an engraving inside a sticker: the sticker's walls and the engraving's own, each inside its outline
    const sticker = Uint8Array.from({ length: w * h }, (_, i) => (i % w >= 1 && i % w <= 4 ? 64 : 0));
    const cut = Uint8Array.from({ length: w * h }, (_, i) => (i % w === 2 || i % w === 3 ? 32 : 0));
    expect(row(sticker, cut).map((r) => Math.sign(r - 128))).toEqual([0, -1, 1, -1, 1, 0]);
  });

  it('the bevel blur is a Gaussian over transparency: 1/2 on an edge, ~84 % one sigma in, untouched far inside', () => {
    const w = 80;
    const h = 1;
    // opaque from x = 40 on
    const a = Uint8Array.from({ length: w }, (_, x) => (x >= 40 ? 255 : 0));
    const sigma = 4;
    const b = blurAlpha(a, w, h, sigma);
    // the edge sits between x = 39 and 40: their mean is a half
    expect((b[39]! + b[40]!) / 2).toBeCloseTo(127.5, -1);
    // one sigma in from the edge (x = 39.5 + 4): Phi(1) = 0.841
    expect((b[43]! + b[44]!) / 2 / 255).toBeCloseTo(0.841, 1);
    expect(b[70]! / 255).toBeCloseTo(1, 2);
    expect(b[10]!).toBeCloseTo(0, 2);
    // a 2D square keeps its centre and loses half at its sides; nothing happens without a sigma
    const sq = Uint8Array.from({ length: 41 * 41 }, (_, i) => (i % 41 >= 10 && i % 41 <= 30 && Math.floor(i / 41) >= 10 && Math.floor(i / 41) <= 30 ? 255 : 0));
    const sb = blurAlpha(sq, 41, 41, 2);
    expect(sb[20 * 41 + 20]! / 255).toBeCloseTo(1, 2);
    expect(sb[20 * 41 + 10]! / 255).toBeGreaterThan(0.45);
    expect(sb[20 * 41 + 10]! / 255).toBeLessThan(0.75);
    expect([...blurAlpha(sq, 41, 41, 0)]).toEqual([...sq]);
  });
});
