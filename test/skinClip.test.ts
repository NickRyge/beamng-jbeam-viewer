import { describe, expect, it } from 'vitest';
import { mirrorLayer, type MirrorPlace } from '../src/skin/mirror';
import { clipGroupOf, parseSkinDoc, serializeSkinDoc, type SkinDoc, type SkinGroup, type SkinShape } from '../src/skin/project';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
const rect = (id: string): SkinShape => ({ ...base, id, name: id, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() });
const group = (id: string, children: SkinGroup['children'], clip?: string): SkinGroup => ({ ...base, id, name: id, type: 'group', children, open: true, ...(clip ? { clip: { part: clip } } : {}) });
const docOf = (layers: SkinDoc['layers']): SkinDoc => ({ version: 1, name: 't', vehicle: 'car', width: W, height: H, background: mat(), layers });

describe('draw on one part (item 5)', () => {
  it('a group keeps its clip through save and open; a bad clip is refused', () => {
    const doc = docOf([group('g1', [rect('l1')], 'door_FL')]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ clip: unknown }> };
    bad.layers[0]!.clip = { part: 3 };
    expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ error: expect.stringContaining('clip') });
  });

  it('the clipped group a layer is in (the nearest going up), or is', () => {
    const doc = docOf([group('g1', [rect('l1'), group('g2', [rect('l2')]), group('g3', [rect('l3')], 'fender_L')], 'door_FL'), rect('l4')]);
    expect(clipGroupOf(doc, 'l1')?.id).toBe('g1');
    expect(clipGroupOf(doc, 'g1')?.id).toBe('g1');
    expect(clipGroupOf(doc, 'l2')?.id).toBe('g1');
    expect(clipGroupOf(doc, 'l3')?.id).toBe('g3');
    expect(clipGroupOf(doc, 'l4')).toBeUndefined();
    expect(clipGroupOf(doc, 'nope')).toBeUndefined();
  });

  it('a mirrored clipped group is clipped to the part it lands on', () => {
    const place: MirrorPlace = () => ({ M: [[-1, 0], [0, 1]], t: [W, 0], part: 'door_FR', from: 'door_FL', rms: 0 });
    let n = 0;
    const m = mirrorLayer(group('g1', [rect('l1'), group('g2', [rect('l2')], 'door_FL')], 'door_FL'), place, W, H, () => `m${++n}`) as SkinGroup;
    expect(m.clip).toEqual({ part: 'door_FR' });
    expect((m.children[1] as SkinGroup).clip).toEqual({ part: 'door_FR' });
    // where it landed is reported (main.ts puts a mirrored layer from a clipped group into a group for that part)
    const landed: { part?: string } = {};
    mirrorLayer(rect('l9'), place, W, H, () => `x${++n}`, 'forwards', landed);
    expect(landed.part).toBe('door_FR');
    // an unclipped group stays unclipped
    const u = mirrorLayer(group('g1', [rect('l1')]), place, W, H, () => `u${++n}`) as SkinGroup;
    expect(u.clip).toBeUndefined();
  });
});
