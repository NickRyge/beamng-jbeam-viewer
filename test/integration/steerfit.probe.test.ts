// Ground truth for relocated-prop orientation: etk800 uses the SAME ref nodes (f5l,f5r,dsh5) and
// baseRotation {-5,0,180} for its in-place wheel (etk800_steer, modelled in place, no baseTranslation)
// and for common wheels steer_01a..05a (modelled at origin, baseTranslation {0,0.6,0}).
// In game they all face the driver the same way, so the correct convention must rotate the common
// wheels' geometry to match etk800_steer's modelled geometry. Compare two geometric axes:
// dish direction (plane normal towards the heavier side) and in-plane centroid offset (spokes).
import { describe, it } from 'vitest';
import { PartIndex } from '../../src/jbeam/index/PartIndex';
import { loadVehicle } from '../../src/jbeam/loadVehicle';
import { rotateBeam, type Vec3 } from '../../src/jbeam/math/nodeTransform';
import { decodeCdae, type CdaeShape } from '../../src/mesh/cdae';
import { MeshIndex } from '../../src/mesh/MeshIndex';
import { mountSources } from '../../src/vfs/mountSources';

const GAME = process.env.BEAMNG_GAME_PATH;
type M3 = number[];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const norm = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1));
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const cols = (x: Vec3, y: Vec3, z: Vec3): M3 => [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
const mul = (a: M3, b: M3): M3 => {
  const r: M3 = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
  return r;
};
const apply = (m: M3, v: Vec3): Vec3 => [m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2], m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2], m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2]];
const tr = (m: M3): M3 => [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!];
const rot = (axis: 'X' | 'Y' | 'Z', deg: number): M3 => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  if (axis === 'X') return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 'Y') return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

/** Local-space features of a flat-ish mesh: dish normal and in-plane centroid direction. */
function features(shape: CdaeShape, object: string): { dish: Vec3; spoke: Vec3 } | undefined {
  const o = shape.objects.find((x) => x.name === object);
  const m = o && shape.meshes[o.startMesh];
  if (!m) return undefined;
  const n = m.verts.length / 3;
  const P: Vec3[] = Array.from({ length: n }, (_, i) => [m.verts[i * 3]!, m.verts[i * 3 + 1]!, m.verts[i * 3 + 2]!]);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of P) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k]!, p[k]!);
    hi[k] = Math.max(hi[k]!, p[k]!);
  }
  const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const thin = ext.indexOf(Math.min(...ext)); // the wheel's axis = thinnest bbox axis
  const c: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const mean: Vec3 = scale(P.reduce<Vec3>((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]), 1 / n);
  const off = sub(mean, c);
  const axis: Vec3 = [0, 0, 0];
  axis[thin] = off[thin]! >= 0 ? 1 : -1;
  const inPlane: Vec3 = [...off] as Vec3;
  inPlane[thin] = 0;
  return { dish: axis, spoke: norm(inPlane) };
}

describe.skipIf(!GAME)('steering wheel orientation fit', () => {
  it('fits relocated-prop rotation convention', async () => {
    const r = await mountSources({ gamePath: GAME, extraMods: [], workspaceFolders: [] });
    try {
      const v = await loadVehicle(new PartIndex(r.vfs), 'etk800', {});
      const nodes = v.assembled!.nodes;
      const P = (id: string) => nodes.get(id)!.pos;
      const ref = P('f5l');
      const xp = P('f5r');
      const yp = P('dsh5');
      const mi = new MeshIndex(r.vfs);
      const ns = await mi.forVehicle('etk800');
      const load = async (name: string) => {
        const f = MeshIndex.find(name, ns);
        return f ? decodeCdae(await f.source.read(f.vpath)) : undefined;
      };
      const etk = (await load('etk800_steer'))!;
      const so = etk.objects.find((o) => o.name === 'etk800_steer')!;
      const q = etk.nodes[so.node]!.rotation;
      const tf = features(etk, 'etk800_steer')!;
      const target = { dish: rotateBeam(tf.dish, q), spoke: rotateBeam(tf.spoke, q) };
      console.log(`etk800_steer world dish ${target.dish.map((x) => x.toFixed(2))} spoke ${target.spoke.map((x) => x.toFixed(2))}`);

      const commons: Array<{ name: string; f: { dish: Vec3; spoke: Vec3 } }> = [];
      for (const name of ['steer_01a', 'steer_02a', 'steer_02b', 'steer_03a', 'steer_04a', 'steer_05a']) {
        const s = await load(name);
        const f = s && features(s, name);
        const node = s?.nodes[s.objects.find((o) => o.name === name)!.node];
        if (f) commons.push({ name, f });
        console.log(`${name}: local dish ${f?.dish} spoke ${f?.spoke.map((x) => x.toFixed(2))} node q=${node?.rotation.map((x) => x.toFixed(2))}`);
      }

      console.log(`f5l ${ref.map((x) => x.toFixed(3))} f5r ${xp.map((x) => x.toFixed(3))} dsh5 ${yp.map((x) => x.toFixed(3))}`);
      console.log(`X raw ${norm(sub(xp, ref)).map((x) => x.toFixed(3))}  Y raw ${norm(sub(yp, ref)).map((x) => x.toFixed(3))}  angle(X,Y)=${((Math.acos(dot(norm(sub(xp, ref)), norm(sub(yp, ref)))) * 180) / Math.PI).toFixed(1)}°`);
      const X = norm(sub(xp, ref));
      const Yr = norm(sub(yp, ref));
      const frames: Record<string, M3> = {};
      {
        const Z1 = norm(cross(Yr, X)); // meshs.lua: nz = ny x nx
        frames['L: X, X×Z, Z=Y×X (left-handed)'] = cols(X, cross(X, Z1), Z1);
        frames['R: X, Z×X, Z=Y×X'] = cols(X, cross(Z1, X), Z1);
        const Z2 = norm(cross(X, Yr));
        frames['R: X, Z×X, Z=X×Y'] = cols(X, cross(Z2, X), Z2);
        frames['L: X, X×Z, Z=X×Y'] = cols(X, cross(X, Z2), Z2);
      }
      for (const [k, f] of Object.entries({ ...frames })) frames[`T(${k})`] = tr(f);
      const b = { X: -5, Y: 0, Z: 180 };
      const axes = ['X', 'Y', 'Z'] as const;
      const orders = ['XZY', 'XYZ', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
      const res: Array<{ label: string; e: number }> = [];
      for (const [fname, F] of Object.entries(frames)) {
        for (const order of orders) {
          for (let signs = 0; signs < 8; signs++) {
            let R: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
            for (const a of order as unknown as Array<'X' | 'Y' | 'Z'>) R = mul(R, rot(a, (signs & (1 << axes.indexOf(a)) ? -1 : 1) * b[a]));
            for (const post of [false, true]) {
              const M = post ? mul(R, F) : mul(F, R);
              let e = 0;
              for (const c of commons) e += 2 - dot(apply(M, c.f.dish), target.dish) - dot(apply(M, c.f.spoke), target.spoke);
              const sg = axes.map((a, i) => (signs & (1 << i) ? '-' : '+') + a).join('');
              res.push({ label: `${fname} | ${order} ${sg} | ${post ? 'R·F' : 'F·R'}`, e: e / commons.length });
            }
          }
        }
      }
      // hypothesis: M = F_R · Rx(-bx)·Rz(-bz)·Ry(by) · Rx(90)  (docs' "-X -Z +Y" + a fixed axis swap)
      {
        const Z = norm(cross(X, Yr));
        const F = cols(X, cross(Z, X), Z);
        const M = mul(mul(F, mul(mul(rot('X', 5), rot('Z', -180)), rot('Y', 0))), rot('X', 90));
        for (const c of commons) {
          const d = apply(M, c.f.dish);
          const s = apply(M, c.f.spoke);
          console.log(
            `HYP ${c.name}: dish ${d.map((x) => x.toFixed(3))} (dot ${dot(d, target.dish).toFixed(4)}), spoke ${s.map((x) => x.toFixed(3))} (dot ${dot(s, target.spoke).toFixed(4)})`,
          );
        }
      }
      // hypothesis 2: M = F_R · Rx(-90) · Rx(-bx)·Rz(-bz)·Ry(by)  (axis swap frame-side, Euler in mesh axes)
      {
        const Z = norm(cross(X, Yr));
        const F = cols(X, cross(Z, X), Z);
        const M = mul(mul(mul(F, rot('X', -90)), mul(rot('X', 5), rot('Z', -180))), rot('Y', 0));
        for (const c of commons) {
          const d = apply(M, c.f.dish);
          const s = apply(M, c.f.spoke);
          console.log(`HYP2 ${c.name}: dish dot ${dot(d, target.dish).toFixed(4)}, spoke dot ${dot(s, target.spoke).toFixed(4)}`);
        }
      }
      res.sort((a, b2) => a.e - b2.e);
      console.log('best (0 = perfect, 4 = opposite):');
      for (const x of res.slice(0, 12)) console.log(`  ${x.e.toFixed(3)}  ${x.label}`);
    } finally {
      r.vfs.dispose();
    }
  }, 120_000);
});
