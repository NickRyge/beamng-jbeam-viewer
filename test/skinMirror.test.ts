import { describe, expect, it } from 'vitest';
import { fitAffine, MirrorError, mirrorLayer, partnerNames, remirror, similar, type MirrorPlace, type Placement } from '../src/skin/mirror';
import { cloneLayer, linkedMirror, mirrorOf, parseSkinDoc, serializeSkinDoc, type SkinDoc, type SkinGroup, type SkinImage, type SkinLayer, type SkinShape } from '../src/skin/project';
import type { Px } from '../src/skin/transform';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
const ids = () => {
  let n = 100;
  return () => `l${++n}`;
};
/** every piece placed by one placement */
const placed = (M: Placement['M'], t: Px): MirrorPlace => () => ({ M, t, part: 'right', from: 'left', rms: 0 });
/** a car whose right side is the sheet's mirror image (x -> W - x) */
const sym = placed([[-1, 0], [0, 1]], [W, 0]);
/** a right side laid out turned 90° and at half size (a reflection, as a mirror is): (x, y) -> (1400 + y/2, x/2) */
const turned = placed([[0, 0.5], [0.5, 0]], [1400, 0]);
const close = (a: number[], b: number[], eps = 1e-6) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) < eps);

describe('skin mirror: partner part names', () => {
  it('swaps a whole side token, last one first', () => {
    expect(partnerNames('etk800_door_FL')).toEqual(['etk800_door_FR']);
    expect(partnerNames('etk800_door_RL_sedan')).toEqual(['etk800_door_RR_sedan']);
    expect(partnerNames('etk800_fender_L')).toEqual(['etk800_fender_R']);
    expect(partnerNames('mirror-left')).toEqual(['mirror-right']);
    expect(partnerNames('a_L_b_R')).toEqual(['a_L_b_L', 'a_R_b_R']);
  });

  it('leaves names without a side alone (L inside a word is not a side)', () => {
    expect(partnerNames('Lightbar')).toEqual([]);
    expect(partnerNames('etk800_body')).toEqual([]);
  });
});

describe('skin mirror: placements of pieces', () => {
  it('fits the placement of a piece from its mirrored vertices, with how far off it is', () => {
    const from: Px[] = [[0.1, 0.1], [0.3, 0.1], [0.3, 0.2], [0.1, 0.25], [0.2, 0.15]];
    const to = from.map(([x, y]): Px => [0.9 - 0.5 * y, 0.2 + 0.5 * x]);
    const f = fitAffine(from, to)!;
    expect(close([...f.M.flat(), ...f.t], [0, -0.5, 0.5, 0, 0.9, 0.2])).toBe(true);
    expect(f.rms).toBeLessThan(1e-9);
    // points on one line give no placement
    expect(fitAffine([[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1], [2, 2]])).toBeUndefined();
  });

  it('the overlay keeps the shape: the nearest turn + even size (+ flip) to a placement', () => {
    expect(close(similar([[0, -2], [2, 0]]).flat(), [0, -2, 2, 0])).toBe(true);
    expect(close(similar([[-1, 0], [0, 1]]).flat(), [-1, 0, 0, 1])).toBe(true);
    // squashed 1 : 0.5 (and mirrored): even size in between, still mirrored
    expect(close(similar([[-1, 0], [0, 0.5]]).flat(), [-0.75, 0, 0, 0.75])).toBe(true);
  });
});

describe('skin mirror: layers as overlays (item 6)', () => {
  it('the same shape on the other side: polygon points mirrored, a rectangle stays a rectangle', () => {
    const p: SkinShape = { ...base, id: 'p', name: 'Stripe', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.3]], material: mat() };
    const m = mirrorLayer(p, sym, W, H, ids()) as SkinShape;
    expect(m.name).toBe('Stripe (mirror)');
    expect(m.id).not.toBe('p');
    expect(m.points!.map((q) => q.map((v) => Math.round(v * 1e6) / 1e6))).toEqual([[0.9, 0.1], [0.8, 0.1], [0.8, 0.3]]);
    const r: SkinShape = { ...base, id: 'r', name: 'R', type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() };
    const mr = mirrorLayer(r, sym, W, H, ids()) as SkinShape;
    expect(mr.kind).toBe('rect');
    expect(close([mr.box!.x, mr.box!.y, mr.box!.w, mr.box!.h], [0.75, 0.5, 0.1, 0.1])).toBe(true);
  });

  it('only the piece under the centre places it: corners hanging off a part change nothing', () => {
    const asked: Px[] = [];
    const watch: MirrorPlace = (p) => (asked.push(p), { M: [[-1, 0], [0, 1]], t: [W, 0], part: 'right', from: 'left', rms: 0 });
    const p: SkinShape = { ...base, id: 'p', name: 'Stripe', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.3, 0.1], [0.3, 0.15], [0.1, 0.15]], material: mat() };
    p.fade = { from: [0.12, 0.12], to: [0.28, 0.12], stops: [[0, 1], [1, 0]] };
    const m = mirrorLayer(p, watch, W, H, ids()) as SkinShape;
    expect(asked).toEqual([[400, 125]]);
    // the fade comes along through the same placement
    expect(close([...m.fade!.from, ...m.fade!.to], [0.88, 0.12, 0.72, 0.12])).toBe(true);
  });

  it('an ellipse is turned the other way', () => {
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
    expect(m.flip).toBeUndefined();
    expect(Math.abs(Math.abs(m.rotation) - Math.PI / 2)).toBeLessThan(1e-9);
  });

  it('a piece laid out squashed on the other side: the shape keeps its proportions (even size)', () => {
    const r: SkinShape = { ...base, id: 'r', name: 'R', type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() };
    const m = mirrorLayer(r, placed([[-1, 0], [0, 0.5]], [W, 250]), W, H, ids()) as SkinShape;
    expect(m.box!.w / m.box!.h).toBeCloseTo(r.box!.w / r.box!.h);
    expect(m.box!.w * W).toBeCloseTo(200 * 0.75);
  });

  it('the repeat step goes along', () => {
    const p: SkinShape = { ...base, id: 'p', name: 'Ticks', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.12, 0.1], [0.12, 0.15]], material: mat() };
    p.repeat = { count: 5, step: [0.03, 0] };
    const m = mirrorLayer(p, sym, W, H, ids());
    expect([m.repeat!.count, ...m.repeat!.step]).toEqual([5, expect.closeTo(-0.03, 9), expect.closeTo(0, 9)]);
  });

  it('a group goes as one: its layers keep their places in it', () => {
    const a: SkinShape = { ...base, id: 'a', name: 'A', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], material: mat() };
    const b: SkinShape = { ...a, id: 'b', name: 'B', points: [[0.3, 0.1], [0.4, 0.1], [0.4, 0.2]] };
    const g: SkinGroup = { ...base, id: 'g', name: 'Side', type: 'group', open: true, children: [a, b] };
    let calls = 0;
    const once: MirrorPlace = () => (calls++, { M: [[-1, 0], [0, 1]], t: [W, 0], part: 'right', from: 'left', rms: 0 });
    const m = mirrorLayer(g, once, W, H, ids()) as SkinGroup;
    expect([m.name, m.children.length, m.children[0]!.id === 'a', m.children[0]!.name, calls]).toEqual(['Side (mirror)', 2, false, 'A', 1]);
    expect((m.children[1] as SkinShape).points![0]![0]).toBeCloseTo(0.7);
  });

  it('no piece under it: stopped with the reason', () => {
    const none: MirrorPlace = () => ({ error: 'no part of the car is near this spot of the skin' });
    const p: SkinShape = { ...base, id: 'p', name: 'Far', type: 'shape', kind: 'polygon', rotation: 0, points: [[0.1, 0.1], [0.6, 0.1], [0.2, 0.3]], material: mat() };
    expect(() => mirrorLayer(p, none, W, H, ids())).toThrow(MirrorError);
    expect(() => mirrorLayer(p, none, W, H, ids())).toThrow('"Far": no part of the car is near this spot of the skin');
  });
});

describe('skin mirror: linked mirrors (item 6, M2)', () => {
  const doc = (layers: SkinLayer[]): SkinDoc => ({ version: 1, name: 't', vehicle: 'v', width: W, height: H, background: mat(), layers });
  const poly = (id: string, x = 0.1): SkinShape => ({ ...base, id, name: id, type: 'shape', kind: 'polygon', rotation: 0, points: [[x, 0.1], [x + 0.1, 0.1], [x + 0.1, 0.2]], material: mat() });

  it('the link is saved and read back; a bad link is refused with where it is', () => {
    const m = { ...poly('m', 0.8), mirror: { of: 'a', linked: true } };
    const text = serializeSkinDoc(doc([poly('a'), m]));
    const back = parseSkinDoc(text);
    expect('doc' in back && back.doc.layers[1]!.mirror).toEqual({ of: 'a', linked: true });
    const bad = parseSkinDoc(text.replace('"linked": true', '"linked": "yes"'));
    expect('error' in bad && bad.error).toContain('layers[1].mirror');
  });

  it('a copy of a mirror is an ordinary layer', () => {
    let n = 0;
    const c = cloneLayer({ ...poly('m'), mirror: { of: 'a', linked: true } }, () => `c${++n}`);
    expect(c.mirror).toBeUndefined();
  });

  it('finds the linked mirror a layer belongs to, and the mirror of an original', () => {
    const inner = poly('in');
    const g: SkinGroup = { ...base, id: 'g', name: 'G (mirror)', type: 'group', open: true, children: [inner], mirror: { of: 'og', linked: true } };
    const og: SkinGroup = { ...base, id: 'og', name: 'G', type: 'group', open: true, children: [poly('x')] };
    const d = doc([og, g]);
    expect(linkedMirror(d, 'in')?.id).toBe('g');
    expect(linkedMirror(d, 'x')).toBeUndefined();
    expect(mirrorOf(d, 'og')?.id).toBe('g');
    g.mirror!.linked = false;
    expect(linkedMirror(d, 'in')).toBeUndefined();
  });

  it('redone from a changed original, a mirror keeps its ids, name, visibility and link', () => {
    const a = poly('a');
    const old = { ...mirrorLayer(a, sym, W, H, ids()), id: 'm', name: 'Mine', visible: false, mirror: { of: 'a', linked: true } };
    a.points = a.points!.map(([u, v]) => [u + 0.05, v]);
    const fresh = remirror(a, old, sym, W, H, ids()) as SkinShape;
    expect([fresh.id, fresh.name, fresh.visible, fresh.mirror]).toEqual(['m', 'Mine', false, { of: 'a', linked: true }]);
    expect(fresh.points![0]![0]).toBeCloseTo(0.85);
  });

  it("a mirrored group keeps its layers' ids while they match, and its own fold", () => {
    const og: SkinGroup = { ...base, id: 'og', name: 'G', type: 'group', open: true, children: [poly('x'), poly('y', 0.3)] };
    const old = { ...(mirrorLayer(og, sym, W, H, ids()) as SkinGroup), id: 'g', open: false, mirror: { of: 'og', linked: true } };
    const kids = old.children.map((c) => c.id);
    const fresh = remirror(og, old, sym, W, H, ids()) as SkinGroup;
    expect([fresh.open, fresh.children.map((c) => c.id)]).toEqual([false, kids]);
    og.children.push(poly('z', 0.5));
    const grown = remirror(og, old, sym, W, H, ids()) as SkinGroup;
    expect(grown.children.length).toBe(3);
  });

  it("pictures follow the mirror's own setting (reads forwards / mirrored)", () => {
    const pic: SkinImage = { ...base, id: 'i', name: 'Logo', type: 'image', file: 'logo.png', size: [200, 100], box: { x: 0.2, y: 0.4, w: 0.1, h: 0.1 }, rotation: 0, tint: false, material: mat() };
    const old = { ...mirrorLayer(pic, sym, W, H, ids()), id: 'm', mirror: { of: 'i', linked: true, mirrored: true } };
    expect((remirror(pic, old, sym, W, H, ids()) as SkinImage).flip).toBe(true);
  });
});
