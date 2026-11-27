import { describe, it } from 'vitest';
import { parseSjson } from '../../src/jbeam/parse/sjson';
import { mountSources } from '../../src/vfs/mountSources';
const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;
describe.skipIf(!GAME)('material flags', () => {
  it('translucent materials in etk800 + common + mod', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: MOD ? [MOD] : [] });
    try {
      const counts = new Map<string, number>();
      const examples: string[] = [];
      for (const ns of ['/vehicles/etk800/', '/vehicles/common/']) {
        for (const f of r.vfs.list(ns).filter((x) => /materials\.json$/i.test(x.vpath))) {
          const root = parseSjson((await f.source.read(f.vpath)).toString('utf8'), { spans: false }).value as Record<string, Record<string, unknown>>;
          for (const [k, m] of Object.entries(root ?? {})) {
            if (!m || typeof m !== 'object' || m.translucent !== true) continue;
            const s0 = (Array.isArray(m.Stages) ? m.Stages[0] : {}) as Record<string, unknown>;
            const key = `zwrite=${m.translucentZWrite} blend=${m.translucentBlendOp} alphaTest=${m.alphaTest} opacityMap=${!!s0.opacityMap} baseA=${Array.isArray(s0.baseColorFactor) ? s0.baseColorFactor[3] : '-'} ver=${m.version}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
            if (examples.length < 25 && ns.includes('etk800')) examples.push(`${k}: ${key}`);
          }
        }
      }
      console.log([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => `${n}x ${k}`).join('\n'));
      console.log('etk800 examples:\n' + examples.join('\n'));
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
