// Where does baseRotation.y go? Vanilla steering wheels (y = 0) fixed M = F·Rx(-x)·Rz(-z)·[Ry?]·Rx(90).
// The police spotlight (y = -177.1, z = -45) stands UP on the roof in game while its stand mesh is
// modelled hanging below the origin (local -Z). So M·(0,0,-1) must point world-up (+Z).
import { describe, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { apply3, mul3, propRotationFrame, rotX, rotY, rotZ, type M3 } from '../../src/jbeam/math/propTransform';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
const MOD = process.env.BEAMNG_MOD_PATH;

describe.skipIf(!GAME || !MOD)('spotlight y placement', () => {
  it('fits', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [MOD!] });
    try {
      const pc = parsePc((await r.vfs.read('/vehicles/etk800/854_politi_patrol_A.pc')).toString('utf8')).config;
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', pc);
      const p = v.assembled!.props.find((x) => x.mesh === 'NRM_spotlight_Stand')!;
      console.log(`refs ${p.idRef}=${p.refPos.map((x) => x.toFixed(3))} ${p.idX}=${p.xPos.map((x) => x.toFixed(3))} ${p.idY}=${p.yPos.map((x) => x.toFixed(3))} base=${JSON.stringify(p.baseRotation)}`);
      const F = propRotationFrame(p.refPos, p.xPos, p.yPos);
      console.log(`frame X ${[F[0], F[3], F[6]].map((x) => x!.toFixed(3))} Y ${[F[1], F[4], F[7]].map((x) => x!.toFixed(3))} Z ${[F[2], F[5], F[8]].map((x) => x!.toFixed(3))}`);
      const b = p.baseRotation!;
      const X = rotX(-b.x);
      const Z = rotZ(-b.z);
      const cands: Record<string, M3> = {};
      for (const ys of [1, -1]) {
        const Y = rotY(ys * b.y);
        const tag = ys > 0 ? '+y' : '-y';
        cands[`X Z Y(${tag}) C`] = mul3(mul3(mul3(X, Z), Y), rotX(90));
        cands[`Y(${tag}) X Z C`] = mul3(mul3(mul3(Y, X), Z), rotX(90));
        cands[`X Y(${tag}) Z C`] = mul3(mul3(mul3(X, Y), Z), rotX(90));
        cands[`X Z C Y(${tag})`] = mul3(mul3(mul3(X, Z), rotX(90)), Y);
        cands[`X Z C Ylocal?(${tag}) [C·Ry about mesh axis]`] = mul3(mul3(X, Z), mul3(rotX(90), rotY(ys * b.y)));
        // hypothesis 2: fixed axis swap on the FRAME side, Euler in mesh axes
        cands[`H2: Cneg X Z Y(${tag})`] = mul3(mul3(mul3(rotX(-90), X), Z), Y);
        const Zl = rotZ(ys * b.y);
        cands[`X Z C Rz-mesh(${tag})`] = mul3(mul3(mul3(X, Z), rotX(90)), Zl);
      }
      for (const [name, R] of Object.entries(cands)) {
        const M = mul3(F, R);
        const stand = apply3(M, [0, 0, -1]);
        const fwd = apply3(M, [0, 1, 0]);
        console.log(`${name.padEnd(42)} stand(-Z local) -> ${stand.map((x) => x.toFixed(3))}  up=${stand[2].toFixed(3)}   local +Y -> ${fwd.map((x) => x.toFixed(2))}`);
      }
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
