import { describe, expect, it } from 'vitest';
import type { SkinShape } from '../src/skin/project';
import { mirrorOverhang, outlineSamples, overhangText, type PieceUnder } from '../src/skin/mirrorSeam';

const W = 1000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
/** a rectangle centred at (cx, cy) px, w x h px */
const rect = (id: string, cx: number, cy: number, w: number, h: number, extra: Partial<SkinShape> = {}): SkinShape => ({
  ...base,
  id,
  name: id,
  type: 'shape',
  kind: 'rect',
  rotation: 0,
  box: { x: cx / W, y: cy / H, w: w / W, h: h / H },
  material: mat(),
  ...extra,
});
// the sheet: door_FL x 100..400, door_FR x 600..800 (narrower), fender_R x 800..900; all y 100..500
const under: PieceUnder = ([x, y]) => {
  if (y < 100 || y > 500) return undefined;
  if (x >= 100 && x <= 400) return { piece: 0, part: 'door_FL' };
  if (x >= 600 && x < 800) return { piece: 1, part: 'door_FR' };
  if (x >= 800 && x <= 900) return { piece: 2, part: 'fender_R' };
  return undefined;
};

describe('mirror over the edge (M3)', () => {
  it('samples a box outline, an ellipse and repeated copies', () => {
    expect(outlineSamples(rect('a', 500, 500, 100, 100), W, H)).toHaveLength(48);
    expect(outlineSamples(rect('a', 500, 500, 100, 100, { kind: 'ellipse' }), W, H)).toHaveLength(48);
    expect(outlineSamples(rect('a', 500, 500, 100, 100, { repeat: { count: 3, step: [0.1, 0] } }), W, H)).toHaveLength(144);
  });

  it('no warning when the mirror fits its part', () => {
    expect(mirrorOverhang(rect('o', 250, 300, 100, 100), rect('m', 700, 300, 100, 100), under, W, H)).toBeUndefined();
  });

  it('warns when the mirror runs onto the next part and says which', () => {
    const o = mirrorOverhang(rect('o', 250, 300, 250, 100), rect('m', 720, 300, 250, 100), under, W, H)!;
    expect(o.part).toBe('door_FR');
    expect(o.onto).toEqual(['fender_R']);
    expect(o.share).toBeGreaterThan(0.1);
    expect(overhangText(o)).toMatch(/hangs over the edge of door_FR and runs onto fender_R/);
  });

  it('warns when the mirror hangs off the sheet', () => {
    const o = mirrorOverhang(rect('o', 250, 300, 100, 100), rect('m', 700, 480, 100, 100), under, W, H)!;
    expect(o.offCar).toBe(true);
    expect(o.onto).toEqual([]);
  });

  it('an original already over its own edge is fine when the mirror is no worse', () => {
    // both hang 50 px below their parts
    expect(mirrorOverhang(rect('o', 250, 500, 100, 100), rect('m', 700, 500, 100, 100), under, W, H)).toBeUndefined();
  });

  it('an original off the car gives nothing to compare', () => {
    expect(mirrorOverhang(rect('o', 500, 300, 50, 50), rect('m', 520, 300, 50, 50), under, W, H)).toBeUndefined();
  });
});
