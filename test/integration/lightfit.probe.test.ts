// Which local axis does a SPOTLIGHT prop shine along? Ground truth: low/high beams point forward
// (-Y in BeamNG), reverse lights point backward (+Y). Test every local axis under the prop formulas.
import { describe, it } from 'vitest';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { apply3, globalPropRotation, relocatedPropRotation } from '../../src/jbeam/math/propTransform';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const AXES: Record<string, [number, number, number]> = {
  '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1],
};

describe.skipIf(!GAME)('light direction', () => {
  it('fits', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const index = new PartIndex(r.vfs);
      for (const model of ['etk800', 'vivace', 'van', 'pickup']) {
        const v = await loadVehicle(index, model, {});
        const lights = v.assembled!.props.filter((p) => p.mesh === 'SPOTLIGHT');
        const score: Record<string, { local: number; global: number }> = {};
        let nLocal = 0;
        let nGlobal = 0;
        const samples: string[] = [];
        for (const p of lights) {
          // ground truth by POSITION: front lights shine forward (-y), rear lights backward (+y)
          const y = p.targetPos?.[1] ?? 0;
          const want = y < -1.2 ? -1 : y > 1.2 ? 1 : 0;
          if (model === 'van' || model === 'etk800') {
            console.log(`   ${model} ${p.func} pos=${p.targetPos?.map((x) => x.toFixed(2))} G=${JSON.stringify(p.baseRotationGlobal)} L=${JSON.stringify(p.baseRotation)} hasBTG=${!!p.baseTranslationGlobal}`);
          }
          if (!want) continue;
          const global = !!(p.baseTranslationGlobal && p.baseRotationGlobal);
          const M = global ? globalPropRotation(p.baseRotationGlobal!) : relocatedPropRotation(p.refPos, p.xPos, p.yPos, p.baseRotation);
          if (global) nGlobal++;
          else nLocal++;
          for (const [name, a] of Object.entries(AXES)) {
            const d = apply3(M, a);
            score[name] ??= { local: 0, global: 0 };
            if (d[1] * want > 0.5) score[name]![global ? 'global' : 'local']++;
          }
          if (samples.length < 4) samples.push(`${p.func} ${global ? 'G' : 'L'} base=${JSON.stringify(global ? p.baseRotationGlobal : p.baseRotation)}`);
        }
        console.log(`${model}: ${nLocal} local-frame + ${nGlobal} global-rotation beam/reverse lights; samples: ${samples.join(' | ')}`);
        for (const [k, s] of Object.entries(score)) console.log(`   axis ${k}: local ${s.local}/${nLocal}  global ${s.global}/${nGlobal}`);
      }
    } finally {
      r.vfs.dispose();
    }
  }, 180_000);

  it.skipIf(!process.env.BEAMNG_MOD_PATH)('local-frame lights (police mod)', async () => {
    const { parsePc } = await import('../../src/config/PcFile');
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [process.env.BEAMNG_MOD_PATH!] });
    try {
      const pc = parsePc((await r.vfs.read('/vehicles/etk800/854_politi_patrol_A.pc')).toString('utf8')).config;
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', pc);
      const score: Record<string, number> = {};
      let n = 0;
      for (const p of v.assembled!.props.filter((x) => x.mesh === 'SPOTLIGHT' && !x.baseRotationGlobal && x.baseTranslation)) {
        const y = p.targetPos![1];
        const want = y < -1.2 ? -1 : y > 1.2 ? 1 : 0;
        console.log(`   ${p.func} pos=${p.targetPos!.map((x) => x.toFixed(2))} base=${JSON.stringify(p.baseRotation)} refs=${p.idRef},${p.idX},${p.idY}`);
        if (!want) continue;
        n++;
        const M = relocatedPropRotation(p.refPos, p.xPos, p.yPos, p.baseRotation);
        for (const [name, a] of Object.entries(AXES)) if (apply3(M, a)[1] * want > 0.5) score[name] = (score[name] ?? 0) + 1;
      }
      console.log(`local lights with front/rear truth: ${n}; axis scores ${JSON.stringify(score)}`);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
