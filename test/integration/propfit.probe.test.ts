// Empirically determine how prop baseRotation + ref frame relate to the modelled (cdae node) orientation.
import { describe, it } from 'vitest';
import { parsePc } from '../../src/config/PcFile';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { rotateBeam, type Vec3 } from '../../src/jbeam/math/nodeTransform';
import { decodeCdae } from '../../src/mesh/cdae';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
type M3 = number[]; // row-major 3x3

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const cols = (x: Vec3, y: Vec3, z: Vec3): M3 => [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
const mul = (a: M3, b: M3): M3 => {
  const r: M3 = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return r;
};
const rot = (axis: 'X' | 'Y' | 'Z', deg: number): M3 => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  if (axis === 'X') return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 'Y') return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
const dist = (a: M3, b: M3) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]!) ** 2, 0));

describe.skipIf(!GAME)('prop fit', () => {
  it('etk800', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const pc = parsePc((await r.vfs.read('/vehicles/etk800/844_150_A.pc')).toString('utf8')).config;
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', pc);
      const shape = decodeCdae(await r.vfs.read('/vehicles/etk800/etk800.cdae'));
      const samples: Array<{ name: string; target: M3; prop: NonNullable<typeof v.assembled>['props'][number] }> = [];
      for (const p of v.assembled!.props) {
        const obj = shape.objects.find((o) => o.name === p.mesh);
        if (!obj) continue;
        const q = shape.nodes[obj.node]!.rotation;
        if (Math.abs(q[3]) > 0.9999) continue;
        const target = cols(rotateBeam([1, 0, 0], q), rotateBeam([0, 1, 0], q), rotateBeam([0, 0, 1], q));
        samples.push({ name: p.mesh, target, prop: p });
        console.log(`${p.mesh} func=${p.func} ref=${p.idRef},${p.idX},${p.idY} base=${JSON.stringify(p.baseRotation)} bt=${JSON.stringify(p.baseTranslation)}`);
      }
      const frames: Record<string, (p: (typeof samples)[number]['prop']) => M3> = {
        'Z=Y×X,Y=Z×X': (p) => {
          const X = norm(sub(p.xPos, p.refPos));
          const Z = norm(cross(norm(sub(p.yPos, p.refPos)), X));
          return cols(X, cross(Z, X), Z);
        },
        'Z=Y×X,Y=X×Z': (p) => {
          const X = norm(sub(p.xPos, p.refPos));
          const Z = norm(cross(norm(sub(p.yPos, p.refPos)), X));
          return cols(X, cross(X, Z), Z);
        },
        'Z=X×Y,Y=Z×X': (p) => {
          const X = norm(sub(p.xPos, p.refPos));
          const Z = norm(cross(X, norm(sub(p.yPos, p.refPos))));
          return cols(X, cross(Z, X), Z);
        },
      };
      const tr = (m: M3): M3 => [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!];
      for (const [k, f] of Object.entries({ ...frames })) frames[`T(${k})`] = (p) => tr(f(p));
      const axes = ['X', 'Y', 'Z'] as const;
      const orders = [
        ['X', 'Z', 'Y'], ['X', 'Y', 'Z'], ['Y', 'X', 'Z'], ['Y', 'Z', 'X'], ['Z', 'X', 'Y'], ['Z', 'Y', 'X'],
      ] as const;
      const results: Array<{ label: string; score: number }> = [];
      for (const [fname, frame] of Object.entries(frames)) {
        for (const order of orders) {
          for (let signs = 0; signs < 8; signs++) {
            for (const post of [false, true]) {
              let score = 0;
              for (const s of samples) {
                const b = s.prop.baseRotation ?? { x: 0, y: 0, z: 0 };
                const ang = { X: b.x, Y: b.y, Z: b.z };
                let R: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
                order.forEach((a, i) => {
                  const sign = signs & (1 << axes.indexOf(a)) ? -1 : 1;
                  R = mul(R, rot(a, sign * ang[a]));
                });
                const F = frame(s.prop);
                const M = post ? mul(R, F) : mul(F, R);
                score += Math.min(dist(M, s.target), dist(tr(M), s.target));
              }
              const sg = axes.map((a, i) => (signs & (1 << i) ? '-' : '+') + a).join('');
              results.push({ label: `${fname} | order ${order.join('')} signs ${sg} | ${post ? 'R·F' : 'F·R'}`, score });
            }
          }
        }
      }
      // per-sample: which candidates reproduce EACH prop on its own?
      for (const s of samples) {
        const per: Array<{ label: string; e: number }> = [];
        for (const [fname, frame] of Object.entries(frames)) {
          for (const order of orders) {
            for (let signs = 0; signs < 8; signs++) {
              const b = s.prop.baseRotation ?? { x: 0, y: 0, z: 0 };
              const ang = { X: b.x, Y: b.y, Z: b.z };
              let R: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
              order.forEach((a) => {
                const sign = signs & (1 << axes.indexOf(a)) ? -1 : 1;
                R = mul(R, rot(a, sign * ang[a]));
              });
              const M = mul(frame(s.prop), R);
              const sg = axes.map((a, i) => (signs & (1 << i) ? '-' : '+') + a).join('');
              per.push({ label: `${fname} ${order.join('')} ${sg}`, e: dist(M, s.target) });
            }
          }
        }
        per.sort((a, b) => a.e - b.e);
        console.log(`  ${s.name}: best ${per.slice(0, 3).map((p) => `${p.e.toFixed(3)} [${p.label}]`).join(' | ')}`);
      }
      results.sort((a, b) => a.score - b.score);
      console.log(`samples ${samples.length}; best fits:`);
      for (const r2 of results.slice(0, 8)) console.log(`  ${r2.score.toFixed(4)}  ${r2.label}`);
      console.log(`identity-frame baseline (keep modelled orientation) = 0 by definition`);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
