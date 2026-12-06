import { describe, expect, it } from 'vitest';
import { mirrorLayer, mirrorParts, type MirrorPlace } from '../src/skin/mirror';
import { clipGroupOf, clipLabel, parseSkinDoc, toggleClipPart, serializeSkinDoc, type SkinDoc, type SkinGroup, type SkinShape } from '../src/skin/project';

const W = 2000;
const H = 1000;
const mat = () => ({ color: '#000000', metallic: 0, roughness: 0 });
const base = { visible: true, locked: false, opacity: 1 };
const rect = (id: string): SkinShape => ({ ...base, id, name: id, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.25, y: 0.5, w: 0.1, h: 0.1 }, material: mat() });
const group = (id: string, children: SkinGroup['children'], clip?: string | string[]): SkinGroup => ({ ...base, id, name: id, type: 'group', children, open: true, ...(clip ? { clip: { parts: typeof clip === 'string' ? [clip] : clip } } : {}) });
const docOf = (layers: SkinDoc['layers']): SkinDoc => ({ version: 1, name: 't', vehicle: 'car', width: W, height: H, background: mat(), layers });

describe('draw on one part (item 5)', () => {
  it('a group keeps its clip through save and open; a bad clip is refused', () => {
    const doc = docOf([group('g1', [rect('l1')], 'door_FL')]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const bad = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ clip: unknown }> };
    for (const c of [{ part: 3 }, { parts: [] }, { parts: ['door_FL', ''] }, { parts: 'door_FL' }]) {
      bad.layers[0]!.clip = c;
      expect(parseSkinDoc(JSON.stringify(bad))).toMatchObject({ error: expect.stringContaining('clip') });
    }
  });

  it('several parts (Q1): kept in order, each once; an older file with one {part} opens as one part', () => {
    const doc = docOf([group('g1', [rect('l1')], ['door_FL', 'door_RL'])]);
    expect(parseSkinDoc(serializeSkinDoc(doc))).toEqual({ doc });
    const old = JSON.parse(serializeSkinDoc(doc)) as { layers: Array<{ clip: unknown }> };
    old.layers[0]!.clip = { part: 'door_FL' };
    expect(parseSkinDoc(JSON.stringify(old))).toMatchObject({ doc: { layers: [{ clip: { parts: ['door_FL'] } }] } });
    old.layers[0]!.clip = { parts: ['door_FL', 'door_FL', 'hood'] };
    expect(parseSkinDoc(JSON.stringify(old))).toMatchObject({ doc: { layers: [{ clip: { parts: ['door_FL', 'hood'] } }] } });
  });

  it('Shift+click adds a part or takes it off, never the last; the row label stays short', () => {
    expect(toggleClipPart(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleClipPart(['a', 'b'], 'a')).toEqual(['b']);
    expect(toggleClipPart(['a'], 'a')).toBeUndefined();
    expect(clipLabel(['door_FL'])).toBe('door_FL');
    expect(clipLabel(['door_FL', 'door_RL'])).toBe('door_FL + door_RL');
    expect(clipLabel(['a', 'b', 'c', 'd'])).toBe('a + 3 more');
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
    expect(m.clip).toEqual({ parts: ['door_FR'] });
    expect((m.children[1] as SkinGroup).clip).toEqual({ parts: ['door_FR'] });
    // where it landed is reported (main.ts puts a mirrored layer from a clipped group into a group for that part)
    const landed: { part?: string } = {};
    mirrorLayer(rect('l9'), place, W, H, () => `x${++n}`, 'forwards', landed);
    expect(landed.part).toBe('door_FR');
    // several parts: the one under it to where it lands, the others to their partners (none known: the same part)
    const partner: Record<string, string> = { door_RL: 'door_RR' };
    const g = mirrorLayer(group('g1', [rect('l1')], ['door_FL', 'door_RL', 'hood']), place, W, H, () => `p${++n}`, 'forwards', undefined, (p) => partner[p]) as SkinGroup;
    expect(g.clip).toEqual({ parts: ['door_FR', 'door_RR', 'hood'] });
    expect(mirrorParts(['hood', 'door_FL'], 'hood', 'hood', () => undefined)).toEqual(['hood', 'door_FL']);
    // an unclipped group stays unclipped
    const u = mirrorLayer(group('g1', [rect('l1')]), place, W, H, () => `u${++n}`) as SkinGroup;
    expect(u.clip).toBeUndefined();
  });
});
