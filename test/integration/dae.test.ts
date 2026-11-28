// The DAE reader must produce what the game's compiled .cdae contains: vanilla etk800 ships both.
// Skipped unless BEAMNG_GAME_PATH is set.
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeCdae } from '../../src/mesh/cdae';
import { extractDaeObject, parseDae } from '../../src/mesh/dae';
import { extractObject, type MeshGeometry } from '../../src/mesh/geometry';
import { ZipSource } from '../../src/vfs/ZipSource';

const GAME = process.env.BEAMNG_GAME_PATH;

function bbox(a: Float32Array, comps: number): number[] {
  const lo = new Array(comps).fill(Infinity);
  const hi = new Array(comps).fill(-Infinity);
  for (let i = 0; i < a.length; i += comps) for (let k = 0; k < comps; k++) {
    lo[k] = Math.min(lo[k], a[i + k]!);
    hi[k] = Math.max(hi[k], a[i + k]!);
  }
  return [...lo, ...hi];
}

describe.skipIf(!GAME)('DAE reader vs compiled CDAE (vanilla etk800)', () => {
  it('matches geometry, UVs, triangle counts and material names', async () => {
    const zip = await ZipSource.open(path.join(GAME!, 'content/vehicles/etk800.zip'), 'game', 0);
    try {
      const t0 = Date.now();
      const dae = parseDae((await zip.read('/vehicles/etk800/etk800.dae')).toString('utf8'));
      const t1 = Date.now();
      const cdae = decodeCdae(await zip.read('/vehicles/etk800/etk800.cdae'));
      console.log(`parsed 46 MB etk800.dae in ${t1 - t0} ms: ${dae.objects.size} objects (cdae: ${cdae.objects.length})`);
      const names = ['etk800_sunvisor_L', 'etk800_sunvisor_R', 'etk800_steer', 'etk800_driveshaft', 'etk800_hood', 'etk800_gaspedal', 'etk_radtube_v8'];
      for (const name of names) {
        const a = extractDaeObject(dae, name);
        const b = extractObject(cdae, name);
        expect(a, `${name} in dae`).toBeDefined();
        expect(b, `${name} in cdae`).toBeDefined();
        const cmp = (x: MeshGeometry, y: MeshGeometry) => ({
          pos: bbox(x.positions, 3).map((v, i) => Math.abs(v - bbox(y.positions, 3)[i]!)),
          uv: bbox(x.uvs, 2).map((v, i) => Math.abs(v - bbox(y.uvs, 2)[i]!)),
          tris: [x.indices.length / 3, y.indices.length / 3],
          mats: [[...new Set(x.groups.map((g) => g.material))].sort(), [...new Set(y.groups.map((g) => g.material))].sort()],
          origin: x.origin.map((v, i) => Math.abs(v - y.origin[i]!)),
        });
        const c = cmp(a!, b!);
        console.log(`${name}: tris dae/cdae ${c.tris.join('/')}, max pos diff ${Math.max(...c.pos).toExponential(1)}, uv diff ${Math.max(...c.uv).toExponential(1)}, mats ${JSON.stringify(c.mats[0])}`);
        expect(Math.max(...c.pos), `${name} positions`).toBeLessThan(1e-3);
        expect(Math.max(...c.uv), `${name} UVs`).toBeLessThan(1e-3);
        expect(Math.max(...c.origin), `${name} origin`).toBeLessThan(1e-3);
        expect(c.tris[0], `${name} triangles`).toBe(c.tris[1]);
        expect(c.mats[0], `${name} materials`).toEqual(c.mats[1]);
      }
    } finally {
      zip.dispose();
    }
  }, 180_000);

  // the police mod's own Blender exports vs the game's compiled cache of them (temp/vehicles/**.cdae)
  it.skipIf(!process.env.BEAMNG_MOD_PATH)('matches the game cache for every mod .dae', async () => {
    const fs = await import('node:fs');
    const mod = process.env.BEAMNG_MOD_PATH!;
    const temp = path.resolve(mod, '../../../temp');
    const daes = fs.readdirSync(path.join(mod, 'vehicles'), { recursive: true }).map(String).filter((f) => f.toLowerCase().endsWith('.dae'));
    let compared = 0;
    for (const rel of daes) {
      const cdaePath = path.join(temp, 'vehicles', rel.replace(/\.dae$/i, '.cdae'));
      if (!fs.existsSync(cdaePath)) continue;
      const dae = parseDae(fs.readFileSync(path.join(mod, 'vehicles', rel), 'utf8'));
      const cdae = decodeCdae(fs.readFileSync(cdaePath));
      for (const o of cdae.objects) {
        const b = extractObject(cdae, o.name);
        if (!b) continue;
        const a = extractDaeObject(dae, o.name);
        expect(a, `${rel}: ${o.name}`).toBeDefined();
        const dp = Math.max(...bbox(a!.positions, 3).map((v, i) => Math.abs(v - bbox(b.positions, 3)[i]!)));
        const du = Math.max(...bbox(a!.uvs, 2).map((v, i) => Math.abs(v - bbox(b.uvs, 2)[i]!)));
        expect(dp, `${rel}: ${o.name} positions`).toBeLessThan(1e-3);
        expect(du, `${rel}: ${o.name} UVs`).toBeLessThan(1e-3);
        expect(a!.indices.length, `${rel}: ${o.name} triangles`).toBe(b.indices.length);
        compared++;
      }
    }
    console.log(`compared ${compared} mod objects against the game's compiled cache`);
    expect(compared).toBeGreaterThan(10);
  }, 120_000);
});
