/**
 * Turns the unified root part into renderable data: the tableSchema.process + nodeBeam.process
 * steps of the game's loader, limited to the sections the viewer uses.
 */
import type { Diagnostics } from '../Diagnostics';
import { flexbodyTransform, nodePosition, type MeshTransform, type Vec3 } from '../math/nodeTransform';
import { globalPropRotation, lightDirection, relocatedPropRotation } from '../math/propTransform';
import { processTable, type Row } from '../resolve/tableSchema';
import { getSrc, isPlainObject, type JDict, type SrcRef } from '../util/jtable';

export interface JNode {
  id: string;
  pos: Vec3;
  /** posX/Y/Z as written in the row, before node ops (the editor writes these). */
  written: Vec3;
  /** The row's node ops (nodeRotate.., nodeOffset.., nodeMove.., ignoreNodeOffset): nodePosition(ops, ...written) = pos. */
  ops: JDict;
  group: string[];
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface JBeam {
  id1: string;
  id2: string;
  /** Scalar properties of the row after scope modifiers and vehicle options (beamSpring, beamType, ...). */
  props: Record<string, string | number | boolean>;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface JFlexbody {
  mesh: string;
  groups: string[];
  /** Number of nodes in those groups. The game skips flexbodies with 0 (they are listed but not drawn). */
  nodeCount: number;
  /** Bound to nodes that wheel sections generate at load (tires); drawn in game even though nodeCount is 0 here. */
  wheelBound: boolean;
  transform: MeshTransform;
  /** [[from, to], …] material renames */
  materialOverride: Array<[string, string]>;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export type XYZ = { x: number; y: number; z: number };

export interface JProp {
  func: string;
  /** Mesh object name, or "SPOTLIGHT" / "POINTLIGHT". */
  mesh: string;
  idRef: string;
  idX: string;
  idY: string;
  /** Final positions of the three ref nodes. */
  refPos: Vec3;
  xPos: Vec3;
  yPos: Vec3;
  baseRotation?: XYZ;
  baseTranslation?: XYZ;
  /** Already moved by node ops, like the game does. */
  baseTranslationGlobal?: Vec3;
  baseRotationGlobal?: XYZ;
  /**
   * Where the mesh origin (or the light) goes at rest. Undefined = keep the modelled position
   * (verified: the game keeps the modelled pose of in-place props at func 0).
   */
  targetPos?: Vec3;
  /** Row-major 3x3 rest orientation of the mesh's local geometry (relocated props only). */
  targetRot?: number[];
  /** dir: unit vector the light shines along (BeamNG space) */
  light?: { innerAngle: number; outerAngle: number; range: number; color: [number, number, number]; brightness: number; dir: Vec3 };
  materialOverride: Array<[string, string]>;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

/** A collision / aero triangle (`triangles` rows, and `quads` split in two like nodeBeam.processQuads). */
export interface JTriangle {
  id1: string;
  id2: string;
  id3: string;
  /** Scalar row properties after scope modifiers and vehicle options (dragCoef, triangleType, ...). */
  props: Record<string, string | number | boolean>;
  /** Made from a `quads` row (its second half has id3, id4, id1). */
  fromQuad: boolean;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface AssembledVehicle {
  props: JProp[];
  nodes: Map<string, JNode>;
  beams: JBeam[];
  triangles: JTriangle[];
  flexbodies: JFlexbody[];
  /**
   * glowMap: mesh material slot -> material used when the light is off. Light meshes use
   * placeholder material names that only the glowMap section maps to real materials.
   */
  glowMap: Map<string, { off?: string; on?: string; onIntense?: string }>;
  /** Vehicle-level scalar options (tableSchema moves top-level scalars here). */
  options: JDict;
}

/**
 * A point in a prop's ref frame (props page): X towards idX, Y towards idY, Z = Y × X (as in
 * meshs.lua translationWorldToPropAxis; the docs' example: X right, Y down, Z backwards).
 * Spotlights give x/y as fractions of the distance to idX/idY ("xnorm"), everything else in metres.
 */
export function propFramePoint(ref: Vec3, xp: Vec3, yp: Vec3, t: XYZ, fractional: boolean): Vec3 {
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]) || 1;
  const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dx = sub(xp, ref);
  const dy = sub(yp, ref);
  const X = scale(dx, 1 / len(dx));
  const Zr = cross(scale(dy, 1 / len(dy)), X);
  const Z = scale(Zr, 1 / len(Zr));
  const Y = cross(X, Z); // in-plane, towards idY, perpendicular to X
  const ox = fractional ? scale(dx, t.x) : scale(X, t.x);
  const oy = fractional ? scale(dy, t.y) : scale(Y, t.y);
  const oz = scale(Z, t.z);
  return [ref[0] + ox[0] + oy[0] + oz[0], ref[1] + ox[1] + oy[1] + oz[1], ref[2] + ox[2] + oy[2] + oz[2]];
}

/** meshs.lua parseColor: {r,g,b,a} in 0-255 or "#RRGGBBAA". Default white for the gizmo. */
function parseLightColor(v: unknown): [number, number, number] {
  if (isPlainObject(v) && typeof v.r === 'number') return [v.r / 255, Number(v.g ?? 0) / 255, Number(v.b ?? 0) / 255];
  if (typeof v === 'string' && v.length > 7 && v.startsWith('#')) {
    const h = v.slice(1);
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  return [1, 1, 1];
}

function groups(v: unknown): string[] {
  if (typeof v === 'string') return v ? [v] : [];
  if (Array.isArray(v)) return v.filter((g): g is string => typeof g === 'string' && g !== '');
  return [];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Section rows after tableSchema (undefined if absent/invalid). */
function rowsOf(vehicle: JDict, section: string, options: JDict, diag: Diagnostics): Row[] {
  const s = vehicle[section];
  if (!Array.isArray(s) || s.length === 0) return [];
  const rows = processTable(s, options, diag, section);
  return rows ? [...rows.values()] : [];
}

export function assemble(vehicle: JDict, diag: Diagnostics): AssembledVehicle {
  // tableSchema.process: top-level scalars become vehicle options, inherited by every row
  const options: JDict = {};
  for (const [k, v] of Object.entries(vehicle)) {
    if (typeof v !== 'object' || v === null) options[k] = v;
  }

  const nodes = new Map<string, JNode>();
  for (const row of rowsOf(vehicle, 'nodes', options, diag)) {
    const id = row.name;
    const src = getSrc(row);
    if (typeof id !== 'string' && typeof id !== 'number') continue;
    const { posX, posY, posZ } = row;
    if (typeof posX !== 'number' || typeof posY !== 'number' || typeof posZ !== 'number') {
      diag.warn(`Node "${id}" has no numeric position`, src);
      continue;
    }
    if (nodes.has(String(id))) {
      diag.warn(`Node "${id}" is defined again (part ${str(row.partOrigin)}); the later definition wins`, src);
    }
    const ops: JDict = {};
    for (const k of Object.keys(row)) if (/^node(Rotate|Offset|Move)/.test(k) || k === 'ignoreNodeOffset') ops[k] = row[k];
    nodes.set(String(id), {
      id: String(id),
      pos: nodePosition(row, posX, posY, posZ),
      written: [posX, posY, posZ],
      ops,
      group: groups(row.group),
      partOrigin: str(row.partOrigin),
      partPath: str(row.partPath),
      src,
    });
  }

  const beams: JBeam[] = [];
  let missing = 0;
  for (const row of rowsOf(vehicle, 'beams', options, diag)) {
    const a = row['id1:'];
    const b = row['id2:'];
    if ((typeof a !== 'string' && typeof a !== 'number') || (typeof b !== 'string' && typeof b !== 'number')) continue;
    const id1 = String(a);
    const id2 = String(b);
    if (!nodes.has(id1) || !nodes.has(id2)) {
      if (missing++ < 50) diag.warn(`Beam ${id1}-${id2} references a missing node; the game drops it`, getSrc(row));
      continue;
    }
    const props: JBeam['props'] = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === 'id1:' || k === 'id2:' || k === 'partOrigin' || k === 'partPath') continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') props[k] = v;
    }
    beams.push({ id1, id2, props, partOrigin: str(row.partOrigin), partPath: str(row.partPath), src: getSrc(row) });
  }
  if (missing > 50) diag.warn(`…and ${missing - 50} more beams with missing nodes`);

  // triangles + quads (nodeBeam.processQuads: tri1 = 1,2,3; tri2 = 3,4,1; same properties)
  const triangles: JTriangle[] = [];
  const scalarProps = (row: Row, skip: string[]) => {
    const props: JTriangle['props'] = {};
    for (const [k, v] of Object.entries(row)) {
      if (skip.includes(k) || k === 'partOrigin' || k === 'partPath') continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') props[k] = v;
    }
    return props;
  };
  let badTris = 0;
  const addTri = (row: Row, ids: unknown[], fromQuad: boolean, props: JTriangle['props']) => {
    const src = getSrc(row);
    if (!ids.every((x) => typeof x === 'string' || typeof x === 'number')) return;
    const [a, b, c] = ids.map(String) as [string, string, string];
    if (!nodes.has(a) || !nodes.has(b) || !nodes.has(c)) {
      if (badTris++ < 50) diag.warn(`Triangle ${a}-${b}-${c} references a missing node`, src);
      return;
    }
    if (a === b || b === c || a === c) diag.error(`Degenerate collision triangle ${a}, ${b}, ${c} (the game logs this as an error)`, src);
    triangles.push({ id1: a, id2: b, id3: c, props, fromQuad, partOrigin: str(row.partOrigin), partPath: str(row.partPath), src });
  };
  for (const row of rowsOf(vehicle, 'triangles', options, diag)) {
    addTri(row, [row['id1:'], row['id2:'], row['id3:']], false, scalarProps(row, ['id1:', 'id2:', 'id3:']));
  }
  for (const row of rowsOf(vehicle, 'quads', options, diag)) {
    const props = scalarProps(row, ['id1:', 'id2:', 'id3:', 'id4:']);
    addTri(row, [row['id1:'], row['id2:'], row['id3:']], true, props);
    addTri(row, [row['id3:'], row['id4:'], row['id1:']], true, props);
  }

  // group -> node count, for flexbody binding
  const groupCount = new Map<string, number>();
  for (const n of nodes.values()) for (const g of n.group) groupCount.set(g, (groupCount.get(g) ?? 0) + 1);
  // Wheel sections generate nodes at load (pressureWheels.lua etc.). Those nodes take the row's
  // group/hubGroup/hubcapGroup, so flexbodies on those groups (tires!) are bound in game.
  const wheelGroups = new Set<string>();
  for (const section of ['pressureWheels', 'hubWheels', 'hubWheelsTSV', 'hubWheelsTSI', 'monoHubWheels', 'wheels']) {
    for (const row of rowsOf(vehicle, section, options, diag)) {
      for (const k of ['group', 'hubGroup', 'hubcapGroup']) for (const g of groups(row[k])) wheelGroups.add(g);
    }
  }

  const flexbodies: JFlexbody[] = [];
  for (const row of rowsOf(vehicle, 'flexbodies', options, diag)) {
    const mesh = row.mesh;
    if (typeof mesh !== 'string' || !mesh) continue;
    const groupList = groups(row['[group]:']);
    const nodeCount = groupList.reduce((s, g) => s + (groupCount.get(g) ?? 0), 0);
    const wheelBound = groupList.some((g) => wheelGroups.has(g));
    const src = getSrc(row);
    if (nodeCount === 0 && !wheelBound) {
      diag.info(`Flexbody "${mesh}" has no nodes in group(s) ${groupList.join(', ') || '(none)'}; the game does not show it`, src);
    }
    const mo: Array<[string, string]> = [];
    if (Array.isArray(row.materialOverride)) {
      for (const pair of row.materialOverride) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') mo.push([pair[0], pair[1]]);
      }
      if (mo.length === 0 && row.materialOverride.length === 2 && typeof row.materialOverride[0] === 'string') {
        diag.error(`Flexbody "${mesh}": materialOverride must be an array of [from, to] pairs`, src);
      }
    }
    flexbodies.push({
      mesh,
      groups: groupList,
      nodeCount,
      wheelBound,
      transform: flexbodyTransform(row),
      materialOverride: mo,
      partOrigin: str(row.partOrigin),
      partPath: str(row.partPath),
      src,
    });
  }

  const props: JProp[] = [];
  const xyz = (v: unknown): XYZ | undefined => {
    if (!isPlainObject(v)) return undefined;
    const n = (k: string) => (typeof v[k] === 'number' ? (v[k] as number) : Number(v[k] ?? 0) || 0);
    return { x: n('x'), y: n('y'), z: n('z') };
  };
  for (const row of rowsOf(vehicle, 'props', options, diag)) {
    const src = getSrc(row);
    const mesh = typeof row.mesh === 'string' ? row.mesh : '';
    const ids = [row['idRef:'], row['idX:'], row['idY:']].map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : ''));
    if (!mesh) continue;
    if (ids.some((i) => !i)) {
      diag.warn(`Prop "${mesh}": idRef/idX/idY not set; the game skips it`, src);
      continue;
    }
    const nn = ids.map((i) => nodes.get(i));
    if (nn.some((n) => !n)) {
      diag.warn(`Prop "${mesh}" references missing node(s) ${ids.filter((_, k) => !nn[k]).join(', ')}; skipped`, src);
      continue;
    }
    if (row.disabled === true) continue;
    const btg = xyz(row.baseTranslationGlobal);
    const isLight = mesh === 'SPOTLIGHT' || mesh === 'POINTLIGHT';
    const mo: Array<[string, string]> = [];
    if (Array.isArray(row.materialOverride)) {
      for (const pair of row.materialOverride) if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') mo.push([pair[0], pair[1]]);
    }
    const refPos = nn[0]!.pos;
    const bt = xyz(row.baseTranslation);
    let targetPos: Vec3 | undefined = btg ? nodePosition(row, btg.x, btg.y, btg.z) : undefined;
    if (!targetPos && bt) targetPos = propFramePoint(refPos, nn[1]!.pos, nn[2]!.pos, bt, isLight);
    if (!targetPos && isLight) targetPos = refPos;
    // relocated props are oriented by the ref frame + baseRotation (see math/propTransform.ts)
    let targetRot: number[] | undefined;
    const brg = xyz(row.baseRotationGlobal);
    if (btg && brg) targetRot = globalPropRotation(brg);
    else if (bt) targetRot = relocatedPropRotation(refPos, nn[1]!.pos, nn[2]!.pos, xyz(row.baseRotation));
    // lights always use one of the two rotation forms (they have no modelled orientation)
    const lightRot = isLight ? (brg ? globalPropRotation(brg) : relocatedPropRotation(refPos, nn[1]!.pos, nn[2]!.pos, xyz(row.baseRotation))) : undefined;
    let brightness = typeof row.lightBrightness === 'number' ? row.lightBrightness : 1;
    if (mesh === 'SPOTLIGHT' && typeof row.lightIntensityCd === 'number') brightness = row.lightIntensityCd / 5000;
    props.push({
      func: typeof row.func === 'string' ? row.func : '',
      mesh,
      idRef: ids[0]!,
      idX: ids[1]!,
      idY: ids[2]!,
      refPos: nn[0]!.pos,
      xPos: nn[1]!.pos,
      yPos: nn[2]!.pos,
      baseRotation: xyz(row.baseRotation),
      baseTranslation: xyz(row.baseTranslation),
      baseTranslationGlobal: btg ? nodePosition(row, btg.x, btg.y, btg.z) : undefined,
      baseRotationGlobal: xyz(row.baseRotationGlobal),
      targetPos,
      targetRot,
      light: isLight
        ? {
            innerAngle: typeof row.lightInnerAngle === 'number' ? row.lightInnerAngle : 40,
            outerAngle: typeof row.lightOuterAngle === 'number' ? row.lightOuterAngle : 45,
            range: typeof row.lightRange === 'number' ? row.lightRange : 10,
            color: parseLightColor(row.lightColor),
            brightness,
            dir: lightDirection(lightRot!),
          }
        : undefined,
      materialOverride: mo,
      partOrigin: str(row.partOrigin),
      partPath: str(row.partPath),
      src,
    });
  }

  const glowMap: AssembledVehicle['glowMap'] = new Map();
  if (isPlainObject(vehicle.glowMap)) {
    for (const [slot, def] of Object.entries(vehicle.glowMap)) {
      if (!isPlainObject(def)) continue;
      const s = (k: string) => (typeof def[k] === 'string' && def[k] ? (def[k] as string) : undefined);
      glowMap.set(slot, { off: s('off'), on: s('on'), onIntense: s('on_intense') });
    }
  }

  return { nodes, beams, triangles, flexbodies, props, glowMap, options };
}
