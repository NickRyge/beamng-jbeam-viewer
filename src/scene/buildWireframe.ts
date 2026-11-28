import type { LoadedVehicle } from '../jbeam/loadVehicle';
import { transformMatrix } from '../jbeam/math/nodeTransform';
import { toColumnMajor } from '../jbeam/math/propTransform';
import type { SlotTreeNode } from '../jbeam/resolve/SlotResolver';
import type { SrcRef } from '../jbeam/util/jtable';
import type { DiagnosticMsg, TreeNode, VehicleLoadedMsg, WireframeMsg } from '../protocol/messages';

function toTree(n: SlotTreeNode): TreeNode {
  return {
    id: n.id,
    path: n.path,
    chosenPartName: n.chosenPartName,
    partPath: n.partPath,
    decisionMethod: n.decisionMethod,
    description: n.description,
    slotSrc: n.slotSrc,
    partSrc: n.partSrc,
    children: n.children.map(toTree),
  };
}

function paintsOf(paints: unknown[] | undefined): VehicleLoadedMsg['paints'] {
  const out: VehicleLoadedMsg['paints'] = [];
  for (const p of paints ?? []) {
    const c = p && typeof p === 'object' ? (p as Record<string, unknown>).baseColor : undefined;
    if (Array.isArray(c) && c.length >= 3 && c.every((x) => typeof x === 'number')) {
      const n = c as number[];
      out.push({ baseColor: [n[0]!, n[1]!, n[2]!, n[3] ?? 1] });
    }
  }
  return out;
}

export interface BuildOptions {
  /** flexbody index -> mesh key (from SceneAssets.resolveFlexbodies) */
  meshKeys?: Array<string | undefined>;
  /** prop index -> mesh key */
  propMeshKeys?: Array<string | undefined>;
  paints?: unknown[];
  extraDiagnostics?: DiagnosticMsg[];
}

/** 0 normal, 1 NONCOLLIDABLE, 2 pressure group (like the game's triangle debug view). */
export function triangleKind(p: Record<string, unknown>): number {
  if (typeof p.pressureGroup === 'string' && p.pressureGroup !== '') return 2;
  if (p.triangleType === 'NONCOLLIDABLE' || p.triangleType === 2) return 1;
  return 0;
}

/** Flatten a LoadedVehicle into the compact message the webview renders. */
export function buildVehicleMessage(v: LoadedVehicle, opts: BuildOptions = {}): VehicleLoadedMsg {
  const diagnostics: DiagnosticMsg[] = v.diagnostics.list.map((d) => ({ severity: d.severity, message: d.message, src: d.src }));
  diagnostics.push(...(opts.extraDiagnostics ?? []));
  const msg: VehicleLoadedMsg = {
    mainPartName: v.mainPartName,
    tree: v.tree ? toTree(v.tree) : undefined,
    flexbodies: [],
    props: [],
    paints: paintsOf(opts.paints),
    diagnostics,
    timings: v.timings,
  };
  const a = v.assembled;
  if (!a) return msg;
  msg.flexbodies = a.flexbodies.map((fb, i) => ({
    mesh: fb.mesh,
    meshKey: opts.meshKeys?.[i],
    matrix: transformMatrix(fb.transform),
    partPath: fb.partPath,
    src: fb.src,
    materialOverride: fb.materialOverride,
    shownInGame: fb.nodeCount > 0 || fb.wheelBound,
  }));
  msg.props = a.props.map((p, i) => ({
    func: p.func,
    mesh: p.mesh,
    meshKey: opts.propMeshKeys?.[i],
    targetPos: p.targetPos,
    targetRot: p.targetRot ? toColumnMajor(p.targetRot) : undefined,
    light: p.light
      ? {
          kind: p.mesh === 'SPOTLIGHT' ? ('spot' as const) : ('point' as const),
          innerAngle: p.light.innerAngle,
          outerAngle: p.light.outerAngle,
          range: p.light.range,
          color: p.light.color,
          dir: p.light.dir,
        }
      : undefined,
    partPath: p.partPath,
    src: p.src,
    materialOverride: p.materialOverride,
  }));

  const partIdx = new Map<string, number>();
  const srcIdx = new Map<string, number>();
  const wf: WireframeMsg = {
    partPaths: [],
    srcs: [],
    nodeIds: [],
    nodePos: [],
    nodePart: [],
    nodeSrc: [],
    beamA: [],
    beamB: [],
    beamPart: [],
    beamSrc: [],
    triA: [],
    triB: [],
    triC: [],
    triPart: [],
    triSrc: [],
    triKind: [],
  };
  const part = (p: string): number => {
    let i = partIdx.get(p);
    if (i === undefined) {
      i = wf.partPaths.length;
      wf.partPaths.push(p);
      partIdx.set(p, i);
    }
    return i;
  };
  const src = (s: SrcRef | undefined): number => {
    if (!s) return -1;
    const key = `${s.vpath}:${s.line}:${s.col}`;
    let i = srcIdx.get(key);
    if (i === undefined) {
      i = wf.srcs.length;
      wf.srcs.push({ vpath: s.vpath, line: s.line, col: s.col });
      srcIdx.set(key, i);
    }
    return i;
  };

  const nodeIndex = new Map<string, number>();
  for (const n of a.nodes.values()) {
    nodeIndex.set(n.id, wf.nodeIds.length);
    wf.nodeIds.push(n.id);
    wf.nodePos.push(n.pos[0], n.pos[1], n.pos[2]);
    wf.nodePart.push(part(n.partPath));
    wf.nodeSrc.push(src(n.src));
  }
  for (const b of a.beams) {
    wf.beamA.push(nodeIndex.get(b.id1)!);
    wf.beamB.push(nodeIndex.get(b.id2)!);
    wf.beamPart.push(part(b.partPath));
    wf.beamSrc.push(src(b.src));
  }
  for (const t of a.triangles) {
    wf.triA.push(nodeIndex.get(t.id1)!);
    wf.triB.push(nodeIndex.get(t.id2)!);
    wf.triC.push(nodeIndex.get(t.id3)!);
    wf.triPart.push(part(t.partPath));
    wf.triSrc.push(src(t.src));
    wf.triKind.push(triangleKind(t.props));
  }
  msg.wireframe = wf;
  return msg;
}
