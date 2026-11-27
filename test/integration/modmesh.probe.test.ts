// Probe: every mesh the police mod uses on the patrol ETK800, and every object in the mod's shapes.
import * as path from 'node:path';
import { describe, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { decodeCdae } from '../../src/mesh/cdae';
import { extractObject } from '../../src/mesh/geometry';
import { MeshIndex } from '../../src/mesh/MeshIndex';
import { LooseDirSource } from '../../src/vfs/LooseDirSource';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

describe.skipIf(!GAME || !MOD)('mod mesh probe', () => {
  it('patrol etk800', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    const cache = await LooseDirSource.open(path.resolve(MOD!, '../../../temp'), 'cache', -1, 'vehicles');
    try {
      const pc = parsePc((await r.vfs.read('/vehicles/etk800/854_politi_patrol_A.pc')).toString('utf8')).config;
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', pc);
      const mi = new MeshIndex(r.vfs, cache);
      const ns = await mi.forVehicle('etk800');
      const modFiles = new Set<string>();
      const uses = [
        ...v.assembled!.flexbodies.map((f) => ({ kind: 'flex', mesh: f.mesh, part: f.partOrigin, extra: `groups=${f.groups} n=${f.nodeCount}` })),
        ...v.assembled!.props.filter((p) => !p.light).map((p) => ({ kind: 'prop', mesh: p.mesh, part: p.partOrigin, extra: `func=${p.func} target=${p.targetPos?.map((x) => x.toFixed(3))} base=${JSON.stringify(p.baseRotation)}` })),
      ];
      for (const u of uses) {
        const ref = MeshIndex.find(u.mesh, ns);
        const isMod = /politi|nrm_|hansch|spot/i.test(u.part + u.mesh) || ref?.daeVpath;
        if (!isMod) continue;
        if (ref) modFiles.add(ref.vpath);
        console.log(`${u.kind} ${u.mesh} [${u.part}] ${u.extra} -> ${ref ? `${ref.vpath}${ref.daeVpath ? ' (compiled cache)' : ''}` : 'NOT FOUND'}`);
      }
      for (const f of modFiles) {
        const ref = [...ns.flatMap((n) => [...n.objects.values()])].find((x) => x.vpath === f)!;
        const shape = decodeCdae(await ref.source.read(f));
        console.log(`\n=== ${f}: ${shape.objects.length} objects, details ${shape.details.map((d) => `${d.name}:${d.size}`).join(',')}`);
        for (const o of shape.objects) {
          const n = shape.nodes[o.node]!;
          const g = extractObject(shape, o.name);
          let bb = 'no geometry';
          if (g) {
            const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
            for (let i = 0; i < g.positions.length; i += 3) for (let k = 0; k < 3; k++) {
              b[k] = Math.min(b[k]!, g.positions[i + k]!);
              b[k + 3] = Math.max(b[k + 3]!, g.positions[i + k]!);
            }
            bb = `bbox ${b.map((x) => x.toFixed(3)).join(' ')} tris ${g.indices.length / 3}`;
          }
          const meshes = Array.from({ length: o.numMeshes }, (_, k) => shape.meshes[o.startMesh + k]?.type ?? 'null').join(',');
          const used = uses.some((u) => u.mesh === o.name) ? 'USED' : 'unused';
          console.log(`  ${used} ${o.name} node=${n.name} parent=${n.parent} q=${n.rotation.map((x) => x.toFixed(3))} t=${n.translation.map((x) => x.toFixed(3))} meshes=[${meshes}] ${bb}`);
        }
      }
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
