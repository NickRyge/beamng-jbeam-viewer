import { describe, expect, it } from 'vitest';
import { agentView, applyAgentOps } from '../src/skin/agentOps';
import { mirrorLasso, mirrorLayer, type MirrorPlace } from '../src/skin/mirror';
import { hasSubpart, parseSkinDoc, serializeSkinDoc, withClipParts, type SkinDoc, type SkinGroup, type SkinShape } from '../src/skin/project';
import { circleHitsTri, mirrorPoints, PartTris, triKey } from '../src/skin/subpart';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
const rect = (id: string): SkinShape => ({ ...base, id, name: id, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() });
const docOf = (layers: SkinDoc['layers']): SkinDoc => ({ version: 1, name: 't', vehicle: 'car', width: W, height: H, background: mat(), layers });

/**
 * A part: two pieces of the skin sheet. Piece A, a square of two triangles at u 0.1..0.2, v 0.1..0.2; piece B, one
 * triangle at u 0.5..0.6 (apart from A); and C, a copy of B's triangle (the same UV: a mirrored half sharing it).
 */
const T = Float32Array.from([
  0.1, 0.1, 0.2, 0.1, 0.2, 0.2, // 0: A
  0.1, 0.1, 0.2, 0.2, 0.1, 0.2, // 1: A (shares two corners with 0)
  0.5, 0.5, 0.6, 0.5, 0.6, 0.6, // 2: B
  0.5, 0.5, 0.6, 0.5, 0.6, 0.6, // 3: C = B's UV
]);

describe('mesh subpart (2026-12-07)', () => {
  it('a triangle is kept as its centroid in the 0..1 tile; tile copies give the same point', () => {
    expect(triKey(T, 2)).toEqual([0.56667, 0.53333]);
    const shifted = T.map((x, i) => (i >= 12 && i < 18 ? x + 1 : x));
    expect(triKey(shifted, 2)).toEqual(triKey(T, 2));
  });

  it('points pick their triangles back (twins too); a moved mesh still finds the triangle a point lies in', () => {
    const p = new PartTris(T);
    expect(p.count).toBe(4);
    const pts = p.points([0, 2]);
    expect(pts).toHaveLength(4);
    expect([...p.select(pts)].sort()).toEqual([0, 2, 3]);
    // the same bit of the skin twice: one point
    expect(p.points([2, 3])).toHaveLength(2);
    expect(p.twins(2)).toEqual([2, 3]);
    // a point that is no centroid any more (the mesh was changed): the triangle it lies in
    expect([...p.select([0.18, 0.12])]).toEqual([0]);
    expect([...p.select([0.9, 0.9])]).toEqual([]);
  });

  it('the brush touches triangles within its radius (round on screen: u stretched by the aspect)', () => {
    const p = new PartTris(T);
    expect(p.brush(0.15, 0.13, 0.001, 2)).toEqual([0]);
    expect(p.brush(0.15, 0.15, 0.001, 2).sort()).toEqual([0, 1]);
    // 0.05 left of B's corner (0.5, 0.5) in u is 0.1 on screen at aspect 2
    expect(p.brush(0.45, 0.5, 0.09, 2)).toEqual([]);
    expect(p.brush(0.45, 0.5, 0.11, 2)).toEqual([2, 3]);
    expect(circleHitsTri(0, 0, 1, [[2, 0], [3, 0], [2, 1]])).toBe(false);
    expect(circleHitsTri(0, 0, 2, [[2, 0], [3, 0], [2, 1]])).toBe(true);
  });

  it('linked: the piece of the sheet a triangle is on (shared corners)', () => {
    const p = new PartTris(T);
    expect(p.linked(1)).toEqual([0, 1]);
    expect(p.linked(2)).toEqual([2, 3]);
    expect(p.subset([2, 0])).toEqual(Float32Array.from([...T.subarray(0, 6), ...T.subarray(12, 18)]));
  });

  it('the project keeps faces per part; faces of a part not in the clip, odd or out-of-range lists are refused', () => {
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [rect('l1')], clip: { parts: ['door_FL', 'hood'], faces: { door_FL: [0.15, 0.13, 0.5, 0.5] } } };
    const doc = docOf([g]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ clip: { faces: unknown } }> };
    for (const f of [{ trunk: [0.1, 0.1] }, { door_FL: [0.1] }, { door_FL: [0.1, 2] }, [0.1, 0.1], { door_FL: 'x' }]) {
      bad.layers[0]!.clip.faces = f;
      expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ error: expect.stringContaining('faces') });
    }
    // an empty subpart is kept: that part shows nothing
    bad.layers[0]!.clip.faces = { door_FL: [] };
    expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ doc: { layers: [{ clip: { faces: { door_FL: [] } } }] } });
  });

  it('changing the parts keeps the subparts of parts that stay', () => {
    const clip = { parts: ['a', 'b'], faces: { a: [0.1, 0.1], b: [0.2, 0.2] } };
    expect(withClipParts(clip, ['a', 'c'])).toEqual({ parts: ['a', 'c'], faces: { a: [0.1, 0.1] } });
    expect(withClipParts(clip, ['c'])).toEqual({ parts: ['c'] });
    expect(withClipParts(clip, [])).toBeUndefined();
  });

  it('a mirrored subpart: each point through the placement of its piece, onto the part the mirror lands on', () => {
    const place: MirrorPlace = () => ({ M: [[-1, 0], [0, 1]], t: [W, 0], part: 'door_FR', from: 'door_FL', rms: 0 });
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [rect('l1')], clip: { parts: ['door_FL'], faces: { door_FL: [0.15, 0.13, 0.3, 0.4] } } };
    let n = 0;
    const m = mirrorLayer(g, place, W, H, () => `m${++n}`) as SkinGroup;
    expect(m.clip).toEqual({ parts: ['door_FR'], faces: { door_FR: [0.85, 0.13, 0.7, 0.4] } });
    // points that land off the sheet wrap into the tile; ones that can't be placed are left out
    expect(mirrorPoints([0.1, 0.1, 0.2, 0.2], (q) => (q[0] < W * 0.15 ? [q[0] - W * 0.2, q[1]] : undefined), W, H)).toEqual([0.9, 0.1]);
  });

  it('the agent sees how many triangles a subpart has, not the points; an update of the parts keeps them', () => {
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [], clip: { parts: ['door_FL'], faces: { door_FL: [0.1, 0.1, 0.2, 0.2] } } };
    expect(agentView([g])).toMatchObject([{ clip: { faces: { door_FL: 'subpart: 2 triangles chosen in the editor' } } }]);
    const r = applyAgentOps(docOf([g]), [{ op: 'update', id: 'g1', set: { clip: { parts: ['door_FL', 'hood'] } } }]);
    expect(r.doc.layers[0]).toMatchObject({ clip: { parts: ['door_FL', 'hood'], faces: { door_FL: [0.1, 0.1, 0.2, 0.2] } } });
  });

  it('lasso steps: kept in order with their cuts; bad steps refused; a part with only steps has a subpart', () => {
    const clip = { parts: ['door_FL'], steps: { door_FL: [{ lasso: [0.1, 0.1, 0.3, 0.1, 0.2, 0.3] }, { tris: [0.15, 0.13], cut: true as const }, { lasso: [-0.05, 0.1, 0.1, 0.1, 0.1, 0.2], cut: true as const }] } };
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [], clip };
    const doc = docOf([g]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    expect(hasSubpart(clip, 'door_FL')).toBe(true);
    expect(hasSubpart({ parts: ['door_FL'] }, 'door_FL')).toBe(false);
    const bad = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ clip: { steps: unknown } }> };
    for (const st of [{ hood: [] }, { door_FL: {} }, { door_FL: [{ lasso: [0.1, 0.1, 0.2, 0.2] }] }, { door_FL: [{ lasso: [0.1, 0.1, 0.2, 0.2, 0.3, 0.3], tris: [0.1, 0.1] }] }, { door_FL: [{ tris: [0.1, 0.1], cut: false }] }, { door_FL: [{ lasso: [0.1, 0.1, 0.2, 0.2, 0.3, 5] }] }]) {
      bad.layers[0]!.clip.steps = st;
      expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ error: expect.stringContaining('steps') });
    }
    expect(withClipParts(clip, ['hood'])).toEqual({ parts: ['hood'] });
    expect(withClipParts({ ...clip, parts: ['door_FL', 'hood'] }, ['door_FL'])).toEqual(clip);
  });

  it('a mirrored lasso moves whole by the piece under its centre (no tearing); brushed steps point by point', () => {
    const place: MirrorPlace = () => ({ M: [[-1, 0], [0, 1]], t: [W, 0], part: 'door_FR', from: 'door_FL', rms: 0 });
    expect(mirrorLasso([0.1, 0.1, 0.3, 0.1, 0.2, 0.3], place, W, H)).toEqual([0.9, 0.1, 0.7, 0.1, 0.8, 0.3]);
    // an area over the sheet's edge stays in one piece, in the tile its centre is in
    const shift: MirrorPlace = () => ({ M: [[1, 0], [0, 1]], t: [W * 0.5, 0], part: 'x', from: 'y', rms: 0 });
    expect(mirrorLasso([0.4, 0.1, 0.7, 0.1, 0.7, 0.3], shift, W, H)).toEqual([-0.1, 0.1, 0.2, 0.1, 0.2, 0.3]);
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [rect('l1')], clip: { parts: ['door_FL'], steps: { door_FL: [{ lasso: [0.1, 0.1, 0.3, 0.1, 0.2, 0.3], cut: true }, { tris: [0.15, 0.13] }] } } };
    let n = 0;
    const m = mirrorLayer(g, place, W, H, () => `m${++n}`) as SkinGroup;
    expect(m.clip).toEqual({ parts: ['door_FR'], steps: { door_FR: [{ lasso: [0.9, 0.1, 0.7, 0.1, 0.8, 0.3], cut: true }, { tris: [0.85, 0.13] }] } });
  });

  it('the agent sees how many steps a subpart has; an update of the parts keeps them', () => {
    const g: SkinGroup = { ...base, id: 'g1', name: 'g', type: 'group', open: true, children: [], clip: { parts: ['door_FL'], steps: { door_FL: [{ lasso: [0.1, 0.1, 0.3, 0.1, 0.2, 0.3] }] } } };
    expect(agentView([g])).toMatchObject([{ clip: { steps: { door_FL: 'subpart: 1 lasso/brush steps drawn in the editor' } } }]);
    const r = applyAgentOps(docOf([g]), [{ op: 'update', id: 'g1', set: { clip: { parts: ['door_FL', 'hood'] } } }]);
    expect(r.doc.layers[0]).toMatchObject({ clip: { parts: ['door_FL', 'hood'], steps: { door_FL: [{ lasso: [0.1, 0.1, 0.3, 0.1, 0.2, 0.3] }] } } });
  });
});
