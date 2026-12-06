import { describe, expect, it } from 'vitest';
import { AgentOpError, agentView, applyAgentOps, layerOutline } from '../src/skin/agentOps';
import { findLayer, type SkinDoc, type SkinGroup, type SkinShape } from '../src/skin/project';

const mat = (color = '#ff0000') => ({ color, metallic: 0, roughness: 0.5 });
const rect = (id: string, x = 0.2): SkinShape => ({ id, name: id, visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x, y: 0.3, w: 0.1, h: 0.1 }, material: mat() });
const docOf = (): SkinDoc => ({ version: 1, name: 'p', vehicle: 'car', width: 2048, height: 1024, background: mat('#ffffff'), layers: [rect('l1'), rect('l2', 0.5)] });

describe('agent operations (edit_skin)', () => {
  it('adds a clipped group and fills it through a ref, with ids, names and material filled in', () => {
    const doc = docOf();
    const r = applyAgentOps(doc, [
      { op: 'add', ref: 'door', layer: { type: 'group', name: 'Door FL', clip: { parts: ['door_FL'] } } },
      { op: 'add', parent: '$door', layer: { type: 'shape', kind: 'rect', box: { x: 0.3, y: 0.4, w: 0.2, h: 0.2 }, material: { color: '#0b1e5b' } } },
      { op: 'add', parent: '$door', layer: { type: 'text', text: 'POLITI\n112', box: { x: 0.3, y: 0.4, w: 0, h: 0 } } },
    ]);
    // the editor's document is untouched until it takes the result
    expect(doc.layers).toHaveLength(2);
    const g = r.doc.layers[2] as SkinGroup;
    expect(g).toMatchObject({ type: 'group', name: 'Door FL', clip: { parts: ['door_FL'] }, visible: true, opacity: 1 });
    expect(g.children[0]).toMatchObject({ type: 'shape', kind: 'rect', rotation: 0, material: { color: '#0b1e5b', metallic: 0, roughness: 0.5 } });
    expect(g.children[1]).toMatchObject({ type: 'text', name: 'POLITI', font: { family: 'Arial', style: 'Bold' }, size: 0.05 });
    expect(r.refs.door).toBe(g.id);
    expect(r.made).toEqual([g.id, g.children[0]!.id, g.children[1]!.id]);
    expect(new Set(r.made).size).toBe(3);
  });

  it('updates fields (a material is merged, null removes), renames, sets the background', () => {
    const r = applyAgentOps(docOf(), [
      { op: 'update', id: 'l1', set: { material: { metallic: 0.8 }, opacity: 0.5, fade: { from: [0, 0], to: [1, 0], stops: [[0, 1], [1, 0]] } } },
      { op: 'update', id: 'l1', set: { fade: null } },
      { op: 'rename', id: 'l2', name: '  Yellow panel  ' },
      { op: 'background', material: { color: '#e8eef0' } },
    ]);
    expect(findLayer(r.doc, 'l1')!.layer).toMatchObject({ opacity: 0.5, material: { color: '#ff0000', metallic: 0.8, roughness: 0.5 } });
    expect(findLayer(r.doc, 'l1')!.layer.fade).toBeUndefined();
    expect(findLayer(r.doc, 'l2')!.layer.name).toBe('Yellow panel');
    expect(r.doc.background).toEqual({ color: '#e8eef0', metallic: 0, roughness: 0.5 });
  });

  it('groups, moves (into a group, to the top level, by index) and ungroups, keeping the drawing order it is told', () => {
    let r = applyAgentOps(docOf(), [{ op: 'group', ids: ['l1', 'l2'], name: 'Left side', ref: 'g' }]);
    const g = r.doc.layers[0] as SkinGroup;
    expect(r.doc.layers).toHaveLength(1);
    expect([g.name, g.children.map((c) => c.id)]).toEqual(['Left side', ['l1', 'l2']]);
    r = applyAgentOps(r.doc, [
      { op: 'move', id: 'l2', parent: null, index: 0 },
      { op: 'move', id: 'l1', parent: null },
    ]);
    expect(r.doc.layers.map((l) => l.id)).toEqual(['l2', g.id, 'l1']);
    r = applyAgentOps(r.doc, [
      { op: 'move', id: 'l1', parent: g.id },
      { op: 'ungroup', id: g.id },
    ]);
    expect(r.doc.layers.map((l) => l.id)).toEqual(['l2', 'l1']);
  });

  it('refuses the whole call when one operation is wrong, saying which', () => {
    const doc = docOf();
    const bad = (ops: unknown) => () => applyAgentOps(doc, ops);
    expect(bad([])).toThrow(AgentOpError);
    expect(bad([{ op: 'rename', id: 'l1', name: 'ok' }, { op: 'delete', id: 'nope' }])).toThrow('ops[1].id: no layer "nope"');
    expect(bad([{ op: 'update', id: 'l1', set: { id: 'x' } }])).toThrow("can't be changed");
    expect(bad([{ op: 'add', layer: { type: 'image', file: 'x.png' } }])).toThrow('pictures are placed by the user');
    expect(bad([{ op: 'add', parent: 'l1', layer: { type: 'group' } }])).toThrow('is not a group');
    expect(bad([{ op: 'move', id: '$g', parent: null }])).toThrow('no layer was made with ref "g"');
    expect(bad([{ op: 'frobnicate' }])).toThrow('is not an operation');
    // a result that isn't a valid project (a rectangle without a box)
    expect(bad([{ op: 'add', layer: { type: 'shape', kind: 'rect' } }])).toThrow('not a valid skin');
    // a group can't go into itself
    expect(bad([{ op: 'group', ids: ['l1'], ref: 'g' }, { op: 'move', id: '$g', parent: '$g' }])).toThrow("can't go inside itself");
    expect(doc.layers.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  it('an agent reads layers rounded and the outline top first with group paths', () => {
    const doc = docOf();
    (doc.layers[0] as SkinShape).box!.x = 0.123456789;
    expect((agentView(doc.layers) as Array<{ box: { x: number } }>)[0]!.box.x).toBe(0.12346);
    const r = applyAgentOps(doc, [{ op: 'group', ids: ['l1'], name: 'Door FL' }]);
    expect(layerOutline(r.doc)).toEqual([
      { id: 'l2', path: 'l2', type: 'rect' },
      { id: r.made[0], path: 'Door FL', type: 'group' },
      { id: 'l1', path: 'Door FL / l1', type: 'rect' },
    ]);
  });
});
