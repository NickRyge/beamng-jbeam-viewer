// Collision / aero triangles, drawn like the game's triangle debug view: the front face coloured by
// type (green normal, yellow NONCOLLIDABLE, cyan pressure), the back face magenta, so winding (which
// side faces out) is visible. Front = (B-A)x(C-A), outward on vanilla bodies (triwinding probe).
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { WireframeMsg } from '../protocol/messages';

export const TRI_COLORS = { normal: 0x2ee66b, noncollidable: 0xffe14a, pressure: 0x3ee6e6, back: 0xff4fd8, context: 0x8a8f98, cursor: 0xffe14a, selected: 0xffffff };
const KIND_COLOR = [TRI_COLORS.normal, TRI_COLORS.noncollidable, TRI_COLORS.pressure];

export interface TriPick {
  i: number;
  distance: number;
}

export class TriangleLayer {
  private readonly objects: THREE.Object3D[] = [];
  /** front/back meshes for picking; faceIndex -> triangle index */
  private pickables: Array<{ mesh: THREE.Mesh; idx: number[] }> = [];
  private readonly fatMats: LineMaterial[] = [];
  private shown = 0;

  constructor(private readonly root: THREE.Object3D) {}

  count(): number {
    return this.shown;
  }

  clear(): void {
    for (const o of this.objects) {
      this.root.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    this.objects.length = 0;
    this.pickables = [];
    this.fatMats.length = 0;
    this.shown = 0;
  }

  /**
   * Draw `idx` (triangle indices). `dim`: context triangles (grey, fainter, not pickable). `cursor` / `selected`
   * get a thick outline. `onTop`: ignore depth (edit mode, so triangles inside the body stay visible).
   */
  build(
    wf: WireframeMsg,
    idx: number[],
    o: { dim?: number[]; cursor?: number[]; selected?: number; onTop: boolean; opacity: number },
  ): void {
    this.clear();
    const P = (i: number): [number, number, number] => [wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!];
    const corners = (t: number) => [...P(wf.triA[t]!), ...P(wf.triB[t]!), ...P(wf.triC[t]!)];
    if (o.dim?.length) this.addFaces(o.dim, corners, () => TRI_COLORS.context, o.opacity * 0.4, o.onTop, 5, false);
    if (idx.length) {
      this.addFaces(idx, corners, (t) => KIND_COLOR[wf.triKind[t] ?? 0]!, o.opacity, o.onTop, 6, true);
      // outlines
      const pos: number[] = [];
      for (const t of idx) {
        const [a, b, c] = [P(wf.triA[t]!), P(wf.triB[t]!), P(wf.triC[t]!)];
        pos.push(...a, ...b, ...b, ...c, ...c, ...a);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthTest: !o.onTop, depthWrite: false }));
      lines.renderOrder = 7;
      this.add(lines);
    }
    const outline = (list: number[], color: number, width: number) => {
      if (!list.length) return;
      const pos: number[] = [];
      for (const t of list) {
        const [a, b, c] = [P(wf.triA[t]!), P(wf.triB[t]!), P(wf.triC[t]!)];
        pos.push(...a, ...b, ...b, ...c, ...c, ...a);
      }
      const m = new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true });
      this.fatMats.push(m);
      const fat = new LineSegments2(new LineSegmentsGeometry().setPositions(pos), m);
      fat.renderOrder = 15;
      this.add(fat);
    };
    outline(o.cursor ?? [], TRI_COLORS.cursor, 3);
    if (o.selected !== undefined) outline([o.selected], TRI_COLORS.selected, 4);
    this.shown = idx.length;
  }

  /** Nearest triangle under the ray (front or back face). */
  pick(raycaster: THREE.Raycaster): TriPick | undefined {
    let best: TriPick | undefined;
    for (const { mesh, idx } of this.pickables) {
      const h = raycaster.intersectObject(mesh, false)[0];
      if (h?.faceIndex != null && (!best || h.distance < best.distance)) best = { i: idx[h.faceIndex]!, distance: h.distance };
    }
    return best;
  }

  /** Call every frame (fat outlines need the viewport size). */
  resize(w: number, h: number): void {
    for (const m of this.fatMats) m.resolution.set(w, h);
  }

  private addFaces(
    idx: number[],
    corners: (t: number) => number[],
    colorOf: (t: number) => number,
    opacity: number,
    onTop: boolean,
    order: number,
    pickable: boolean,
  ): void {
    const pos: number[] = [];
    const col: number[] = [];
    const c = new THREE.Color();
    for (const t of idx) {
      pos.push(...corners(t));
      c.setHex(colorOf(t));
      for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const common = { transparent: true, opacity, depthWrite: false, depthTest: !onTop, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 };
    const front = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ ...common, vertexColors: true, side: THREE.FrontSide }));
    const back = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ ...common, color: TRI_COLORS.back, side: THREE.BackSide, opacity: opacity * 0.8 }));
    if (!pickable) back.material.color.setHex(TRI_COLORS.context);
    front.renderOrder = back.renderOrder = order;
    this.add(front);
    this.add(back);
    if (pickable) this.pickables.push({ mesh: front, idx }, { mesh: back, idx });
  }

  private add(o: THREE.Object3D): void {
    this.root.add(o);
    this.objects.push(o);
  }
}
