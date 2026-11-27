/**
 * Turns one object of a decoded .cdae into a triangle list in shape space:
 * - picks the most detailed visible LOD,
 * - triangulates strips/fans,
 * - applies the node hierarchy's default transforms.
 * Torque/BeamNG quaternions rotate by the conjugate (verified against etk800.dae node matrices),
 * the same convention as `rotateBeam`.
 */
import { rotateBeam, type Vec3 } from '../jbeam/math/nodeTransform';
import type { CdaeShape } from './cdae';

export interface MeshGroup {
  start: number;
  count: number;
  /** Material name as stored in the shape (matches materials.json `mapTo`), '' = none. */
  material: string;
}

export interface MeshGeometry {
  positions: Float32Array;
  /** Empty when the shape has none (the webview computes them). */
  normals: Float32Array;
  uvs: Float32Array;
  /** Second UV set (tverts2), empty if the mesh has none. */
  uvs2: Float32Array;
  indices: Uint32Array;
  groups: MeshGroup[];
  /** World position of the object's origin (its node chain). Props relocate meshes relative to this. */
  origin: [number, number, number];
  /** Column-major 4x4 of the node chain (object-local -> shape space). Relocated props undo it. */
  nodeMatrix: number[];
}

/** Index into shape.meshes for the object's best visible LOD, or -1. */
function pickMesh(shape: CdaeShape, objIndex: number): number {
  const obj = shape.objects[objIndex]!;
  const details = [...shape.details].filter((d) => d.size >= 0).sort((a, b) => b.size - a.size);
  for (const d of details) {
    if (d.objectDetail < 0 || d.objectDetail >= obj.numMeshes) continue;
    const mi = obj.startMesh + d.objectDetail;
    if (shape.meshes[mi]) return mi;
  }
  // no detail table match: first non-null mesh of the object
  for (let k = 0; k < obj.numMeshes; k++) if (shape.meshes[obj.startMesh + k]) return obj.startMesh + k;
  return -1;
}

function worldTransform(shape: CdaeShape, nodeIndex: number): Array<{ q: [number, number, number, number]; t: Vec3 }> {
  const chain: Array<{ q: [number, number, number, number]; t: Vec3 }> = [];
  let n = nodeIndex;
  let guard = 0;
  while (n >= 0 && n < shape.nodes.length && guard++ < 256) {
    const node = shape.nodes[n]!;
    chain.push({ q: node.rotation, t: node.translation });
    n = node.parent;
  }
  return chain; // local first, root last
}

function applyChain(v: Vec3, chain: Array<{ q: [number, number, number, number]; t: Vec3 }>, translate: boolean): Vec3 {
  let p = v;
  for (const { q, t } of chain) {
    p = rotateBeam(p, q);
    if (translate) p = [p[0] + t[0], p[1] + t[1], p[2] + t[2]];
  }
  return p;
}

export function extractObject(shape: CdaeShape, objectName: string): MeshGeometry | undefined {
  const objIndex = shape.objects.findIndex((o) => o.name === objectName);
  if (objIndex < 0) return undefined;
  const mi = pickMesh(shape, objIndex);
  if (mi < 0) return undefined;
  const mesh = shape.meshes[mi]!;
  const vcount = mesh.vertsPerFrame > 0 ? mesh.vertsPerFrame : mesh.verts.length / 3;

  // triangulate primitives into a fresh index list, grouped by material
  const indices: number[] = [];
  const groups: MeshGroup[] = [];
  for (const p of mesh.primitives) {
    const start = indices.length;
    const src = mesh.indices;
    if (p.type === 'triangles') {
      for (let i = 0; i + 2 < p.numElements; i += 3) indices.push(src[p.start + i]!, src[p.start + i + 1]!, src[p.start + i + 2]!);
    } else if (p.type === 'strip') {
      for (let i = 0; i + 2 < p.numElements; i++) {
        const a = src[p.start + i]!, b = src[p.start + i + 1]!, c = src[p.start + i + 2]!;
        if (a === b || b === c || a === c) continue;
        if (i % 2 === 0) indices.push(a, b, c);
        else indices.push(b, a, c);
      }
    } else {
      for (let i = 1; i + 1 < p.numElements; i++) indices.push(src[p.start]!, src[p.start + i]!, src[p.start + i + 1]!);
    }
    const count = indices.length - start;
    if (!count) continue;
    const material = p.matIndex >= 0 ? (shape.materials[p.matIndex] ?? '') : '';
    const last = groups[groups.length - 1];
    if (last && last.material === material && last.start + last.count === start) last.count += count;
    else groups.push({ start, count, material });
  }

  const chain = worldTransform(shape, shape.objects[objIndex]!.node);
  const identity = chain.every(({ q, t }) => Math.abs(q[3]) > 0.999999 && t.every((x) => x === 0));
  const positions = new Float32Array(vcount * 3);
  const hasNormals = mesh.norms.length >= vcount * 3;
  const normals = new Float32Array(hasNormals ? vcount * 3 : 0);
  for (let i = 0; i < vcount; i++) {
    const v: Vec3 = [mesh.verts[i * 3]!, mesh.verts[i * 3 + 1]!, mesh.verts[i * 3 + 2]!];
    const p = identity ? v : applyChain(v, chain, true);
    positions.set(p, i * 3);
    if (hasNormals) {
      const n: Vec3 = [mesh.norms[i * 3]!, mesh.norms[i * 3 + 1]!, mesh.norms[i * 3 + 2]!];
      normals.set(identity ? n : applyChain(n, chain, false), i * 3);
    }
  }
  const uvs = mesh.tverts.length >= vcount * 2 ? mesh.tverts.slice(0, vcount * 2) : new Float32Array(vcount * 2);
  const uvs2 = mesh.tverts2.length >= vcount * 2 ? mesh.tverts2.slice(0, vcount * 2) : new Float32Array(0);
  const origin = applyChain([0, 0, 0], chain, true);
  const ex = applyChain([1, 0, 0], chain, false);
  const ey = applyChain([0, 1, 0], chain, false);
  const ez = applyChain([0, 0, 1], chain, false);
  const nodeMatrix = [...ex, 0, ...ey, 0, ...ez, 0, ...origin, 1];
  return { positions, normals, uvs, uvs2, indices: Uint32Array.from(indices), groups, origin, nodeMatrix };
}
