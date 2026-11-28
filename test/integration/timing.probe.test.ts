// Probe: how long does re-resolving the patrol ETK800 take, and what does re-indexing one changed file cost?
import { describe, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { buildVehicleMessage } from '../../src/scene/buildWireframe';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

describe.skipIf(!GAME || !MOD || !process.env.BEAMNG_PROBES)('timing probe', () => {
  it('resolve patrol etk800 repeatedly', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    const index = new PartIndex(r.vfs);
    const pc = parsePc((await r.vfs.read('/vehicles/etk800/854_politi_patrol_A.pc')).toString('utf8')).config;
    let t = Date.now();
    await index.forVehicle('etk800');
    console.log('index cold', Date.now() - t);
    for (let i = 0; i < 3; i++) {
      t = Date.now();
      const v = await loadVehicle(index, 'etk800', pc);
      const t1 = Date.now() - t;
      buildVehicleMessage(v);
      console.log('loadVehicle', t1, 'ms, +message', Date.now() - t - t1, 'ms', JSON.stringify(v.timings));
    }
    t = Date.now();
    index.invalidate('/vehicles/etk800/x');
    await index.forVehicle('etk800');
    console.log('re-index etk800 namespace (warm skim cache)', Date.now() - t);
    r.vfs.dispose();
  }, 120_000);
});
