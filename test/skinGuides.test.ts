import { describe, expect, it } from 'vitest';
import { applyAgentOps } from '../src/skin/agentOps';
import { guideAt, guideDistance, newGuideId, normAngle, rulerStep, snapDelta, snapPointsOf, snapTurn, type SkinGuide } from '../src/skin/guides';
import { parseSkinDoc, serializeSkinDoc, skinSnapshot, type SkinDoc } from '../src/skin/project';

const W = 2048;
const H = 1024;
const hz = (id: string, y: number): SkinGuide => ({ id, at: [0.5, y / H], angle: 0 });
const vt = (id: string, x: number): SkinGuide => ({ id, at: [x / W, 0.5], angle: Math.PI / 2 });

describe('guides (rulers) and snapping', () => {
  it('angles are kept in [0, π): a line and its reverse are the same guide', () => {
    expect(normAngle(Math.PI)).toBe(0);
    expect(normAngle(-Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(normAngle((5 * Math.PI) / 4)).toBeCloseTo(Math.PI / 4);
    expect(normAngle(Math.PI - 1e-12)).toBe(0);
  });

  it('distance and the guide under the pointer', () => {
    expect(guideDistance(hz('a', 100), [700, 104], W, H)).toBeCloseTo(4);
    expect(Math.abs(guideDistance(vt('b', 300), [296, 900], W, H))).toBeCloseTo(4);
    const gs = [hz('a', 100), vt('b', 300)];
    expect(guideAt(gs, [298, 500], 5, W, H)?.id).toBe('b');
    expect(guideAt(gs, [600, 500], 5, W, H)).toBeUndefined();
  });

  it('a point snaps onto a guide in reach, onto the crossing when two are, and not when out of reach', () => {
    const gs = [hz('a', 100), vt('b', 300)];
    const one = snapDelta([[600, 105]], gs, 8, W, H);
    expect([one.d[0] + 0, one.d[1], one.hit]).toEqual([0, -5, ['a']]);
    const both = snapDelta([[294, 103]], gs, 8, W, H);
    expect(both.hit).toEqual(['a', 'b']);
    expect(both.d[0]).toBeCloseTo(6);
    expect(both.d[1]).toBeCloseTo(-3);
    expect(snapDelta([[600, 120]], gs, 8, W, H)).toEqual({ d: [0, 0], hit: [] });
    // two parallel guides: only the nearer
    expect(snapDelta([[600, 104]], [hz('a', 100), hz('c', 106)], 8, W, H).hit).toEqual(['c']);
  });

  it('a moved box snaps its nearest edge or its centre: left edge on a vertical guide and top on a horizontal one at once', () => {
    const box = [302, 95, 402, 145] as const;
    const pts = snapPointsOf([...box]);
    expect(pts).toHaveLength(9);
    const s = snapDelta(pts, [hz('a', 100), vt('b', 300)], 8, W, H);
    expect(s.hit.sort()).toEqual(['a', 'b']);
    expect(s.d[0]).toBeCloseTo(-2);
    expect(s.d[1]).toBeCloseTo(5);
    // the centre (352, 120) onto a guide through it
    const c = snapDelta(pts, [vt('m', 355)], 8, W, H);
    expect(c.d[0]).toBeCloseTo(3);
  });

  it('an angled guide: the point moves straight onto it (along its normal)', () => {
    const g: SkinGuide = { id: 'd', at: [1000 / W, 500 / H], angle: Math.PI / 4 };
    const s = snapDelta([[1004, 500]], [g], 8, W, H);
    expect(s.hit).toEqual(['d']);
    const q: [number, number] = [1004 + s.d[0], 500 + s.d[1]];
    expect(guideDistance(g, q, W, H)).toBeCloseTo(0);
    expect(Math.hypot(...s.d)).toBeCloseTo(4 / Math.SQRT2);
  });

  it('turning lines an edge up with a guide when it comes within the reach, either way along the line', () => {
    const d45: SkinGuide = { id: 'd', at: [0.5, 0.5], angle: Math.PI / 4 };
    const tol = (3 * Math.PI) / 180;
    // a square (sides at 0 and 90°) turned 43°: 2° more makes it parallel
    const s = snapTurn((43 * Math.PI) / 180, [0, Math.PI / 2], [d45], tol);
    expect(s.hit).toEqual(['d']);
    expect(s.a).toBeCloseTo(Math.PI / 4);
    // turned -47° (its other side 43°): -45°
    expect(snapTurn((-47 * Math.PI) / 180, [0, Math.PI / 2], [d45], tol).a).toBeCloseTo(-Math.PI / 4);
    // out of reach: as asked
    expect(snapTurn((30 * Math.PI) / 180, [0, Math.PI / 2], [d45], tol)).toEqual({ a: (30 * Math.PI) / 180, hit: [] });
    // an edge pointing the other way along the line (225°) lines up as well
    expect(snapTurn(0.01, [(5 * Math.PI) / 4], [d45], tol).a).toBeCloseTo(0);
  });

  it('ruler steps are 1, 2 or 5 × 10^n and at least the minimum apart on screen', () => {
    expect(rulerStep(1, 60)).toBe(100);
    expect(rulerStep(0.25, 60)).toBe(500);
    expect(rulerStep(0.1, 60)).toBe(1000);
    expect(rulerStep(4, 60)).toBe(20);
    expect(newGuideId([hz('g1', 1), hz('g3', 2)])).toBe('g4');
    expect(newGuideId([hz('g2', 1)])).toBe('g3');
    expect(newGuideId([hz('g2', 1), hz('g3', 1)])).toBe('g4');
  });

  it('are saved with the project, checked when read, in every undo step, and the agent can set them', () => {
    const doc: SkinDoc = { version: 1, name: 'p', vehicle: 'car', width: W, height: H, background: { color: '#ffffff', metallic: 0, roughness: 0.5 }, layers: [] };
    // none: not written
    expect(serializeSkinDoc(doc)).not.toContain('guides');
    doc.guides = [hz('g1', 100), { id: 'g2', at: [0.3, 0.4], angle: -Math.PI / 4 }];
    const back = parseSkinDoc(serializeSkinDoc(doc));
    expect('doc' in back && back.doc.guides).toEqual([hz('g1', 100), { id: 'g2', at: [0.3, 0.4], angle: (3 * Math.PI) / 4 }]);
    const bad = (guides: unknown) => parseSkinDoc(JSON.stringify({ ...doc, guides }));
    expect(bad('x')).toEqual({ error: 'guides: expected a list' });
    expect(bad([{ id: 'g1', at: [0.1], angle: 0 }])).toEqual({ error: 'guides[0].at: expected [u, v]' });
    expect(bad([hz('g1', 1), hz('g1', 2)])).toEqual({ error: 'guides[1].id: "g1" is used twice' });
    // an undo step always says what the guides were (none too, so undo can take a first guide away)
    expect(JSON.parse(skinSnapshot({ ...doc, guides: undefined })).guides).toEqual([]);
    expect(JSON.parse(skinSnapshot(doc)).guides).toHaveLength(2);
    const r = applyAgentOps(doc, [{ op: 'guides', set: [{ at: [0.25, 0.5], angle: Math.PI / 2 }, { at: [0.5, 0.1] }] }]);
    expect(r.doc.guides).toEqual([{ id: 'g1', at: [0.25, 0.5], angle: Math.PI / 2 }, { id: 'g2', at: [0.5, 0.1], angle: 0 }]);
    expect(() => applyAgentOps(doc, [{ op: 'guides', set: [{ at: 'x' }] }])).toThrow('guides[0].at');
  });
});
