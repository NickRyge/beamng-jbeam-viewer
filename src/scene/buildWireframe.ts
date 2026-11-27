import type { LoadedVehicle } from '../jbeam/loadVehicle';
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

/** Flatten a LoadedVehicle into the compact message the webview renders. */
export function buildVehicleMessage(v: LoadedVehicle): VehicleLoadedMsg {
  const diagnostics: DiagnosticMsg[] = v.diagnostics.list.map((d) => ({ severity: d.severity, message: d.message, src: d.src }));
  const msg: VehicleLoadedMsg = {
    mainPartName: v.mainPartName,
    tree: v.tree ? toTree(v.tree) : undefined,
    diagnostics,
    timings: v.timings,
  };
  const a = v.assembled;
  if (!a) return msg;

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
  msg.wireframe = wf;
  return msg;
}
