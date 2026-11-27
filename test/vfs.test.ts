import { describe, expect, it } from 'vitest';
import { buildVehicleCatalog } from '../src/catalog/VehicleCatalog';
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
