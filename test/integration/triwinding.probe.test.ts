// Probe: which side of a jbeam triangle is its "front"? For body-shell triangles of vanilla cars, count how
// often n = (p2 - p1) x (p3 - p1) points away from the vehicle's node centroid. A clear majority settles the
// convention the viewer uses to colour front (outside) vs back faces.
import { describe, expect, it } from 'vitest';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;

describe.skipIf(!GAME || !process.env.BEAMNG_PROBES)('triangle winding probe', () => {
  it('body triangles: does (p2-p1)x(p3-p1) point outward?', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    const index = new PartIndex(r.vfs);
    let out = 0;
    let all = 0;
    for (const model of ['etk800', 'vivace', 'pickup', 'covet', 'sunburst2', 'bastion', 'midsize', 'van']) {
      const v = await loadVehicle(index, model, {});
      const a = v.assembled;
      if (!a) continue;
      const nodes = [...a.nodes.values()];
      const c = [0, 1, 2].map((k) => nodes.reduce((s, n) => s + n.pos[k]!, 0) / nodes.length);
      let o = 0;
      let n = 0;
      for (const t of a.triangles) {
        if (!/body/i.test(t.partOrigin)) continue;
        const [p1, p2, p3] = [t.id1, t.id2, t.id3].map((id) => a.nodes.get(id)!.pos);
        const u = [p2![0] - p1![0], p2![1] - p1![1], p2![2] - p1![2]];
        const w = [p3![0] - p1![0], p3![1] - p1![1], p3![2] - p1![2]];
        const nn = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
        const m = [0, 1, 2].map((k) => (p1![k]! + p2![k]! + p3![k]!) / 3 - c[k]!);
        const d = nn[0]! * m[0]! + nn[1]! * m[1]! + nn[2]! * m[2]!;
        if (d > 0) o++;
        n++;
      }
      console.log(`${model}: ${a.triangles.length} triangles, body ${n}, outward ${n ? ((100 * o) / n).toFixed(1) : '-'}%`);
      out += o;
      all += n;
    }
    console.log(`all: outward ${((100 * out) / all).toFixed(1)}% of ${all}`);
    expect(all).toBeGreaterThan(100);
    r.vfs.dispose();
  }, 300_000);
});
