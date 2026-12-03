import { describe, expect, it } from 'vitest';
import { MirrorError, mirrorLayer, partnerNames, type MirrorMap } from '../src/skin/mirror';
import type { SkinGroup, SkinImage, SkinShape } from '../src/skin/project';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
const ids = () => {
  let n = 100;
  return () => `l${++n}`;
};
/** a car whose right side is the sheet's mirror image (x -> W - x) */
const sym: MirrorMap = ([x, y]) => ({ at: [W - x, y], part: 'right' });
/** a right side laid out turned 90° and at half size, like an awkward UV map (a reflection, as a mirror is): (x, y) -> (1400 + y/2, x/2) */
const turned: MirrorMap = ([x, y]) => ({ at: [1400 + y / 2, x / 2], part: 'right' });
const close = (a: number[], b: number[], eps = 1e-6) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) < eps);

describe('skin mirror: partner part names', () => {
  it('swaps a whole side token, last one first', () => {
    expect(partnerNames('etk800_door_FL')).toEqual(['etk800_door_FR']);
    expect(partnerNames('etk800_door_RL')).toEqual(['etk800_door_RR']);
    expect(partnerNames('fender_L')).toEqual(['fender_R']);
    expect(partnerNames('mirror-left')).toEqual(['mirror-right']);
    expect(partnerNames('a_L_b_R')).toEqual(['a_L_b_L', 'a_R_b_R']);
  });

  it('leaves names without a side alone (L inside a word is not a side)', () => {
    expect(partnerNames('Lightbar')).toEqual([]);
    expect(partnerNames('etk800_hood')).toEqual([]);
  });
});

describe('skin mirror: layers through the car (item 6, M1)', () => {
  it('maps polygon points one by one; a rectangle becomes a 4-point polygon', () => {
    const p: SkinShape = { ...base, id: 'p', name: 'Stripe', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.3]], material: mat() };
    const m = mirrorLayer(p, sym, W, H, ids()) as SkinShape;
    expect(m.name).toBe('Stripe (mirror)');
    expect(m.id).not.toBe('p');
    expect(m.points!.map((q) => q.map((v) => Math.round(v * 1e6) / 1e6))).toEqual([[0.9, 0.1], [0.8, 0.1], [0.8, 0.3]]);
    const r: SkinShape = { ...base, id: 'r', name: 'R', type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() };
    const mr = mirrorLayer(r, sym, W, H, ids()) as SkinShape;
    expect([mr.kind, mr.box, mr.points!.length]).toEqual(['polygon', undefined, 4]);
    expect(Math.min(...mr.points!.map((q) => q[0]))).toBeCloseTo(0.7);
  });

  it('an ellipse goes whole: mirrored centre, turned the other way', () => {
    const e: SkinShape = { ...base, id: 'e', name: 'E', type: 'shape', kind: 'ellipse', rotation: 0.3, box: { x: 0.2, y: 0.4, w: 0.05, h: 0.1 }, material: mat() };
    const m = mirrorLayer(e, sym, W, H, ids()) as SkinShape;
    expect(close([m.box!.x, m.box!.y, m.box!.w, m.box!.h, m.rotation], [0.8, 0.4, 0.05, 0.1, -0.3])).toBe(true);
  });

  it('a picture reads forwards on the other side; asked to, it is mirrored', () => {
    const pic: SkinImage = { ...base, id: 'i', name: 'Logo', type: 'image', file: 'logo.png', size: [200, 100], box: { x: 0.2, y: 0.4, w: 0.1, h: 0.1 }, rotation: 0.3, tint: false, material: mat() };
    const fwd = mirrorLayer(pic, sym, W, H, ids()) as SkinImage;
    expect([fwd.flip, fwd.rotation]).toEqual([undefined, expect.closeTo(-0.3, 9)]);
    const mir = mirrorLayer(pic, sym, W, H, ids(), 'mirrored') as SkinImage;
    expect(mir.flip).toBe(true);
    // a picture that was already mirrored on purpose stays that way relative to the car
    const fwd2 = mirrorLayer({ ...pic, flip: true }, sym, W, H, ids()) as SkinImage;
    expect(fwd2.flip).toBe(true);
  });

  it('on a turned, smaller right side: turned 90° and half the size, proportions kept', () => {
    const pic: SkinImage = { ...base, id: 'i', name: 'Logo', type: 'image', file: 'logo.png', size: [200, 100], box: { x: 0.2, y: 0.4, w: 0.1, h: 0.05 }, rotation: 0, tint: false, material: mat() };
    const m = mirrorLayer(pic, turned, W, H, ids()) as SkinImage;
    // centre (400, 400) px -> (1600, 200) px
    expect(close([m.box.x * W, m.box.y * H], [1600, 200])).toBe(true);
    expect(close([m.box.w * W, m.box.h * H], [100, 25])).toBe(true);
    // the turned map is a reflection, so reading forwards needs no mirror: a quarter turn
    expect(m.flip).toBeUndefined();
    expect(Math.abs(Math.abs(m.rotation) - Math.PI / 2)).toBeLessThan(1e-9);
  });

  it('the fade line and the repeat step go along', () => {
    const p: SkinShape = { ...base, id: 'p', name: 'Ticks', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.12, 0.1], [0.12, 0.15]], material: mat() };
    p.repeat = { count: 5, step: [0.03, 0] };
    p.fade = { from: [0.1, 0.1], to: [0.25, 0.1], stops: [[0, 1], [1, 0]] };
    const m = mirrorLayer(p, sym, W, H, ids());
    expect(close(m.repeat!.step, [-0.03, 0])).toBe(true);
    expect(m.repeat!.count).toBe(5);
    expect(close([...m.fade!.from, ...m.fade!.to], [0.9, 0.1, 0.75, 0.1])).toBe(true);
  });

  it('a group mirrors its layers into a new group', () => {
    const a: SkinShape = { ...base, id: 'a', name: 'A', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], material: mat() };
    const g: SkinGroup = { ...base, id: 'g', name: 'Side', type: 'group', open: true, children: [a] };
    const m = mirrorLayer(g, sym, W, H, ids()) as SkinGroup;
    expect([m.name, m.children.length, m.children[0]!.id === 'a', m.children[0]!.name]).toEqual(['Side (mirror)', 1, false, 'A']);
  });

  it('a spot off the car stops it with a reason', () => {
    const half: MirrorMap = ([x, y]) => (x < W / 2 ? { at: [W - x, y], part: 'right' } : { error: 'no part of the car shows this spot of the skin' });
    const p: SkinShape = { ...base, id: 'p', name: 'Wide', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.6, 0.1], [0.2, 0.3]], material: mat() };
    expect(() => mirrorLayer(p, half, W, H, ids())).toThrow(MirrorError);
    expect(() => mirrorLayer(p, half, W, H, ids())).toThrow('"Wide", corner 2: no part of the car shows this spot of the skin');
  });
});
