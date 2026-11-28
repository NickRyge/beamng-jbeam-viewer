import { describe, expect, it } from 'vitest';
import { PartIndex } from '../src/jbeam/index/PartIndex';
import { loadVehicle, type LoadedVehicle } from '../src/jbeam/loadVehicle';
import { beamDetails, computeFocus, cursorForPart, partSrc, type Cursor } from '../src/scene/focus';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { MemorySource } from './helpers/MemorySource';

// One row per line, so cursor lines map to rows.
const CAR = `{
"car": {
  "information": {"name": "Car"},
  "slotType": "main",
  "slots": [
    ["type", "default", "description"],
    ["car_rack", "rack", "Rack"],
  ],
  "nodes": [
    ["id", "posX", "posY", "posZ"],
    {"group": "body"},
    ["c1", 0, 0, 0],
    ["c2", 1, 0, 0],
    ["c3", 0, 1, 0],
  ],
  "beams": [
    ["id1:", "id2:"],
    ["c1", "c2"],
    ["c3", "r2"],
  ],
},

"rack": {
  "information": {"name": "Rack"},
  "slotType": "car_rack",
  "nodes": [
    ["id", "posX", "posY", "posZ"],
    {"group": "rack"},
    ["r1", 0, 0, 1],
    ["r2", 1, 0, 1],
  ],
  "beams": [
    ["id1:", "id2:"],
    {"beamSpring": 5000, "beamDamp": 20},
    ["r1", "r2"], ["r1", "c1"],
  ],
  "flexbodies": [
    ["mesh", "[group]:", "nonFlexMaterials"],
    ["rack_mesh", ["rack", "body"]],
  ],
},
"unused": {"information": {"name": "U"}, "slotType": "car_other", "nodes": [["id", "posX", "posY", "posZ"], ["u1", 0, 0, 0]]},
}`;
const VPATH = '/vehicles/car/car.jbeam';

async function load(): Promise<LoadedVehicle> {
  const index = new PartIndex(new VirtualFS([new MemorySource('game', 'game', 0, { 'vehicles/car/car.jbeam': CAR })]));
  return loadVehicle(index, 'car', {});
}

/** Cursor at the first occurrence of `needle`. */
function at(needle: string, vpath = VPATH): Cursor {
  const offset = CAR.indexOf(needle);
  if (offset < 0) throw new Error(needle);
  return { vpath, offset, line: CAR.slice(0, offset).split('\n').length - 1 };
}

describe('computeFocus (edit mode)', () => {
  it('focus part, its rows, the cursor rows and the attachment points', async () => {
    const v = await load();
    const ids = [...v.assembled!.nodes.keys()];
    const beam = (i: number) => `${v.assembled!.beams[i]!.id1}-${v.assembled!.beams[i]!.id2}`;
    const { focus, note } = computeFocus(v, at('["r1", "r2"], ["r1", "c1"]'));
    expect(note).toBeUndefined();
    expect(focus!.partName).toBe('rack');
    expect(focus!.partPaths).toHaveLength(1);
    expect(focus!.rows.nodes.map((i) => ids[i])).toEqual(['r1', 'r2']);
    expect(focus!.rows.beams.map(beam)).toEqual(['r1-r2', 'r1-c1']);
    expect(focus!.rows.flexbodies).toEqual([0]);
    // both beams on the cursor line
    expect(focus!.cursor.beams.map(beam)).toEqual(['r1-r2', 'r1-c1']);
    expect(focus!.cursor.nodes).toEqual([]);
    // c1: our beam; c3: the car's beam to r2; all body nodes: the flexbody's "body" group
    const att = Object.fromEntries(focus!.attachments.map((a) => [ids[a.node], a.via.sort()]));
    expect(att).toEqual({ c1: ['beam', 'flexbody'], c2: ['flexbody'], c3: ['flexbody', 'otherBeam'] });
    expect(focus!.attachBeams.map(beam)).toEqual(['c3-r2']);
  });

  it('cursor on a node row and on a flexbody row', async () => {
    const v = await load();
    const ids = [...v.assembled!.nodes.keys()];
    expect(computeFocus(v, at('["r2", 1, 0, 1]')).focus!.cursor.nodes.map((i) => ids[i])).toEqual(['r2']);
    expect(computeFocus(v, at('["rack_mesh"')).focus!.cursor.flexbodies).toEqual([0]);
    const car = computeFocus(v, at('["c2", 1, 0, 0]')).focus!;
    expect(car.partName).toBe('car');
    expect(car.cursor.nodes.map((i) => ids[i])).toEqual(['c2']);
    // r2 is tied to the car by the car's own beam c3-r2
    expect(car.attachments.map((a) => ids[a.node])).toEqual(['r1', 'r2']);
  });

  it('explains why nothing is focused', async () => {
    const v = await load();
    expect(computeFocus(v, at('"information": {"name": "U"}')).note).toMatch(/not used by this config/);
    // a part's key is outside its {…}
    expect(computeFocus(v, at('"rack": {')).note).toMatch(/not inside a part/);
    expect(computeFocus(v, at('"car": {', '/vehicles/other/x.jbeam')).note).toMatch(/not part of the loaded vehicle/);
  });

  it('explicit part focus (overview / render selection) and beam details', async () => {
    const v = await load();
    const path = computeFocus(v, at('["r2", 1, 0, 1]')).focus!.partPaths[0]!;
    const c = cursorForPart(v, path)!;
    expect(computeFocus(v, c).focus!.partName).toBe('rack');
    expect(partSrc(v, path)).toMatchObject({ vpath: VPATH, line: at('"rack": {').line });
    expect(cursorForPart(v, '/nope')).toBeUndefined();
    const i = v.assembled!.beams.findIndex((b) => b.id1 === 'r1' && b.id2 === 'r2');
    const d = beamDetails(v, i)!;
    expect(d.length).toBeCloseTo(1);
    expect(d.partName).toBe('rack');
    // scope modifier values reach the row; beam* keys first
    expect(d.props.slice(0, 2)).toEqual([['beamDamp', 20], ['beamSpring', 5000]]);
    expect(beamDetails(v, 999)).toBeUndefined();
  });
});
