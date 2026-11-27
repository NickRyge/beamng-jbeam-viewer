/**
 * Port of jbeam/utils.lua getPosAfterNodeRotateOffsetMove, using BeamNG's own conventions:
 * - Euler -> quat follows setQuatFromEuler (MatrixF ZXY intrinsic). Angles are negated degrees.
 * - vec:setRotate(q) computes v - w·t + q×t with t = 2(q×v), i.e. it rotates by the CONJUGATE.
 * - quat:setMul2(a, b) is a·b (Hamilton).
 * Operations are keyed "nodeRotate##", "nodeOffset##", "nodeMove##" (## = optional 1-2 digit
 * order). They run in index order: rotate, then offset, then move. nodeOffset.x is mirrored by
 * the sign of the node's X (centre nodes, x = 0, get no X offset).
 */
import { luaSign, type JDict } from '../util/jtable';

export type Vec3 = [number, number, number];
type Quat = [number, number, number, number]; // x, y, z, w

const RAD = Math.PI / 180;

export function quatFromEuler(x: number, y: number, z: number): Quat {
  x *= 0.5;
  y *= 0.5;
  z *= 0.5;
  const sx = Math.sin(x), cx = Math.cos(x), sy = Math.sin(y), cy = Math.cos(y), sz = Math.sin(z), cz = Math.cos(z);
  return [cz * sx * cy - sz * cx * sy, cz * cx * sy + sz * sx * cy, sz * cx * cy + cz * sx * sy, cz * cx * cy - sz * sx * sy];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** BeamNG LuaVec3:setRotate(q). */
export function rotateBeam(v: Vec3, q: Quat): Vec3 {
  const qv: Vec3 = [q[0], q[1], q[2]];
  const c = cross(qv, v);
  const t: Vec3 = [c[0] * 2, c[1] * 2, c[2] * 2];
  const c2 = cross(qv, t);
  return [v[0] - t[0] * q[3] + c2[0], v[1] - t[1] * q[3] + c2[1], v[2] - t[2] * q[3] + c2[2]];
}

export function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] + a[1] * b[3] + a[2] * b[0] - a[0] * b[2],
    a[3] * b[2] + a[2] * b[3] + a[0] * b[1] - a[1] * b[0],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

type XYZ = { x: number; y: number; z: number; px?: unknown; py?: unknown; pz?: unknown };

function isXYZ(v: unknown): v is XYZ {
  return !!v && typeof v === 'object' && typeof (v as XYZ).x === 'number' && typeof (v as XYZ).y === 'number' && typeof (v as XYZ).z === 'number';
}

function opIndex(key: string, from: number): number {
  const d1 = key.charCodeAt(from);
  const d2 = key.charCodeAt(from + 1);
  let idx = Number.isNaN(d1) ? 0 : d1 - 48;
  if (!Number.isNaN(d2)) idx = idx * 10 + d2 - 48;
  return idx;
}

interface Ops {
  rots: Map<number, XYZ>;
  offsets: Map<number, XYZ>;
  moves: Map<number, XYZ>;
  min: number;
  max: number;
}

function collectOps(data: JDict): Ops | undefined {
  const ops: Ops = { rots: new Map(), offsets: new Map(), moves: new Map(), min: Infinity, max: -Infinity };
  let count = 0;
  for (const key of Object.keys(data)) {
    if (!key.startsWith('node')) continue;
    const v = data[key];
    if (!isXYZ(v)) continue;
    let idx: number;
    if (key.startsWith('nodeRotate')) {
      idx = opIndex(key, 10);
      ops.rots.set(idx, v);
    } else if (key.startsWith('nodeOffset')) {
      if (data.ignoreNodeOffset) continue;
      idx = opIndex(key, 10);
      ops.offsets.set(idx, v);
    } else if (key.startsWith('nodeMove')) {
      idx = opIndex(key, 8);
      ops.moves.set(idx, v);
    } else continue;
    ops.min = Math.min(ops.min, idx);
    ops.max = Math.max(ops.max, idx);
    count++;
  }
  return count ? ops : undefined;
}

/** Final position of a jbeam node row (posX/Y/Z plus inherited node ops). */
export function nodePosition(row: JDict, x: number, y: number, z: number): Vec3 {
  const ops = collectOps(row);
  if (!ops) return [x, y, z];
  const signX = luaSign(x);
  let rot: Quat = [0, 0, 0, 1];
  let hasRot = false;
  let pos: Vec3 = [0, 0, 0];
  const add = (v: Vec3) => {
    pos = [pos[0] + v[0], pos[1] + v[1], pos[2] + v[2]];
  };
  for (let i = ops.min; i <= ops.max; i++) {
    const r = ops.rots.get(i);
    if (r) {
      const px = typeof r.px === 'number' ? r.px : 0;
      const py = typeof r.py === 'number' ? r.py : 0;
      const pz = typeof r.pz === 'number' ? r.pz : 0;
      const q1 = quatFromEuler(-r.x * RAD, -r.y * RAD, -r.z * RAD);
      const pr = rotateBeam([px, py, pz], q1);
      add(rotateBeam([px - pr[0], py - pr[1], pz - pr[2]], rot));
      rot = quatMul(q1, rot);
      hasRot = true;
    }
    const o = ops.offsets.get(i);
    if (o) add(rotateBeam([signX * o.x, o.y, o.z], rot));
    const m = ops.moves.get(i);
    if (m) add(rotateBeam([m.x, m.y, m.z], rot));
  }
  const base: Vec3 = hasRot ? rotateBeam([x, y, z], rot) : [x, y, z];
  return [base[0] + pos[0], base[1] + pos[1], base[2] + pos[2]];
}
