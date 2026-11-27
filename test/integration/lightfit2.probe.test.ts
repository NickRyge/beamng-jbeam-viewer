// Full fit of the baseRotationGlobal convention for lights (order + signs), with three constraints:
// 1) front lights point forward (-y), rear lights backward (+y)
// 2) lights on the car's sides (signals/markers, |y| small) point outward (sign of x)
// 3) head/tail/reverse/brake lights are roughly horizontal (|dir.z| < 0.35)
import { describe, it } from 'vitest';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { apply3, mul3, rotX, rotY, rotZ, type M3 } from '../../src/jbeam/math/propTransform';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const R = { X: rotX, Y: rotY, Z: rotZ };

describe.skipIf(!GAME)('light convention fit', () => {
  it('fits', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const index = new PartIndex(r.vfs);
      type S = { g: { x: number; y: number; z: number }; pos: [number, number, number]; func: string };
      const samples: S[] = [];
      for (const model of ['etk800', 'vivace', 'van', 'pickup', 'bastion', 'covet', 'fullsize', 'midsize', 'sunburst2', 'lansdale', 'roamer']) {
        try {
          const v = await loadVehicle(index, model, {});
          for (const p of v.assembled?.props ?? []) {
            if (p.mesh === 'SPOTLIGHT' && p.baseRotationGlobal && p.targetPos) samples.push({ g: p.baseRotationGlobal, pos: p.targetPos as [number, number, number], func: p.func });
          }
        } catch {
          /* model missing */
        }
      }
      const orders = ['YZX', 'XZY', 'XYZ', 'YXZ', 'ZXY', 'ZYX'];
      const res: Array<{ label: string; ok: number; n: number; detail: string }> = [];
      for (const order of orders) {
        for (let s = 0; s < 8; s++) {
          const sg = { X: s & 1 ? -1 : 1, Y: s & 2 ? -1 : 1, Z: s & 4 ? -1 : 1 };
          let ok = 0;
          let n = 0;
          let fb = 0, side = 0, flat = 0, nfb = 0, nside = 0, nflat = 0;
          for (const smp of samples) {
            let M: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
            for (const a of order as unknown as Array<'X' | 'Y' | 'Z'>) M = mul3(M, R[a](sg[a] * smp.g[a.toLowerCase() as 'x' | 'y' | 'z']));
            const d = apply3(M, [0, 1, 0]);
            const [x, y] = smp.pos;
            if (y < -1.2 || y > 1.2) {
              nfb++;
              if (d[1] * Math.sign(y) > 0.3) fb++;
              if (/beam|brake|reverse|tail|fog/i.test(smp.func) && !/plate|license/i.test(smp.func)) {
                nflat++;
                if (Math.abs(d[2]) < 0.35) flat++;
              }
            } else if (Math.abs(x) > 0.6 && /signal/i.test(smp.func)) {
              nside++;
              if (d[0] * Math.sign(x) > 0.3) side++;
            }
          }
          ok = fb + side + flat;
          n = nfb + nside + nflat;
          res.push({ label: `${order} X${sg.X > 0 ? '+' : '-'} Y${sg.Y > 0 ? '+' : '-'} Z${sg.Z > 0 ? '+' : '-'}`, ok, n, detail: `fwd/back ${fb}/${nfb} sideways-out ${side}/${nside} horizontal ${flat}/${nflat}` });
        }
      }
      res.sort((a, b) => b.ok - a.ok);
      console.log(`samples ${samples.length}`);
      for (const x of res.slice(0, 10)) console.log(`  ${x.ok}/${x.n}  ${x.label}  (${x.detail})`);
    } finally {
      r.vfs.dispose();
    }
  }, 300_000);
});
