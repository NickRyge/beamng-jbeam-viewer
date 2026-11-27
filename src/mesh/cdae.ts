/**
 * Decoder for BeamNG ".cdae" (cached Collada, TSShape v31 as MessagePack).
 * Spec: https://documentation.beamng.com/modding/file_formats/cdae/ (+ cdae_dump_info.py)
 *
 * Layout:
 * - int32 version (low byte = 31)
 * - uint32 headerSize
 * - msgpack header map {info, compression, bodysize, objectNames}
 * - body (zstd if header.compression)
 *
 * The body is one msgpack stream read in a fixed order. Vectors are (size, elemSize, bin) with
 * little-endian element data. See docs/cdae.md.
 */
import { decodeMulti } from '@msgpack/msgpack';
import { decompress as zstdDecompress } from 'fzstd';

export interface CdaeHeader {
  version: number;
  exporterVersion: number;
  compression: boolean;
  bodySize: number;
  objectNames: string[];
  /** Offset of the body in the file. */
  bodyOffset: number;
}

export interface CdaePrimitive {
  start: number;
  numElements: number;
  /** -1 = no material */
  matIndex: number;
  type: 'triangles' | 'strip' | 'fan';
}

export interface CdaeMesh {
  type: number; // 0 standard, 1 skin, 3 sorted
  verts: Float32Array;
  tverts: Float32Array;
  tverts2: Float32Array;
  colors: Uint8Array;
  norms: Float32Array;
  primitives: CdaePrimitive[];
  indices: Uint32Array;
  vertsPerFrame: number;
}

export interface CdaeNode {
  name: string;
  parent: number;
  /** Default local transform (rotation as quaternion x,y,z,w; Torque convention). */
  rotation: [number, number, number, number];
  translation: [number, number, number];
}

export interface CdaeObject {
  name: string;
  node: number;
  startMesh: number;
  numMeshes: number;
}

export interface CdaeDetail {
  name: string;
  subShape: number;
  objectDetail: number;
  size: number;
}

export interface CdaeShape {
  header: CdaeHeader;
  nodes: CdaeNode[];
  objects: CdaeObject[];
  details: CdaeDetail[];
  meshes: Array<CdaeMesh | null>;
  materials: string[];
}

export class CdaeError extends Error {}

/** Read only the header (cheap: needs the first 8 + headerSize bytes). Returns undefined if more bytes are needed. */
export function readCdaeHeader(buf: Uint8Array): CdaeHeader | undefined {
  if (buf.length < 8) return undefined;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = dv.getInt32(0, true);
  if ((version & 0xff) !== 31) throw new CdaeError(`Unsupported cdae version ${version & 0xff} (expected 31)`);
  const headerSize = dv.getUint32(4, true);
  if (buf.length < 8 + headerSize) return undefined;
  const raw = [...decodeMulti(buf.subarray(8, 8 + headerSize))][0] as Record<string, unknown>;
  if (!raw || typeof raw !== 'object') throw new CdaeError('cdae header is not a map');
  return {
    version: version & 0xff,
    exporterVersion: version >>> 16,
    compression: raw.compression === true,
    bodySize: typeof raw.bodysize === 'number' ? raw.bodysize : 0,
    objectNames: Array.isArray(raw.objectNames) ? raw.objectNames.filter((s): s is string => typeof s === 'string') : [],
    bodyOffset: 8 + headerSize,
  };
}

/** Sequential reader over the body's msgpack stream. */
class Stream {
  private readonly it: Iterator<unknown>;
  constructor(bytes: Uint8Array) {
    this.it = decodeMulti(bytes)[Symbol.iterator]();
  }
  next(label: string): unknown {
    const r = this.it.next();
    if (r.done) throw new CdaeError(`Unexpected end of cdae body at ${label}`);
    return r.value;
  }
  tryNext(): unknown {
    const r = this.it.next();
    return r.done ? undefined : r.value;
  }
  num(label: string): number {
    const v = this.next(label);
    if (typeof v === 'number') return v;
    if (typeof v === 'bigint') return Number(v);
    throw new CdaeError(`Expected number at ${label}, got ${typeof v}`);
  }
  str(label: string): string {
    const v = this.next(label);
    if (typeof v !== 'string') throw new CdaeError(`Expected string at ${label}`);
    return v;
  }
  floats(label: string, n: number): number[] {
    const v = this.next(label);
    if (Array.isArray(v)) return v.map(Number);
    if (v instanceof Uint8Array && v.byteLength === n * 4) {
      const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
      return Array.from({ length: n }, (_, i) => dv.getFloat32(i * 4, true));
    }
    throw new CdaeError(`Expected ${n} floats at ${label}`);
  }
  /** pack_vector: size, elemSize, data */
  vector(label: string): { size: number; elemSize: number; data: Uint8Array } {
    const size = this.num(`${label}.size`);
    const elemSize = this.num(`${label}.elemSize`);
    const data = this.next(`${label}.data`);
    if (!(data instanceof Uint8Array)) throw new CdaeError(`Expected bin at ${label}.data`);
    if (data.byteLength < size * elemSize) throw new CdaeError(`${label}: ${data.byteLength} bytes < ${size}×${elemSize}`);
    return { size, elemSize, data };
  }
}

/** Copy into an aligned typed array (bin slices are not 4-byte aligned). */
function f32(v: { size: number; elemSize: number; data: Uint8Array }, comps: number): Float32Array {
  const out = new Float32Array(v.size * comps);
  const dv = new DataView(v.data.buffer, v.data.byteOffset, v.data.byteLength);
  const per = v.elemSize / 4;
  for (let i = 0; i < v.size; i++) for (let c = 0; c < comps; c++) out[i * comps + c] = dv.getFloat32((i * per + c) * 4, true);
  return out;
}

function i32s(v: { size: number; elemSize: number; data: Uint8Array }): Int32Array {
  const n = (v.size * v.elemSize) / 4;
  const out = new Int32Array(n);
  const dv = new DataView(v.data.buffer, v.data.byteOffset, v.data.byteLength);
  for (let i = 0; i < n; i++) out[i] = dv.getInt32(i * 4, true);
  return out;
}

function quat16(v: { size: number; elemSize: number; data: Uint8Array }, i: number): [number, number, number, number] {
  const dv = new DataView(v.data.buffer, v.data.byteOffset, v.data.byteLength);
  const o = i * 8;
  const s = 1 / 32767;
  return [dv.getInt16(o, true) * s, dv.getInt16(o + 2, true) * s, dv.getInt16(o + 4, true) * s, dv.getInt16(o + 6, true) * s];
}

const PRIM_TYPES: CdaePrimitive['type'][] = ['triangles', 'strip', 'fan', 'triangles'];

function readMesh(s: Stream, i: number): CdaeMesh | null {
  const type = s.num(`mesh[${i}].type`);
  if (type === 4) return null;
  s.num('numFrames');
  s.num('numMatFrames');
  const parentMesh = s.num('parentMesh');
  s.floats('bounds', 6);
  s.floats('center', 3);
  s.num('radius');
  const verts = s.vector('verts');
  const tverts = s.vector('tverts');
  const tverts2 = s.vector('tverts2');
  const colors = s.vector('colors');
  const norms = s.vector('norms');
  s.vector('encodedNorms');
  const prims = s.vector('primitives');
  const indices = s.vector('indices');
  s.vector('tangents');
  const vertsPerFrame = s.num('vertsPerFrame');
  s.num('flags');
  if (type === 1) {
    // skin mesh extras
    if (parentMesh < 0) {
      s.vector('initialVerts');
      s.vector('initialNorms');
    }
    s.vector('initialTransforms');
    if (parentMesh < 0) {
      s.vector('vertexIndex');
      s.vector('boneIndex');
      s.vector('weight');
      s.vector('nodeIndex');
    }
  }

  const p = i32s(prims);
  const primitives: CdaePrimitive[] = [];
  for (let k = 0; k + 2 < p.length; k += 3) {
    const mat = p[k + 2]! >>> 0;
    primitives.push({
      start: p[k]!,
      numElements: p[k + 1]!,
      matIndex: mat & 0x10000000 ? -1 : mat & 0x0fffffff,
      type: PRIM_TYPES[(mat >>> 30) & 3]!,
    });
  }
  let idx: Uint32Array;
  if (indices.elemSize === 2) {
    idx = new Uint32Array(indices.size);
    const dv = new DataView(indices.data.buffer, indices.data.byteOffset, indices.data.byteLength);
    for (let k = 0; k < indices.size; k++) idx[k] = dv.getUint16(k * 2, true);
  } else {
    idx = Uint32Array.from(i32s(indices), (x) => x >>> 0);
  }
  return {
    type,
    verts: f32(verts, 3),
    tverts: f32(tverts, 2),
    tverts2: f32(tverts2, 2),
    colors: colors.data.slice(0, colors.size * colors.elemSize),
    norms: f32(norms, 3),
    primitives,
    indices: idx,
    vertsPerFrame,
  };
}

/** Decode a whole .cdae file. */
export function decodeCdae(file: Uint8Array): CdaeShape {
  const header = readCdaeHeader(file);
  if (!header) throw new CdaeError('Truncated cdae header');
  let body = file.subarray(header.bodyOffset);
  if (header.compression) body = zstdDecompress(body);
  const s = new Stream(body);

  s.num('smallestVisibleSize');
  s.num('smallestVisibleDL');
  s.num('radius');
  s.num('tubeRadius');
  s.floats('center', 3);
  s.floats('bounds', 6);
  const nodesV = s.vector('nodes');
  const objectsV = s.vector('objects');
  for (const l of ['subShapeFirstNode', 'subShapeFirstObject', 'subShapeNumNodes', 'subShapeNumObjects']) s.vector(l);
  const defRot = s.vector('defaultRotations');
  const defTrans = s.vector('defaultTranslations');
  for (const l of [
    'nodeRotations',
    'nodeTranslations',
    'nodeUniformScales',
    'nodeAlignedScales',
    'nodeArbitraryScaleFactors',
    'nodeArbitraryScaleRots',
    'groundTranslations',
    'groundRotations',
    'objectStates',
    'triggers',
  ])
    s.vector(l);
  const detailsV = s.vector('details');

  const nameCount = s.num('names.size');
  const names: string[] = [];
  for (let i = 0; i < nameCount; i++) names.push(s.str('name'));

  const meshCount = s.num('meshes.size');
  const meshes: Array<CdaeMesh | null> = [];
  for (let i = 0; i < meshCount; i++) meshes.push(readMesh(s, i));

  const seqCount = s.num('sequences.size');
  for (let i = 0; i < seqCount; i++) {
    for (let k = 0; k < 15; k++) s.next('sequence field');
    for (let k = 0; k < 6; k++) s.next('sequence integer set');
  }

  const materials: string[] = [];
  const matCount = s.tryNext();
  if (typeof matCount === 'number') {
    for (let i = 0; i < matCount; i++) {
      materials.push(s.str('material.name'));
      for (let k = 0; k < 6; k++) s.next('material field');
    }
  }

  const ni = i32s(nodesV);
  const dt = f32(defTrans, 3);
  const nodes: CdaeNode[] = [];
  for (let i = 0; i < nodesV.size; i++) {
    nodes.push({
      name: names[ni[i * 5]!] ?? '',
      parent: ni[i * 5 + 1]!,
      rotation: quat16(defRot, i),
      translation: [dt[i * 3]!, dt[i * 3 + 1]!, dt[i * 3 + 2]!],
    });
  }
  const oi = i32s(objectsV);
  const objects: CdaeObject[] = [];
  for (let i = 0; i < objectsV.size; i++) {
    objects.push({ name: names[oi[i * 6]!] ?? '', numMeshes: oi[i * 6 + 1]!, startMesh: oi[i * 6 + 2]!, node: oi[i * 6 + 3]! });
  }
  const details: CdaeDetail[] = [];
  const ddv = new DataView(detailsV.data.buffer, detailsV.data.byteOffset, detailsV.data.byteLength);
  for (let i = 0; i < detailsV.size; i++) {
    const o = i * detailsV.elemSize;
    details.push({
      name: names[ddv.getInt32(o, true)] ?? '',
      subShape: ddv.getInt32(o + 4, true),
      objectDetail: ddv.getInt32(o + 8, true),
      size: ddv.getFloat32(o + 12, true),
    });
  }
  return { header, nodes, objects, details, meshes, materials };
}
