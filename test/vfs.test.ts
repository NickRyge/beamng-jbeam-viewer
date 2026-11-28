import { describe, expect, it } from 'vitest';
import { addVehicleTypes, buildVehicleCatalog, DEFAULT_VEHICLE_TYPES, visibleVehicles } from '../src/catalog/VehicleCatalog';
import { VirtualFS } from '../src/vfs/VirtualFS';
import { normalizeVPath, vextname, vkey, vsegments } from '../src/vfs/vpath';
import { MemorySource } from './helpers/MemorySource';

describe('vpath', () => {
  it('normalises slashes and leading slash', () => {
    expect(normalizeVPath('vehicles\\etk800\\\\a.pc')).toBe('/vehicles/etk800/a.pc');
    expect(vkey('/Vehicles/ETK800/A.pc')).toBe('/vehicles/etk800/a.pc');
    expect(vsegments('/vehicles/a/b.pc')).toEqual(['vehicles', 'a', 'b.pc']);
    expect(vextname('/x/main.materials.json')).toBe('.json');
    expect(vextname('/x/.hidden')).toBe('');
  });
});

describe('VirtualFS layering', () => {
  const game = new MemorySource('etk800.zip', 'game', 0, {
    'vehicles/etk800/etk800.jbeam': 'game',
    'vehicles/etk800/base.pc': '{}',
  });
  const mod = new MemorySource('my_mod', 'workspace', 100, {
    'Vehicles/ETK800/etk800.jbeam': 'mod', // different casing, same file
    'vehicles/etk800/politi.pc': '{}',
  });
  const vfs = new VirtualFS([game, mod]);

  it('highest priority wins, case-insensitively', async () => {
    expect((await vfs.read('/vehicles/etk800/etk800.jbeam')).toString()).toBe('mod');
    expect(vfs.resolveAll('/vehicles/etk800/etk800.jbeam').map((r) => r.source.label)).toEqual([
      'my_mod',
      'etk800.zip',
    ]);
  });

  it('list merges and dedupes', () => {
    expect(vfs.list('/vehicles/etk800/').length).toBe(3);
  });
});

describe('VehicleCatalog', () => {
  it('lists models with configs, skips common and jbeam-less folders', () => {
    const vfs = new VirtualFS([
      new MemorySource('game', 'game', 0, {
        'vehicles/common/x.jbeam': '',
        'vehicles/etk800/etk800.jbeam': '',
        'vehicles/etk800/b.pc': '',
        'vehicles/etk800/a.pc': '',
        'vehicles/etk800/sub/not_a_config.pc': '',
        'vehicles/onlyskins/skin.dds': '',
      }),
      new MemorySource('mod', 'workspace', 100, { 'vehicles/etk800/politi.pc': '' }),
    ]);
    const cat = buildVehicleCatalog(vfs);
    expect(cat.map((v) => v.model)).toEqual(['etk800']);
    expect(cat[0]!.configs).toEqual(['/vehicles/etk800/a.pc', '/vehicles/etk800/b.pc', '/vehicles/etk800/politi.pc']);
    expect(cat[0]!.sources).toEqual(['mod', 'game']);
  });
});

describe('vehicle types', () => {
  it('reads info.json Type and lists cars/trucks, mod vehicles and unknown types', async () => {
    const vfs = new VirtualFS([
      new MemorySource('game', 'game', 0, {
        'vehicles/car/car.jbeam': '',
        'vehicles/car/info.json': '{"Name":"Car","Type":"Car"}',
        'vehicles/barrels/barrels.jbeam': '',
        'vehicles/barrels/info.json': '{"Type":"Prop"}',
        'vehicles/trailer/t.jbeam': '',
        'vehicles/trailer/info.json': '{"Type":"Trailer"}',
        'vehicles/mystery/m.jbeam': '',
      }),
      new MemorySource('mod', 'workspace', 100, { 'vehicles/trailer/my_trailer.pc': '' }),
    ]);
    const cat = buildVehicleCatalog(vfs);
    await addVehicleTypes(vfs, cat);
    expect(Object.fromEntries(cat.map((v) => [v.model, v.type]))).toEqual({ barrels: 'Prop', car: 'Car', mystery: undefined, trailer: 'Trailer' });
    const { visible, hidden } = visibleVehicles(cat, DEFAULT_VEHICLE_TYPES, new Set(['mod']));
    // the trailer is listed because the workspace mod touches it; unknown types are kept
    expect(visible.map((v) => v.model)).toEqual(['car', 'mystery', 'trailer']);
    expect(hidden).toBe(1);
  });
});
describe('diagnostic origins', () => {
  it('tags game-install files "game" and every other source "mod"', async () => {
    const { tagOrigins } = await import('../src/scene/runVehicleView');
    const vfs = new VirtualFS([
      new MemorySource('game', 'game', 0, { 'vehicles/a/a.jbeam': '' }),
      new MemorySource('mod', 'workspace', 100, { 'vehicles/a/b.jbeam': '' }),
    ]);
    const d = [
      { severity: 'error' as const, message: '', src: { vpath: '/vehicles/a/a.jbeam', line: 0, col: 0 } },
      { severity: 'error' as const, message: '', src: { vpath: '/vehicles/a/b.jbeam', line: 0, col: 0 } },
      { severity: 'error' as const, message: '' },
    ];
    tagOrigins(vfs, d);
    expect(d.map((x) => (x as { origin?: string }).origin)).toEqual(['game', 'mod', undefined]);
  });
});
