// Resolve real configs end to end. Skipped unless BEAMNG_GAME_PATH is set.
import { describe, expect, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle, type LoadedVehicle } from '../../src/jbeam/loadVehicle';
import type { SlotTreeNode } from '../../src/jbeam/resolve/SlotResolver';
import { mountSources } from '../../src/vfs/mountSources';
import type { VirtualFS } from '../../src/vfs/VirtualFS';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

function countTree(n: SlotTreeNode): { slots: number; filled: number } {
  let slots = 0;
  let filled = 0;
  for (const c of n.children) {
    slots++;
    if (c.chosenPartName) filled++;
    const r = countTree(c);
    slots += r.slots;
    filled += r.filled;
  }
  return { slots, filled };
}

function report(label: string, v: LoadedVehicle): void {
  const t = v.tree ? countTree(v.tree) : { slots: 0, filled: 0 };
  const d = v.diagnostics.list;
  console.log(
    `${label}: main=${v.mainPartName} slots=${t.slots} filled=${t.filled} nodes=${v.assembled?.nodes.size} beams=${v.assembled?.beams.length} ` +
      `vars=${Object.keys(v.variables).length} errors=${d.filter((x) => x.severity === 'error').length} warnings=${d.filter((x) => x.severity === 'warning').length} ` +
      `timings=${JSON.stringify(v.timings)}`,
  );
  for (const x of d.filter((x) => x.severity !== 'info').slice(0, 20)) {
    console.log(`  ${x.severity.toUpperCase()} ${x.message}${x.src ? ` @ ${x.src.vpath}:${x.src.line + 1}` : ''}`);
  }
}

async function load(vfs: VirtualFS, index: PartIndex, model: string, pc?: string): Promise<LoadedVehicle> {
  const config = pc ? parsePc((await vfs.read(pc)).toString('utf8')).config : {};
  return loadVehicle(index, model, config);
}

describe.skipIf(!GAME)('loadVehicle on real data', () => {
  it('resolves vanilla etk800 configs', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const index = new PartIndex(r.vfs);
      const defaults = await load(r.vfs, index, 'etk800');
      report('etk800 defaults', defaults);
      expect(defaults.assembled!.nodes.size).toBeGreaterThan(100);

      const pcs = r.vfs.list('/vehicles/etk800/').filter((f) => /\/vehicles\/etk800\/[^/]+\.pc$/i.test(f.vpath));
      for (const pc of pcs.slice(0, 4)) {
        const v = await load(r.vfs, index, 'etk800', pc.vpath);
        report(pc.vpath, v);
        expect(v.assembled!.beams.length).toBeGreaterThan(100);
      }
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);

  it.skipIf(!MOD)('resolves the police mod patrol config', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    try {
      const index = new PartIndex(r.vfs);
      const v = await load(r.vfs, index, 'etk800', '/vehicles/etk800/854_politi_patrol_A.pc');
      report('854_politi_patrol_A', v);
      const modNodes = [...v.assembled!.nodes.values()].filter((n) => n.partOrigin.includes('politi')).length;
      console.log(`  nodes from politi parts: ${modNodes}`);
      expect(v.assembled!.nodes.size).toBeGreaterThan(100);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
