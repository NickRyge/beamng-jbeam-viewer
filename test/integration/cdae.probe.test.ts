// Probe a real .cdae and print its structure. Skipped unless BEAMNG_GAME_PATH is set.
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeCdae } from '../../src/mesh/cdae';
import { ZipSource } from '../../src/vfs/ZipSource';

const GAME = process.env.BEAMNG_GAME_PATH;

describe.skipIf(!GAME)('cdae probe', () => {
  it('decodes etk800.cdae', async () => {
    const zip = await ZipSource.open(path.join(GAME!, 'content/vehicles/etk800.zip'), 'game', 0);
    try {
      const t0 = Date.now();
      const buf = await zip.read('/vehicles/etk800/etk800.cdae');
      const t1 = Date.now();
      const shape = decodeCdae(buf);
      const t2 = Date.now();
      console.log(`read ${t1 - t0} ms, decode ${t2 - t1} ms; v${shape.header.version} exp${shape.header.exporterVersion} compressed=${shape.header.compression}`);
      console.log(`nodes ${shape.nodes.length}, objects ${shape.objects.length}, meshes ${shape.meshes.length}, materials ${shape.materials.length}, headerNames ${shape.header.objectNames.length}`);
      console.log('details:', shape.details.map((d) => `${d.name}(ss${d.subShape},od${d.objectDetail},size${d.size})`).join(' '));
      for (const n of shape.nodes.filter((n) => /steer|visor|needle|gauge|wiper|driveshaft|pedal/i.test(n.name))) {
        console.log(`  NODE ${n.name} parent=${n.parent} r=${n.rotation.map((v) => v.toFixed(3))} t=${n.translation.map((v) => v.toFixed(3))}`);
      }
      const steer = shape.objects.find((o) => o.name === 'etk800_steer');
      const sm = steer ? shape.meshes[steer.startMesh] : undefined;
      if (sm) {
        const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let i = 0; i < sm.verts.length; i += 3) for (let k = 0; k < 3; k++) {
          b[k] = Math.min(b[k]!, sm.verts[i + k]!);
          b[k + 3] = Math.max(b[k + 3]!, sm.verts[i + k]!);
        }
        console.log(`  etk800_steer local vert bbox ${b.map((x) => x.toFixed(3)).join(' ')}`);
      }
      const nonIdentity = shape.nodes.filter((n) => Math.abs(n.rotation[3]) < 0.9999 || n.translation.some((v) => Math.abs(v) > 1e-6));
      console.log(`nodes with non-identity default transform: ${nonIdentity.length}`, nonIdentity.slice(0, 5).map((n) => `${n.name} r=${n.rotation.map((v) => v.toFixed(3))} t=${n.translation.map((v) => v.toFixed(3))}`));
      const meshTypes = new Map<string, number>();
      for (const m of shape.meshes) meshTypes.set(String(m?.type ?? 'null'), (meshTypes.get(String(m?.type ?? 'null')) ?? 0) + 1);
      console.log('mesh types', Object.fromEntries(meshTypes));
      for (const o of shape.objects.slice(0, 4)) {
        const m = shape.meshes[o.startMesh];
        console.log(
          `obj ${o.name} node=${shape.nodes[o.node]?.name} meshes=${o.numMeshes}`,
          m ? `verts=${m.verts.length / 3} uv=${m.tverts.length / 2} norms=${m.norms.length / 3} idx=${m.indices.length} prims=${JSON.stringify(m.primitives.slice(0, 3))} vpf=${m.vertsPerFrame}` : 'null',
        );
      }
      console.log('materials:', shape.materials.slice(0, 12).join(', '));
      expect(shape.objects.length).toBeGreaterThan(10);
      expect(shape.header.objectNames.length).toBeGreaterThan(0);
    } finally {
      zip.dispose();
    }
  }, 60_000);
});
