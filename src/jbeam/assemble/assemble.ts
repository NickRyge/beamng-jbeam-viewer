/**
 * Turns the unified root part into renderable data: the tableSchema.process + nodeBeam.process
 * steps of the game's loader, limited to the sections the viewer uses.
 */
import type { Diagnostics } from '../Diagnostics';
import { flexbodyTransform, nodePosition, type MeshTransform, type Vec3 } from '../math/nodeTransform';
import { processTable, type Row } from '../resolve/tableSchema';
import { getSrc, isPlainObject, type JDict, type SrcRef } from '../util/jtable';

export interface JNode {
  id: string;
  pos: Vec3;
  group: string[];
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface JBeam {
  id1: string;
  id2: string;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface JFlexbody {
  mesh: string;
  groups: string[];
  /** Number of nodes in those groups. The game skips flexbodies with 0 (they are listed but not drawn). */
  nodeCount: number;
  transform: MeshTransform;
  /** [[from, to], …] material renames */
  materialOverride: Array<[string, string]>;
  partOrigin: string;
  partPath: string;
  src?: SrcRef;
}

export interface AssembledVehicle {
  nodes: Map<string, JNode>;
  beams: JBeam[];
  flexbodies: JFlexbody[];
  /**
   * glowMap: mesh material slot -> material used when the light is off. Light meshes use
   * placeholder material names that only the glowMap section maps to real materials.
   */
  glowMap: Map<string, { off?: string; on?: string; onIntense?: string }>;
  /** Vehicle-level scalar options (tableSchema moves top-level scalars here). */
  options: JDict;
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
    nodes.set(String(id), {
      id: String(id),
      pos: nodePosition(row, posX, posY, posZ),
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
    beams.push({ id1, id2, partOrigin: str(row.partOrigin), partPath: str(row.partPath), src: getSrc(row) });
  }
  if (missing > 50) diag.warn(`…and ${missing - 50} more beams with missing nodes`);

  // group -> node count, for flexbody binding
  const groupCount = new Map<string, number>();
  for (const n of nodes.values()) for (const g of n.group) groupCount.set(g, (groupCount.get(g) ?? 0) + 1);

  const flexbodies: JFlexbody[] = [];
  for (const row of rowsOf(vehicle, 'flexbodies', options, diag)) {
    const mesh = row.mesh;
    if (typeof mesh !== 'string' || !mesh) continue;
    const groupList = groups(row['[group]:']);
    const nodeCount = groupList.reduce((s, g) => s + (groupCount.get(g) ?? 0), 0);
    const src = getSrc(row);
    if (nodeCount === 0) {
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
      transform: flexbodyTransform(row),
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

  return { nodes, beams, flexbodies, glowMap, options };
}
