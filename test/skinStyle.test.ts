import { describe, expect, it } from 'vitest';
import { parseSkinDoc, serializeSkinDoc, type SkinGroup, type SkinImage, type SkinShape } from '../src/skin/project';
import { clearStyle, copyStyle, pasteStyle } from '../src/skin/style';
import { boxCorners, drawnBox, flipLayer, flipLayers } from '../src/skin/transform';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
// 200x100 px rectangle centred at (500, 500)
const rect = (id = 'l1', rotation = 0): SkinShape => ({ ...base, id, name: id, type: 'shape', kind: 'rect', rotation, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() });
const tri = (): SkinShape => ({ ...base, id: 'l2', name: 'P', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.3]], material: mat() });
const pic = (): SkinImage => ({ ...base, id: 'l3', name: 'Logo', type: 'image', file: 'logo.png', size: [200, 100], box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, rotation: 0, tint: false, material: mat() });
const near = (a: number[], b: number[], eps = 1e-6) => a.every((x, i) => Math.abs(x - b[i]!) < eps);
const sortPts = (ps: number[][]) => ps.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6)).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

describe('skin flip (U3)', () => {
  it('flips a turned rectangle in place: the same corners mirrored, the rotation the other way', () => {
    const s = rect('l1', 0.3);
    const before = boxCorners(s, W, H).map(([x, y]) => [1000 - x, y]); // mirrored across x = 500
    flipLayers([s], 'h', W, H);
    expect(s.rotation).toBeCloseTo(-0.3);
    expect(near([s.box!.x, s.box!.y], [0.25, 0.5])).toBe(true);
    expect(sortPts(boxCorners(s, W, H))).toEqual(sortPts(before));
  });

  it('mirrors polygon points across the centre of the set', () => {
    const p = tri(); // x 200..400 px, y 100..300 px
    flipLayers([p], 'v', W, H);
    expect(p.points).toEqual([
      [0.1, 0.3],
      [0.2, 0.3],
      [0.2, 0.1],
    ].map(([u, v]) => [expect.closeTo(u!, 9), expect.closeTo(v!, 9)]));
  });

  it('a picture toggles its mirror; a vertical flip is a mirror plus a half turn; twice is back where it was', () => {
    const l = pic();
    flipLayer(l, 'h', [500, 500], W, H);
    expect([l.flip, l.rotation]).toEqual([true, 0]);
    flipLayer(l, 'h', [500, 500], W, H);
    expect([l.flip, l.rotation]).toEqual([undefined, 0]);
    flipLayer(l, 'v', [500, 500], W, H);
    expect(l.flip).toBe(true);
    expect(l.rotation).toBeCloseTo(Math.PI);
    flipLayer(l, 'v', [500, 500], W, H);
    expect(l.flip).toBeUndefined();
    expect(Math.abs(Math.sin(l.rotation))).toBeLessThan(1e-9);
  });

  it('a repeated row stays in place: the copies run the other way, the fade line mirrors', () => {
    const s = rect();
    s.repeat = { count: 3, step: [0.15, 0] }; // 400..600, then +300 px twice: drawn 400..1200
    s.fade = { from: [0.2, 0.5], to: [0.6, 0.5], stops: [[0, 1], [1, 0]] };
    const before = drawnBox(s, W, H)!;
    flipLayers([s], 'h', W, H);
    expect(near(drawnBox(s, W, H)!, before)).toBe(true);
    expect(s.repeat.step).toEqual([-0.15, 0]);
    expect(s.box!.x * W).toBeCloseTo(1100); // was 500; the row 400..1200 flips about 800
    expect(near([...s.fade.from, ...s.fade.to], [0.6, 0.5, 0.2, 0.5])).toBe(true);
  });

  it('flips a group around its own centre, children included', () => {
    const a = rect('a');
    const b = rect('b');
    b.box!.x = 0.45; // 900 px; the group spans 400..1000, centre 700
    const g: SkinGroup = { ...base, id: 'g', name: 'G', type: 'group', open: true, children: [a, b] };
    flipLayers([g], 'h', W, H);
    expect([a.box!.x * W, b.box!.x * W].map(Math.round)).toEqual([900, 500]);
  });

  it('the picture mirror is saved and read back; an unflipped picture writes no field', () => {
    const doc = { version: 1 as const, name: 't', vehicle: 'v', width: W, height: H, background: mat(), layers: [pic(), { ...pic(), id: 'l4', flip: true }] };
    const text = serializeSkinDoc(doc);
    expect(text.match(/"flip"/g)?.length).toBe(1);
    const back = parseSkinDoc(text);
    expect('doc' in back && back.doc.layers.map((l) => (l as SkinImage).flip)).toEqual([undefined, true]);
  });
});

describe('skin layer style copy / paste / clear (U3)', () => {
  it('copies fill, pattern, opacity, repeat; the fade lands at the same place across the target', () => {
    const src = rect('src'); // 400..600 x 450..550 px
    src.material = { color: '#ff0000', metallic: 0.5, roughness: 0.2, pattern: { tile: 'builtin:dots', size: 8, rotation: 0, normalize: true, to: { color: '#00ff00', metallic: 1, roughness: 1 } } };
    src.opacity = 0.4;
    src.fade = { from: [0.2, 0.5], to: [0.3, 0.5], stops: [[0, 1], [1, 0]] }; // left edge to right edge
    const style = copyStyle(src, W, H);
    const dst = tri(); // 200..400 x 100..300 px
    pasteStyle(dst, style, W, H);
    expect(dst.material).toEqual(src.material);
    expect(dst.material).not.toBe(src.material);
    expect(dst.opacity).toBe(0.4);
    expect(near([...dst.fade!.from, ...dst.fade!.to], [0.1, 0.2, 0.2, 0.2])).toBe(true);
    expect(dst.repeat).toBeUndefined();
  });

  it('pasting takes off the effects the style does not have, and keeps the repeat step', () => {
    const src = rect('src');
    src.repeat = { count: 4, step: [0.05, 0] };
    const dst = rect('dst');
    dst.fade = { from: [0.2, 0.5], to: [0.3, 0.5], stops: [[0, 1], [1, 0]] };
    pasteStyle(dst, copyStyle(src, W, H), W, H);
    expect([dst.fade, dst.repeat]).toEqual([undefined, { count: 4, step: [0.05, 0] }]);
  });

  it('onto a group: the fill goes to every layer inside, the effects to the group', () => {
    const src = rect('src');
    src.material.color = '#123456';
    src.opacity = 0.5;
    const a = rect('a');
    const b = tri();
    const g: SkinGroup = { ...base, id: 'g', name: 'G', type: 'group', open: true, children: [a, b] };
    pasteStyle(g, copyStyle(src, W, H), W, H);
    expect([a.material.color, b.material.color, g.opacity, a.opacity]).toEqual(['#123456', '#123456', 0.5, 1]);
  });

  it("a group's style has no fill: pasting it leaves the fills alone", () => {
    const g: SkinGroup = { ...base, id: 'g', name: 'G', type: 'group', open: true, opacity: 0.3, children: [rect('a')] };
    const dst = rect('dst');
    dst.material.color = '#abcdef';
    pasteStyle(dst, copyStyle(g, W, H), W, H);
    expect([dst.material.color, dst.opacity]).toEqual(['#abcdef', 0.3]);
  });

  it('tint goes to pictures only, a line width to lines only', () => {
    const p = pic();
    p.tint = true;
    const r = rect('r');
    pasteStyle(r, copyStyle(p, W, H), W, H);
    expect('tint' in r).toBe(false);
    const p2 = pic();
    pasteStyle(p2, copyStyle(p, W, H), W, H);
    expect(p2.tint).toBe(true);
    const line: SkinShape = { ...base, id: 'ln', name: 'L', type: 'shape', kind: 'line', rotation: 0, points: [[0.1, 0.1], [0.3, 0.1]], width: 0.02, material: mat() };
    const line2: SkinShape = { ...line, id: 'ln2', width: 0.005, material: mat() };
    pasteStyle(line2, copyStyle(line, W, H), W, H);
    pasteStyle(r, copyStyle(line, W, H), W, H);
    expect([line2.width, r.width]).toEqual([0.02, undefined]);
  });

  it('clear takes off pattern, fade, repeat and opacity; the colours stay', () => {
    const s = rect();
    s.material = { color: '#ff0000', metallic: 0.5, roughness: 0.2, pattern: { tile: 'builtin:dots', size: 8, rotation: 0, normalize: true, to: { color: '#00ff00', metallic: 1, roughness: 1 } } };
    s.opacity = 0.2;
    s.repeat = { count: 2, step: [0.1, 0] };
    s.fade = { from: [0, 0], to: [1, 0], stops: [[0, 1], [1, 0]] };
    clearStyle(s);
    expect(s).toMatchObject({ opacity: 1, material: { color: '#ff0000', metallic: 0.5, roughness: 0.2 } });
    expect([s.material.pattern, s.fade, s.repeat]).toEqual([undefined, undefined, undefined]);
  });
});
