/**
 * Minimal Collada (.dae) reader for mod meshes, so a fresh Blender export shows without the game
 * compiling it to .cdae first. Produces the same MeshGeometry as the cdae path.
 *
 * Supported: visual_scene node hierarchy with <matrix> (or translate/rotate/scale), instance_geometry
 * with bind_material, mesh <triangles>/<polylist>/<polygons>, inputs VERTEX(POSITION)/NORMAL/
 * TEXCOORD set 0 and 1, library_materials names, up_axis Y_UP -> Z_UP.
 * Conventions match the cdae (verified on vanilla etk800.dae vs etk800.cdae, test/integration/dae.test.ts):
 * - object name = node name
 * - material name = the material's name attribute
 * - V is flipped (v' = 1 - v)
 */
import type { MeshGeometry, MeshGroup } from './geometry';

// ---------------------------------------------------------------- tiny XML DOM
export interface XmlEl {
  name: string;
  attrs: Record<string, string>;
  children: XmlEl[];
  text: string;
}

export class DaeError extends Error {}

/** Parse XML into a DOM (elements, attributes, text; comments/PI/doctype skipped). Fast enough for MB-sized DAEs. */
export function parseXml(src: string): XmlEl {
  const root: XmlEl = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlEl[] = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) {
      const t = src.slice(i, lt);
      if (t.trim()) stack[stack.length - 1]!.text += t;
    }
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith('<?', lt) || src.startsWith('<!', lt)) {
      const e = src.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt < 0) throw new DaeError('Unterminated tag');
    if (src[lt + 1] === '/') {
      stack.pop();
      if (!stack.length) throw new DaeError('Unbalanced closing tag');
      i = gt + 1;
      continue;
    }
    const selfClose = src[gt - 1] === '/';
    const body = src.slice(lt + 1, selfClose ? gt - 1 : gt);
    const m = /^([^\s/>]+)/.exec(body);
    if (!m) throw new DaeError('Bad tag');
    const el: XmlEl = { name: m[1]!, attrs: {}, children: [], text: '' };
    const attrRe = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(body))) el.attrs[a[1]!] = a[3] ?? a[4] ?? '';
    stack[stack.length - 1]!.children.push(el);
    if (!selfClose) stack.push(el);
    i = gt + 1;
  }
  return root;
}

function child(el: XmlEl, name: string): XmlEl | undefined {
  return el.children.find((c) => c.name === name);
}
function children(el: XmlEl, name: string): XmlEl[] {
  return el.children.filter((c) => c.name === name);
}
function find(el: XmlEl, name: string): XmlEl | undefined {
  for (const c of el.children) {
    if (c.name === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return undefined;
}
function numbers(text: string): number[] {
  const out: number[] = [];
  for (const t of text.trim().split(/\s+/)) if (t) out.push(Number(t));
  return out;
}
const ref = (url: string | undefined) => (url ?? '').replace(/^#/, '');

// ---------------------------------------------------------------- matrices (row-major 4x4)
type M4 = number[];
const IDENT: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul4(a: M4, b: M4): M4 {
  const r: M4 = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[i * 4 + k]! * b[k * 4 + j]!;
      r.push(s);
    }
  }
  return r;
}
function nodeLocal(node: XmlEl): M4 {
  let m = IDENT;
  for (const c of node.children) {
    if (c.name === 'matrix') m = mul4(m, numbers(c.text));
    else if (c.name === 'translate') {
      const [x, y, z] = numbers(c.text);
      m = mul4(m, [1, 0, 0, x!, 0, 1, 0, y!, 0, 0, 1, z!, 0, 0, 0, 1]);
    } else if (c.name === 'scale') {
      const [x, y, z] = numbers(c.text);
      m = mul4(m, [x!, 0, 0, 0, 0, y!, 0, 0, 0, 0, z!, 0, 0, 0, 0, 1]);
    } else if (c.name === 'rotate') {
      const [ax, ay, az, deg] = numbers(c.text);
      const l = Math.hypot(ax!, ay!, az!) || 1;
      const [x, y, z] = [ax! / l, ay! / l, az! / l];
      const t = (deg! * Math.PI) / 180;
      const cs = Math.cos(t), sn = Math.sin(t), C = 1 - cs;
      m = mul4(m, [
        x * x * C + cs, x * y * C - z * sn, x * z * C + y * sn, 0,
        y * x * C + z * sn, y * y * C + cs, y * z * C - x * sn, 0,
        z * x * C - y * sn, z * y * C + x * sn, z * z * C + cs, 0,
        0, 0, 0, 1,
      ]);
    }
  }
  return m;
}

// ---------------------------------------------------------------- shape
export interface DaeObject {
  name: string;
  geometryId: string;
  /** row-major world matrix (incl. up-axis conversion and unit scale) */
  world: M4;
  /** instance_material symbol -> material name */
  bind: Map<string, string>;
}

export interface DaeShape {
  doc: XmlEl;
  objects: Map<string, DaeObject>;
  geometries: Map<string, XmlEl>;
}

export function parseDae(text: string): DaeShape {
  const doc = parseXml(text);
  const collada = find(doc, 'COLLADA');
  if (!collada) throw new DaeError('Not a COLLADA document');
  const asset = child(collada, 'asset');
  const up = asset ? (child(asset, 'up_axis')?.text.trim() ?? 'Z_UP') : 'Z_UP';
  const unit = asset ? Number(child(asset, 'unit')?.attrs.meter ?? 1) || 1 : 1;
  // Y_UP -> Z_UP: (x, y, z) -> (x, -z, y)
  const axis: M4 = up === 'Y_UP' ? [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1] : up === 'X_UP' ? [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : IDENT;
  const base = mul4(axis, [unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, 1]);

  const matNames = new Map<string, string>();
  const libMat = child(collada, 'library_materials');
  for (const m of libMat ? children(libMat, 'material') : []) matNames.set(m.attrs.id ?? '', m.attrs.name ?? (m.attrs.id ?? '').replace(/-material$/, ''));

  const geometries = new Map<string, XmlEl>();
  const libGeo = child(collada, 'library_geometries');
  for (const g of libGeo ? children(libGeo, 'geometry') : []) geometries.set(g.attrs.id ?? '', g);

  const objects = new Map<string, DaeObject>();
  const scenes = child(collada, 'library_visual_scenes');
  const walk = (node: XmlEl, parent: M4) => {
    const world = mul4(parent, nodeLocal(node));
    for (const ig of children(node, 'instance_geometry')) {
      const bind = new Map<string, string>();
      for (const im of findAll(ig, 'instance_material')) {
        bind.set(im.attrs.symbol ?? '', matNames.get(ref(im.attrs.target)) ?? ref(im.attrs.target).replace(/-material$/, ''));
      }
      const name = node.attrs.name ?? node.attrs.id ?? ig.attrs.name ?? '';
      if (name && !objects.has(name)) objects.set(name, { name, geometryId: ref(ig.attrs.url), world, bind });
    }
    for (const c of children(node, 'node')) walk(c, world);
  };
  for (const vs of scenes ? children(scenes, 'visual_scene') : []) for (const n of children(vs, 'node')) walk(n, base);
  return { doc, objects, geometries };
}

function findAll(el: XmlEl, name: string, out: XmlEl[] = []): XmlEl[] {
  for (const c of el.children) {
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

/** Object names in a DAE (what flexbodies/props reference). */
export function daeObjectNames(shape: DaeShape): string[] {
  return [...shape.objects.keys()];
}

interface Source {
  data: number[];
  stride: number;
}

function readSources(mesh: XmlEl): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const s of children(mesh, 'source')) {
    const fa = child(s, 'float_array');
    const acc = find(s, 'accessor');
    if (!fa) continue;
    out.set(s.attrs.id ?? '', { data: numbers(fa.text), stride: Number(acc?.attrs.stride ?? 3) || 3 });
  }
  // <vertices id> aliases the POSITION source
  for (const v of children(mesh, 'vertices')) {
    const pos = children(v, 'input').find((i) => i.attrs.semantic === 'POSITION');
    const src = pos && out.get(ref(pos.attrs.source));
    if (src) out.set(v.attrs.id ?? '', src);
  }
  return out;
}

/** Triangles of one object, in the same form as the cdae extractor (shape space). */
export function extractDaeObject(shape: DaeShape, objectName: string): MeshGeometry | undefined {
  const obj = shape.objects.get(objectName);
  if (!obj) return undefined;
  const geo = shape.geometries.get(obj.geometryId);
  const mesh = geo && child(geo, 'mesh');
  if (!mesh) return undefined;
  const sources = readSources(mesh);

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const uvs2: number[] = [];
  const indices: number[] = [];
  const groups: MeshGroup[] = [];
  const vertMap = new Map<string, number>();
  let hasNormals = true;
  let hasUv2 = false;
  const W = obj.world;
  // normal matrix: inverse-transpose of the 3x3; for the usual rigid/uniform transforms the 3x3 itself, renormalised
  const xf = (x: number, y: number, z: number): [number, number, number] => [
    W[0]! * x + W[1]! * y + W[2]! * z + W[3]!,
    W[4]! * x + W[5]! * y + W[6]! * z + W[7]!,
    W[8]! * x + W[9]! * y + W[10]! * z + W[11]!,
  ];
  const nf = (x: number, y: number, z: number): [number, number, number] => {
    const v: [number, number, number] = [W[0]! * x + W[1]! * y + W[2]! * z, W[4]! * x + W[5]! * y + W[6]! * z, W[8]! * x + W[9]! * y + W[10]! * z];
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };

  for (const prim of mesh.children) {
    if (prim.name !== 'triangles' && prim.name !== 'polylist' && prim.name !== 'polygons') continue;
    const inputs = children(prim, 'input').map((i) => ({ semantic: i.attrs.semantic ?? '', offset: Number(i.attrs.offset ?? 0), set: Number(i.attrs.set ?? 0), src: sources.get(ref(i.attrs.source)) }));
    const stride = Math.max(...inputs.map((i) => i.offset)) + 1;
    const vtx = inputs.find((i) => i.semantic === 'VERTEX');
    const nrm = inputs.find((i) => i.semantic === 'NORMAL');
    const tcs = inputs.filter((i) => i.semantic === 'TEXCOORD').sort((a, b) => a.set - b.set);
    const tc0 = tcs[0];
    const tc1 = tcs[1];
    if (!vtx?.src) continue;
    if (!nrm?.src) hasNormals = false;
    if (tc1?.src) hasUv2 = true;
    // polygons: one <p> per polygon; triangles/polylist: one <p>
    const polys: number[][] = [];
    const ps = children(prim, 'p').map((p) => numbers(p.text));
    if (prim.name === 'triangles') {
      const p = ps[0] ?? [];
      for (let k = 0; k + stride * 3 <= p.length; k += stride * 3) polys.push(p.slice(k, k + stride * 3));
    } else if (prim.name === 'polylist') {
      const vc = numbers(child(prim, 'vcount')?.text ?? '');
      const p = ps[0] ?? [];
      let k = 0;
      for (const c of vc) {
        polys.push(p.slice(k, k + c * stride));
        k += c * stride;
      }
    } else for (const p of ps) polys.push(p);

    const start = indices.length;
    const vertexIndex = (poly: number[], corner: number): number => {
      const b = corner * stride;
      const key = poly.slice(b, b + stride).join(',');
      let vi = vertMap.get(key);
      if (vi !== undefined) return vi;
      vi = positions.length / 3;
      vertMap.set(key, vi);
      const pi = poly[b + vtx.offset]! * vtx.src!.stride;
      const d = vtx.src!.data;
      positions.push(...xf(d[pi]!, d[pi + 1]!, d[pi + 2]!));
      if (nrm?.src) {
        const ni = poly[b + nrm.offset]! * nrm.src.stride;
        const nd = nrm.src.data;
        normals.push(...nf(nd[ni]!, nd[ni + 1]!, nd[ni + 2]!));
      } else normals.push(0, 0, 1);
      const uv = (t: typeof tc0, out: number[]) => {
        if (!t?.src) return out.push(0, 0);
        const ti = poly[b + t.offset]! * t.src.stride;
        out.push(t.src.data[ti]!, 1 - t.src.data[ti + 1]!); // DirectX convention, like the cdae
      };
      uv(tc0, uvs);
      uv(tc1, uvs2);
      return vi;
    };
    for (const poly of polys) {
      const corners = poly.length / stride;
      const first = vertexIndex(poly, 0);
      for (let c = 1; c + 1 < corners; c++) indices.push(first, vertexIndex(poly, c), vertexIndex(poly, c + 1));
    }
    const count = indices.length - start;
    if (!count) continue;
    const material = obj.bind.get(prim.attrs.material ?? '') ?? prim.attrs.material ?? '';
    const last = groups[groups.length - 1];
    if (last && last.material === material && last.start + last.count === start) last.count += count;
    else groups.push({ start, count, material });
  }
  if (!indices.length) return undefined;

  // node matrix (column-major, three.js order) and origin, like the cdae path
  const nodeMatrix = [W[0]!, W[4]!, W[8]!, 0, W[1]!, W[5]!, W[9]!, 0, W[2]!, W[6]!, W[10]!, 0, W[3]!, W[7]!, W[11]!, 1];
  return {
    positions: Float32Array.from(positions),
    normals: hasNormals ? Float32Array.from(normals) : new Float32Array(0),
    uvs: Float32Array.from(uvs),
    uvs2: hasUv2 ? Float32Array.from(uvs2) : new Float32Array(0),
    indices: Uint32Array.from(indices),
    groups,
    origin: [W[3]!, W[7]!, W[11]!],
    nodeMatrix,
  };
}
