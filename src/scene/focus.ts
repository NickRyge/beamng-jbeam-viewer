/**
 * Edit-mode focus (docs/editor-spec.md §1–3): which part the text cursor is in, which rows sit on the
 * cursor line, and where that part attaches to the rest of the vehicle. Pure (no vscode), so it is
 * unit-tested directly.
 *
 * Index lists refer to the arrays the webview already has: wireframe nodes/beams (assembled order),
 * flexbodies and props (VehicleLoadedMsg order).
 */
import { PartIndex } from '../jbeam/index/PartIndex';
import type { LoadedVehicle } from '../jbeam/loadVehicle';
import type { SlotTreeNode } from '../jbeam/resolve/SlotResolver';
import type { SrcRef } from '../jbeam/util/jtable';
import type { AttachmentVia, BeamDetailsMsg, EditFocusMsg, RowSet, TriangleDetailsMsg } from '../protocol/messages';
import { vkey } from '../vfs/vpath';

export interface Cursor {
  vpath: string;
  /** Offset into the file text. */
  offset: number;
  /** 0-based line. */
  line: number;
}

export interface FocusResult {
  focus: EditFocusMsg | null;
  /** Why there is no focus (shown in the HUD). */
  note?: string;
}

function partPathsOf(tree: SlotTreeNode | undefined, name: string): string[] {
  const out: string[] = [];
  const walk = (n: SlotTreeNode) => {
    if (n.chosenPartName === name && n.partPath) out.push(n.partPath);
    for (const c of n.children) walk(c);
  };
  if (tree) walk(tree);
  return out;
}

/** A cursor at the start of the part used in slot path `partPath` (explicit focus from the viewer). */
export function cursorForPart(v: LoadedVehicle, partPath: string): Cursor | undefined {
  let name: string | undefined;
  const walk = (n: SlotTreeNode) => {
    if (n.partPath === partPath) name = n.chosenPartName;
    else for (const c of n.children) walk(c);
  };
  if (v.tree) walk(v.tree);
  const ref = name ? PartIndex.getPart(name, v.namespaces) : undefined;
  return ref ? { vpath: ref.vpath, offset: ref.start + 1, line: ref.line } : undefined;
}

/** Where a part is defined (for revealing it). */
export function partSrc(v: LoadedVehicle, partPath: string): SrcRef | undefined {
  const c = cursorForPart(v, partPath);
  const ref = c && [...v.namespaces].flatMap((ns) => [...ns.parts.values()]).find((p) => p.vpath === c.vpath && p.start + 1 === c.offset);
  return ref ? { vpath: ref.vpath, line: ref.line, col: ref.col } : undefined;
}

/** Beam properties for the details card; beam* keys first, then the rest alphabetically. */
export function beamDetails(v: LoadedVehicle, index: number): BeamDetailsMsg | undefined {
  const a = v.assembled;
  const b = a?.beams[index];
  if (!a || !b) return undefined;
  const p1 = a.nodes.get(b.id1)!.pos;
  const p2 = a.nodes.get(b.id2)!.pos;
  const rank = (k: string) => (k.startsWith('beam') ? 0 : 1);
  const props = Object.entries(b.props).sort((x, y) => rank(x[0]) - rank(y[0]) || x[0].localeCompare(y[0]));
  return {
    id1: b.id1,
    id2: b.id2,
    partName: b.partOrigin,
    length: Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]),
    props,
    src: b.src,
  };
}

/** Triangle properties and the defaults the game fills in (jbeam/stage2.lua processTriangles). */
export function triangleDetails(v: LoadedVehicle, index: number): TriangleDetailsMsg | undefined {
  const a = v.assembled;
  const t = a?.triangles[index];
  if (!a || !t) return undefined;
  const [p1, p2, p3] = [t.id1, t.id2, t.id3].map((id) => a.nodes.get(id)!.pos) as unknown as [number[], number[], number[]];
  const u = [p2[0]! - p1[0]!, p2[1]! - p1[1]!, p2[2]! - p1[2]!];
  const w = [p3[0]! - p1[0]!, p3[1]! - p1[1]!, p3[2]! - p1[2]!];
  const area = Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2;
  const phys = ['dragCoef', 'liftCoef', 'skinDragCoef', 'stallAngle', 'groundModel', 'triangleType', 'externalCollisionBias', 'pressureGroup', 'pressurePSI', 'breakGroup'];
  const rank = (k: string) => (phys.includes(k) ? phys.indexOf(k) : 100);
  const props = Object.entries(t.props).sort((x, y) => rank(x[0]) - rank(y[0]) || x[0].localeCompare(y[0]));
  const drag = typeof t.props.dragCoef === 'number' ? t.props.dragCoef : 100;
  const defaults: Array<[string, string | number]> = (
    [
      ['dragCoef', 100],
      ['liftCoef', drag],
      ['skinDragCoef', 0],
      ['stallAngle', 0.58],
      ['groundModel', 'asphalt'],
      ['triangleType', 'NORMAL'],
    ] as Array<[string, string | number]>
  ).filter(([k]) => !(k in t.props));
  return { ids: [t.id1, t.id2, t.id3], partName: t.partOrigin, area, fromQuad: t.fromQuad, props, defaults, src: t.src };
}

export function computeFocus(v: LoadedVehicle, cursor: Cursor): FocusResult {
  const key = vkey(cursor.vpath);
  let ref;
  let fileKnown = false;
  for (const ns of v.namespaces) {
    for (const p of ns.parts.values()) {
      if (vkey(p.vpath) !== key) continue;
      fileKnown = true;
      if (cursor.offset >= p.start && cursor.offset < p.end) ref = p;
    }
  }
  if (!ref) return { focus: null, note: fileKnown ? 'The cursor is not inside a part.' : 'This file is not part of the loaded vehicle.' };
  const used = PartIndex.getPart(ref.name, v.namespaces);
  if (used && vkey(used.vpath) !== key) {
    return { focus: null, note: `"${ref.name}" is shadowed by ${used.vpath}; this definition is not used.` };
  }
  const partPaths = partPathsOf(v.tree, ref.name);
  if (!partPaths.length) return { focus: null, note: `"${ref.name}" is not used by this config.` };
  const a = v.assembled;
  const inPart = new Set(partPaths);
  const onLine = (s: SrcRef | undefined) => !!s && s.line === cursor.line && vkey(s.vpath) === key;

  const rows: RowSet = { nodes: [], beams: [], triangles: [], flexbodies: [], props: [] };
  const cursorRows: RowSet = { nodes: [], beams: [], triangles: [], flexbodies: [], props: [] };
  const attach = new Map<number, Set<AttachmentVia>>();
  const attachBeams: number[] = [];
  const meshGroups = new Set<string>();
  const focus: EditFocusMsg = { partName: ref.name, partPaths, rows, cursor: cursorRows, attachments: [], attachBeams, meshGroups: [], locked: [] };
  if (!a) return { focus };

  const nodeIndex = new Map<string, number>();
  const nodeList = [...a.nodes.values()];
  nodeList.forEach((n, i) => nodeIndex.set(n.id, i));
  const own = new Set<number>();
  nodeList.forEach((n, i) => {
    if (!inPart.has(n.partPath)) return;
    own.add(i);
    rows.nodes.push(i);
    if (onLine(n.src)) cursorRows.nodes.push(i);
  });
  const addAttach = (i: number | undefined, via: AttachmentVia) => {
    if (i === undefined || own.has(i)) return;
    let s = attach.get(i);
    if (!s) attach.set(i, (s = new Set()));
    s.add(via);
  };

  a.beams.forEach((b, i) => {
    const ia = nodeIndex.get(b.id1);
    const ib = nodeIndex.get(b.id2);
    if (inPart.has(b.partPath)) {
      rows.beams.push(i);
      if (onLine(b.src)) cursorRows.beams.push(i);
      addAttach(ia, 'beam');
      addAttach(ib, 'beam');
    } else if ((ia !== undefined && own.has(ia)) !== (ib !== undefined && own.has(ib))) {
      // a beam of another part that ties one of our nodes to one of theirs
      attachBeams.push(i);
      addAttach(ia, 'otherBeam');
      addAttach(ib, 'otherBeam');
    }
  });

  a.triangles.forEach((t, i) => {
    if (!inPart.has(t.partPath)) return;
    rows.triangles.push(i);
    if (onLine(t.src)) cursorRows.triangles.push(i);
    for (const id of [t.id1, t.id2, t.id3]) addAttach(nodeIndex.get(id), 'triangle');
  });

  const groupNodes = new Map<string, number[]>();
  nodeList.forEach((n, i) => {
    for (const g of n.group) {
      const l = groupNodes.get(g);
      if (l) l.push(i);
      else groupNodes.set(g, [i]);
    }
  });
  a.flexbodies.forEach((f, i) => {
    if (!inPart.has(f.partPath)) return;
    rows.flexbodies.push(i);
    if (onLine(f.src)) cursorRows.flexbodies.push(i);
    for (const g of f.groups) {
      meshGroups.add(g);
      for (const n of groupNodes.get(g) ?? []) addAttach(n, 'flexbody');
    }
  });
  a.props.forEach((p, i) => {
    if (!inPart.has(p.partPath)) return;
    rows.props.push(i);
    if (onLine(p.src)) cursorRows.props.push(i);
    for (const id of [p.idRef, p.idX, p.idY]) addAttach(nodeIndex.get(id), 'prop');
  });

  focus.meshGroups = [...meshGroups];
  focus.attachments = [...attach]
    .sort((x, y) => x[0] - y[0])
    .map(([node, via]) => ({ node, via: [...via], partPath: nodeList[node]!.partPath }));
  return { focus };
}
