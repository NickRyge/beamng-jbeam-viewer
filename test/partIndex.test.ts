import { describe, expect, it } from 'vitest';
import { MemorySkimCache } from '../src/jbeam/index/SkimCache';
import { namespaceOf, PartIndex } from '../src/jbeam/index/PartIndex';
import { skimJbeam } from '../src/jbeam/parse/skim';
import { parseSjson, parseSjsonAt } from '../src/jbeam/parse/sjson';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { MemorySource } from './helpers/MemorySource';

const CAR = `{
"car_body": {
  "information": {"name": "Body", "authors": "me"},
  "slotType": "main",
  "slots": [["type","default","description"], ["car_door","car_door_a","Door"]],
  "nodes": [["id","posX","posY","posZ"], ["b1", 0, 0, 0]]
},
// a comment between parts
"car_door_a": {
  "information": {"name": "Door A"}
  "slotType": "car_door"
  "flexbodies": [["mesh","[group]:"], ["door", ["g"]]]
}
"orphan": {"information": {"name": "x"}}
}`;

describe('skimJbeam', () => {
  it('finds parts, slotTypes, titles and exact spans', () => {
    const r = skimJbeam(CAR);
    expect(r.failed).toBe(false);
    expect(r.parts.map((p) => [p.name, p.slotTypes, p.title])).toEqual([
      ['car_body', ['main'], 'Body'],
      ['car_door_a', ['car_door'], 'Door A'],
      ['orphan', null, 'x'],
    ]);
    // span parses to the same object as a full parse
    const full = parseSjson(CAR).value as Record<string, unknown>;
    for (const p of r.parts) {
      expect(parseSjsonAt(CAR, p.start).value).toEqual(full[p.name]);
      expect(CAR[p.end - 1]).toBe('}');
    }
    expect(r.parts[1]!.line).toBe(8); // 0-based line of car_door_a's "{"
    expect(r.issues.some((i) => /orphan.*no valid slotType/.test(i.message))).toBe(true);
  });

  it('accepts slotType arrays', () => {
    const r = skimJbeam('{"p": {"information":{}, "slotType": ["a","b"]}}');
    expect(r.parts[0]!.slotTypes).toEqual(['a', 'b']);
  });

  it('marks the file failed on syntax error but keeps earlier parts', () => {
    const r = skimJbeam('{"a": {"slotType":"x","information":{}}, "b": {"slotType": "y" "nodes": [1 2}}');
    expect(r.failed).toBe(true);
    expect(r.parts.map((p) => p.name)).toEqual(['a']);
    expect(r.issues[0]!.line).toBe(0);
  });
});

describe('namespaceOf', () => {
  it('normalises names and paths', () => {
    expect(namespaceOf('etk800')).toBe('/vehicles/etk800/');
    expect(namespaceOf('/vehicles/ETK800/sub/x.jbeam')).toBe('/vehicles/etk800/');
    expect(namespaceOf('/vehicles/common')).toBe('/vehicles/common/');
  });
});

describe('PartIndex', () => {
  const game = new MemorySource('game', 'game', 0, {
    'vehicles/car/car.jbeam': CAR,
    'vehicles/car/broken.jbeam': '{"bad_part": {"slotType":"z","information":{}}, "x": [',
    'vehicles/common/wheels.jbeam': '{"wheel_a": {"information":{}, "slotType":"car_door"}, "car_body": {"information":{}, "slotType":"main"}}',
  });
  const mod = new MemorySource('mod', 'workspace', 100, {
    'vehicles/car/mod_doors.jbeam': '{"car_door_a": {"information":{"name":"Mod door"}, "slotType":"car_door"}}',
  });

  it('indexes a namespace, resolves duplicates by source priority, rejects broken files', async () => {
    const idx = new PartIndex(new VirtualFS([game, mod]));
    const [car, common] = await idx.forVehicle('car');
    expect(car!.fileCount).toBe(3);
    expect(car!.parts.get('car_door_a')!.title).toBe('Mod door');
    expect(car!.diagnostics.some((d) => /Duplicate part "car_door_a"/.test(d.message))).toBe(true);
    expect(car!.rejected.has('bad_part')).toBe(true);
    expect(car!.parts.has('bad_part')).toBe(false);
    expect(car!.parts.has('orphan')).toBe(false);
    expect(car!.bySlotType.get('car_door')).toEqual(['car_door_a']);

    // vehicle namespace wins over common, like io.getPart
    expect(PartIndex.getPart('car_body', [car!, common!])!.namespace).toBe('/vehicles/car/');
    expect(PartIndex.getPart('wheel_a', [car!, common!])!.namespace).toBe('/vehicles/common/');
    expect(PartIndex.getPart('nope', [car!, common!])).toBeUndefined();
  });

  it('reuses cached skims and notices changed files', async () => {
    const cache = new MemorySkimCache();
    const src = new MemorySource('s', 'game', 0, { 'vehicles/v/a.jbeam': '{"p":{"information":{},"slotType":"main"}}' });
    const vfs = new VirtualFS([src]);
    expect((await new PartIndex(vfs, cache).namespace('v')).cacheHits).toBe(0);
    expect((await new PartIndex(vfs, cache).namespace('v')).cacheHits).toBe(1);

    src.write('vehicles/v/a.jbeam', '{"q":{"information":{},"slotType":"main"}}');
    const idx = new PartIndex(vfs, cache);
    const ns = await idx.namespace('v');
    expect(ns.cacheHits).toBe(0);
    expect([...ns.parts.keys()]).toEqual(['q']);
  });
});
