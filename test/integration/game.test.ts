// Integration tests against a real BeamNG install. Skipped unless BEAMNG_GAME_PATH is set.
// PowerShell:  $env:BEAMNG_GAME_PATH="D:\Steam\steamapps\common\BeamNG.drive"; npm test
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addVehicleTypes, buildVehicleCatalog, DEFAULT_VEHICLE_TYPES, visibleVehicles } from '../../src/catalog/VehicleCatalog';
import { mountSources } from '../../src/vfs/mountSources';
import { ZipSource } from '../../src/vfs/ZipSource';

const GAME = process.env.BEAMNG_GAME_PATH;

describe.skipIf(!GAME)('real game install', () => {
  it('reads a single entry from etk800.zip without extracting', async () => {
    const zip = await ZipSource.open(path.join(GAME!, 'content/vehicles/etk800.zip'), 'game', 0);
    try {
      const pcs = zip.list('/vehicles/etk800/').filter((p) => p.toLowerCase().endsWith('.pc'));
      expect(pcs.length).toBeGreaterThan(0);
      const text = (await zip.read(pcs[0]!)).toString('utf8');
      expect(text).toContain('"parts"');
    } finally {
      zip.dispose();
    }
  });

  it('mounts all game zips and catalogs vehicles', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const cat = buildVehicleCatalog(r.vfs);
      console.log(`mounted ${r.vfs.getSources().length} zips in ${r.millis} ms, ${cat.length} vehicles`);
      expect(cat.find((v) => v.model === 'etk800')?.configs.length).toBeGreaterThan(0);
      expect(cat.some((v) => v.model === 'common')).toBe(false);
      await addVehicleTypes(r.vfs, cat);
      const { visible, hidden } = visibleVehicles(cat, DEFAULT_VEHICLE_TYPES, new Set());
      console.log(`listed by default: ${visible.length}, hidden: ${hidden}`);
      expect(visible.find((v) => v.model === 'etk800')?.type).toBe('Car');
      expect(visible.some((v) => v.model === 'barrels')).toBe(false);
    } finally {
      r.vfs.dispose();
    }
  }, 60_000);
});

// Optional: also layer an unpacked mod. Set BEAMNG_MOD_PATH to a mod folder containing vehicles/.
const MOD = process.env.BEAMNG_MOD_PATH;

describe.skipIf(!GAME || !MOD)('game + workspace mod', () => {
  it('mod configs appear and mod is the top source', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    try {
      expect(r.vfs.getSources()[0]!.kind).toBe('workspace');
      const cat = buildVehicleCatalog(r.vfs);
      const withMod = cat.filter((v) => v.sources.includes(path.basename(MOD!)));
      console.log(`mod contributes to: ${withMod.map((v) => `${v.model}(${v.configs.length} pc)`).join(', ')}`);
      expect(withMod.length).toBeGreaterThan(0);
    } finally {
      r.vfs.dispose();
    }
  }, 60_000);
});
