// Flexbody meshes, materials and textures for a real config. Skipped unless BEAMNG_GAME_PATH is set.
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { MaterialIndex } from '../../src/material/MaterialIndex';
import { MeshIndex } from '../../src/mesh/MeshIndex';
import type { MeshDataMsg } from '../../src/protocol/messages';
import { SceneAssets } from '../../src/scene/SceneAssets';
import { LooseDirSource } from '../../src/vfs/LooseDirSource';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

describe.skipIf(!GAME)('flexbody assets on real data', () => {
  it('patrol etk800: meshes, materials, textures', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    const userTemp = MOD ? path.resolve(MOD, '../../../temp') : undefined;
    const cache = userTemp ? await LooseDirSource.open(path.dirname(userTemp) + '/temp', 'cache', -1, 'vehicles') : undefined;
    try {
      const pcPath = MOD ? '/vehicles/etk800/854_politi_patrol_A.pc' : r.vfs.list('/vehicles/etk800/').find((f) => f.vpath.endsWith('.pc'))!.vpath;
      const pc = parsePc((await r.vfs.read(pcPath)).toString('utf8')).config;
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', pc);
      const fbs = v.assembled!.flexbodies;

      const assets = new SceneAssets(r.vfs, new MeshIndex(r.vfs, cache), new MaterialIndex(r.vfs));
      assets.setGlowMap(v.assembled!.glowMap);
      let t = Date.now();
      const prepDiags = await assets.prepare('etk800');
      const tPrep = Date.now() - t;
      const resolved = assets.resolveFlexbodies(fbs);
      const props = v.assembled!.props;
      const rp = assets.resolveFlexbodies(props);
      const lights = props.filter((p) => p.light);
      console.log(
        `props ${props.length}: ${props.length - lights.length} meshes (${rp.keys.filter(Boolean).length} found), ${lights.length} lights; ` +
          `tires drawn: ${fbs.filter((f) => /tire/.test(f.mesh) && (f.nodeCount > 0 || f.wheelBound)).length}`,
      );
      for (const d of rp.diagnostics.slice(0, 8)) console.log(`  PROP ${d.severity.toUpperCase()} ${d.message}`);
      for (const p of props.filter((p) => /politi|spot/i.test(p.partOrigin)).slice(0, 12)) {
        console.log(`  ${p.partOrigin}: ${p.mesh} func=${p.func} target=${p.targetPos?.map((x) => x.toFixed(3)).join(',') ?? 'modelled'}`);
      }
      for (const [k, r2] of rp.refs) resolved.refs.set(k, r2);
      const meshes: MeshDataMsg[] = [];
      const diags = [...prepDiags, ...resolved.diagnostics];
      t = Date.now();
      const materials = await assets.loadMeshes(resolved.refs, (m) => meshes.push(m), diags);
      const tMesh = Date.now() - t;
      diags.push(...assets.materialDiagnostics(materials));

      const verts = meshes.reduce((s, m) => s + m.positions.length / 3, 0);
      const tris = meshes.reduce((s, m) => s + m.indices.length / 3, 0);
      console.log(
        `flexbodies ${fbs.length} (shown in game: ${fbs.filter((f) => f.nodeCount > 0).length}), unique meshes ${resolved.refs.size}, loaded ${meshes.length}, ` +
          `${verts} verts, ${tris} tris, materials ${materials.size}; prepare ${tPrep} ms, meshes ${tMesh} ms`,
      );
      for (const d of diags.slice(0, 25)) console.log(`  ${d.severity.toUpperCase()} ${d.message}`);

      // geometry sits where the nodes are (sanity check for transforms)
      const nb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const n of v.assembled!.nodes.values()) for (let k = 0; k < 3; k++) {
        nb[k] = Math.min(nb[k]!, n.pos[k]!);
        nb[k + 3] = Math.max(nb[k + 3]!, n.pos[k]!);
      }
      const mb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      const body = meshes.filter((m) => /etk800_body|etk800_hood|etk800_roof/.test(m.key));
      for (const m of body) for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) {
        mb[k] = Math.min(mb[k]!, m.positions[i + k]!);
        mb[k + 3] = Math.max(mb[k + 3]!, m.positions[i + k]!);
      }
      console.log(`node bbox ${nb.map((x) => x.toFixed(2)).join(' ')}\nbody mesh bbox ${mb.map((x) => x.toFixed(2)).join(' ')} (${body.length} meshes)`);

      // textures: every referenced map parses
      const texPaths = new Set<string>();
      for (const name of materials) {
        const m = assets.material(name);
        for (const p of Object.values(m?.maps ?? {})) if (p) texPaths.add(p);
      }
      const formats = new Map<string, number>();
      const errors: string[] = [];
      t = Date.now();
      let bytes = 0;
      for (const p of texPaths) {
        const tex = await assets.texture(p);
        const key = tex.kind === 'compressed' ? `${tex.format}${tex.srgb ? '-srgb' : ''}` : tex.kind;
        formats.set(key, (formats.get(key) ?? 0) + 1);
        if (tex.kind === 'error') errors.push(`${p}: ${tex.message}`);
        if (tex.kind === 'compressed') bytes += tex.mips.reduce((s, m) => s + m.length, 0);
      }
      console.log(`textures ${texPaths.size} in ${Date.now() - t} ms, ${(bytes / 1048576).toFixed(1)} MB, formats ${JSON.stringify(Object.fromEntries(formats))}`);
      for (const e of errors) console.log('  TEXTURE ERROR ' + e);

      expect(meshes.length).toBeGreaterThan(50);
      expect(errors).toEqual([]);
    } finally {
      r.vfs.dispose();
    }
  }, 180_000);

  it('skin templates: a config without a skin gets one per skinnable slot; an equipped skin gets none', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    try {
      const index = new PartIndex(r.vfs);
      const assets = new SceneAssets(r.vfs, new MeshIndex(r.vfs), new MaterialIndex(r.vfs));
      await assets.prepare('etk800');
      // slot defaults: no paint_design skin
      const plain = await loadVehicle(index, 'etk800', {});
      expect(plain.skins.some((s) => s.slot === 'skin')).toBe(false);
      assets.setSkins(plain.skins);
      const t = assets.skinTemplate('etk800');
      console.log('etk800 skin template:', t?.name, t?.layer2?.maps.opacity);
      expect(t?.name).toMatch(/^etk800\.skin\./);
      expect(t?.layer2?.uv.baseColor).toBe(1);
      expect(assets.skinTemplate('no_such_material')).toBeUndefined();
      if (MOD) {
        const pc = parsePc((await r.vfs.read('/vehicles/etk800/854_politi_patrol_A.pc')).toString('utf8')).config;
        assets.setSkins((await loadVehicle(index, 'etk800', pc)).skins);
        expect(assets.skinTemplate('etk800')).toBeUndefined();
      }
    } finally {
      r.vfs.dispose();
    }
  }, 180_000);
});
