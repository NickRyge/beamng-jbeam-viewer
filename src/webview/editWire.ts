// Edit mode wireframe (docs/editor-spec.md §2): the focus part's nodes and beams, its attachment
// points, and the rows under the text cursor, drawn on top of everything; other parts' wire is
// optional and dim. Also the node labels (HTML, overlap-culled). Rendering only; the host decides
// what is focused.
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { EditFocusMsg, WireframeMsg } from '../protocol/messages';

export const EDIT_COLORS = {
  focusNode: 0xffa23c,
  focusBeam: 0x8cc8ff,
  attach: 0xff4fd8,
  attachBeam: 0xc77dff,
  /** nodes the focus meshes are only bound to (flexbody groups), no beams */
  bound: 0xb07aa8,
  cursor: 0xffe14a,
  context: 0x8a8f98,
  selected: 0xffffff,
  /** mirror partners of the selection (they move mirrored) */
  partner: 0x3ee6e6,
};

/** What the user clicked in edit mode (indices into the wireframe). */
export interface EditSelection {
  /** own nodes (the gizmo moves them); the last one is the active node */
  nodes?: number[];
  /** a node of another part, shown in the "defined elsewhere" card */
  hotNode?: number;
  beam?: number;
  /** a triangle (details card) */
  tri?: number;
}

/** Round sprites for nodes (squares read as noise when there are hundreds). */
function discTexture(ring: boolean): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(32, 32, ring ? 26 : 30, 0, Math.PI * 2);
  if (ring) {
    g.lineWidth = 8;
    g.strokeStyle = '#fff';
    g.stroke();
  } else {
    g.fillStyle = '#fff';
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Pickable wire objects: hit index -> node/beam index. */
export interface PickSet {
  obj: THREE.Points | THREE.LineSegments;
  idx: number[];
}

interface Label {
  text: string;
  color: string;
  /** BeamNG space */
  pos: THREE.Vector3;
  /** 0 = cursor (always tried first), 1 = attachment, 2 = focus */
  prio: number;
}

export interface EditWireCounts {
  focusNodes: number;
  focusBeams: number;
  attachments: number;
  boundNodes: number;
  attachBeams: number;
  cursorNodes: number;
  cursorBeams: number;
  contextNodes: number;
  labels: number;
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

export class EditWire {
  readonly nodeSets: PickSet[] = [];
  readonly beamSets: PickSet[] = [];
  /** Other parts' nodes when Other wire is on: not clickable, but the 3D cursor can snap to them */
  contextSet: PickSet | undefined;
  private readonly objects: THREE.Object3D[] = [];
  private labels: Label[] = [];
  private readonly pool: HTMLDivElement[] = [];
  private shownLabels = 0;
  private readonly fatMats: LineMaterial[] = [];
  private disc: THREE.Texture | undefined;
  private ring: THREE.Texture | undefined;
  private c: EditWireCounts = { focusNodes: 0, focusBeams: 0, attachments: 0, boundNodes: 0, attachBeams: 0, cursorNodes: 0, cursorBeams: 0, contextNodes: 0, labels: 0 };

  constructor(
    private readonly root: THREE.Object3D,
    private readonly labelLayer: HTMLElement,
  ) {}

  counts(): EditWireCounts {
    return { ...this.c, labels: this.shownLabels };
  }

  clear(): void {
    for (const o of this.objects) {
      this.root.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    this.objects.length = 0;
    this.nodeSets.length = 0;
    this.beamSets.length = 0;
    this.contextSet = undefined;
    this.labels = [];
    this.fatMats.length = 0;
    this.c = { focusNodes: 0, focusBeams: 0, attachments: 0, boundNodes: 0, attachBeams: 0, cursorNodes: 0, cursorBeams: 0, contextNodes: 0, labels: 0 };
    this.hideLabels(0);
  }

  build(
    wf: WireframeMsg,
    focus: EditFocusMsg | null,
    opts: { contextWire: boolean; partHidden: boolean[]; sel?: EditSelection; partners?: number[] },
  ): void {
    this.clear();
    const sel = opts.sel ?? {};
    const P = (i: number): [number, number, number] => [wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!];
    const own = new Set(focus?.rows.nodes ?? []);
    // structural attachments (beams, props) are loud; nodes only reached through flexbody groups are quiet
    const attach = new Set((focus?.attachments ?? []).filter((a) => a.via.some((v) => v !== 'flexbody')).map((a) => a.node));
    const bound = (focus?.attachments ?? []).filter((a) => !attach.has(a.node)).map((a) => a.node);
    const focusBeams = new Set(focus?.rows.beams ?? []);
    const attachBeams = new Set(focus?.attachBeams ?? []);
    const cursorNodes = new Set(focus?.cursor.nodes ?? []);
    for (const b of focus?.cursor.beams ?? []) {
      cursorNodes.add(wf.beamA[b]!);
      cursorNodes.add(wf.beamB[b]!);
    }

    if (opts.contextWire) {
      const nodes: number[] = [];
      const quiet = new Set(bound);
      for (let i = 0; i < wf.nodeIds.length; i++) if (!own.has(i) && !attach.has(i) && !quiet.has(i) && !opts.partHidden[wf.nodePart[i]!]) nodes.push(i);
      const beams: number[] = [];
      for (let i = 0; i < wf.beamA.length; i++) if (!focusBeams.has(i) && !attachBeams.has(i) && !opts.partHidden[wf.beamPart[i]!]) beams.push(i);
      this.contextSet = { obj: this.addPoints(nodes, P, EDIT_COLORS.context, 3, { opacity: 0.4, onTop: false, order: 5 }), idx: nodes };
      this.addLines(beams, wf, P, () => EDIT_COLORS.context, { opacity: 0.2, onTop: false, order: 5 });
      this.c.contextNodes = nodes.length;
    }

    // beams of the focus part; the ones reaching an attachment node take the attachment colour
    const beams = [...focusBeams, ...attachBeams];
    const beamColor = (b: number) =>
      attachBeams.has(b) || attach.has(wf.beamA[b]!) || attach.has(wf.beamB[b]!) ? EDIT_COLORS.attachBeam : EDIT_COLORS.focusBeam;
    const lines = this.addLines(beams, wf, P, beamColor, { opacity: 0.85, onTop: true, order: 10 });
    this.beamSets.push({ obj: lines, idx: beams });

    // thick: beams on the cursor line, the selected beam, and every beam reaching the clicked foreign node
    const cb = focus?.cursor.beams ?? [];
    this.addFat(cb, wf, P, EDIT_COLORS.cursor, 4, 14);
    if (sel.beam !== undefined) this.addFat([sel.beam], wf, P, EDIT_COLORS.selected, 5, 15);
    if (sel.hotNode !== undefined) {
      const hot = beams.filter((b) => wf.beamA[b] === sel.hotNode || wf.beamB[b] === sel.hotNode);
      this.addFat(hot, wf, P, EDIT_COLORS.attach, 5, 15);
    }

    // nodes, loudest last so they draw on top; pick order is the reverse (cursor first)
    const focusOnly = [...own].filter((i) => !cursorNodes.has(i));
    const attachOnly = [...attach].filter((i) => !cursorNodes.has(i));
    const boundOnly = bound.filter((i) => !cursorNodes.has(i));
    const pb = this.addPoints(boundOnly, P, EDIT_COLORS.bound, 4, { opacity: 0.6, onTop: true, order: 10 });
    const pf = this.addPoints(focusOnly, P, EDIT_COLORS.focusNode, 7, { opacity: 1, onTop: true, order: 11 });
    const pa = this.addPoints(attachOnly, P, EDIT_COLORS.attach, 9, { opacity: 1, onTop: true, order: 12 });
    const pc = this.addPoints([...cursorNodes], P, EDIT_COLORS.cursor, 13, { opacity: 1, onTop: true, order: 13 });
    // selection rings (not pickable themselves)
    if (sel.nodes?.length) this.addPoints(sel.nodes, P, EDIT_COLORS.selected, 26, { opacity: 1, onTop: true, order: 16, ring: true });
    if (opts.partners?.length) this.addPoints(opts.partners, P, EDIT_COLORS.partner, 22, { opacity: 0.9, onTop: true, order: 16, ring: true });
    if (sel.hotNode !== undefined) this.addPoints([sel.hotNode], P, EDIT_COLORS.attach, 26, { opacity: 1, onTop: true, order: 16, ring: true });
    this.nodeSets.push({ obj: pc, idx: [...cursorNodes] }, { obj: pa, idx: attachOnly }, { obj: pf, idx: focusOnly }, { obj: pb, idx: boundOnly });

    const locked = new Set((focus?.locked ?? []).map((l) => l.node));
    const label = (i: number, color: number, prio: number) =>
      this.labels.push({ text: locked.has(i) ? `${wf.nodeIds[i]!} 🔒` : wf.nodeIds[i]!, color: hex(color), pos: new THREE.Vector3(...P(i)), prio });
    for (const i of cursorNodes) label(i, EDIT_COLORS.cursor, 0);
    for (const i of attachOnly) label(i, EDIT_COLORS.attach, 1);
    for (const i of focusOnly) label(i, EDIT_COLORS.focusNode, 2);
    this.labels.sort((a, b) => a.prio - b.prio);

    this.c.focusNodes = own.size;
    this.c.focusBeams = focusBeams.size;
    this.c.attachments = attach.size;
    this.c.boundNodes = boundOnly.length;
    this.c.attachBeams = attachBeams.size;
    this.c.cursorNodes = cursorNodes.size;
    this.c.cursorBeams = cb.length;
  }

  /** Call every frame: place labels for nodes on screen, skipping ones that would overlap. */
  updateLabels(camera: THREE.Camera, canvas: HTMLCanvasElement, enabled: boolean): void {
    for (const m of this.fatMats) m.resolution.set(canvas.clientWidth, canvas.clientHeight);
    if (!enabled || !this.labels.length) {
      this.hideLabels(0);
      return;
    }
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const left = canvas.offsetLeft;
    const placed: Array<[number, number, number, number]> = [];
    const v = new THREE.Vector3();
    let n = 0;
    for (const l of this.labels) {
      if (n >= 200) break;
      v.copy(l.pos);
      this.root.localToWorld(v);
      v.project(camera);
      if (v.z > 1 || v.x < -1 || v.x > 1 || v.y < -1 || v.y > 1) continue;
      const x = ((v.x + 1) / 2) * w + 6;
      const y = ((1 - v.y) / 2) * h - 7;
      const bw = l.text.length * 6.2 + 6;
      const bh = 14;
      if (placed.some(([px, py, pw, ph]) => x < px + pw && x + bw > px && y < py + ph && y + bh > py)) continue;
      placed.push([x, y, bw, bh]);
      const div = this.pool[n] ?? this.newLabel();
      div.textContent = l.text;
      div.style.color = l.color;
      div.style.transform = `translate(${Math.round(x + left)}px, ${Math.round(y)}px)`;
      div.style.display = 'block';
      n++;
    }
    this.hideLabels(n);
  }

  private newLabel(): HTMLDivElement {
    const d = document.createElement('div');
    d.className = 'nlabel';
    this.labelLayer.append(d);
    this.pool.push(d);
    return d;
  }

  private hideLabels(from: number): void {
    for (let i = from; i < this.pool.length; i++) this.pool[i]!.style.display = 'none';
    this.shownLabels = from;
  }

  private add(o: THREE.Object3D): void {
    this.root.add(o);
    this.objects.push(o);
  }

  private addPoints(
    idx: number[],
    P: (i: number) => [number, number, number],
    color: number,
    size: number,
    o: { opacity: number; onTop: boolean; order: number; ring?: boolean },
  ): THREE.Points {
    const pos: number[] = [];
    for (const i of idx) pos.push(...P(i));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.disc ??= discTexture(false);
    this.ring ??= discTexture(true);
    const pts = new THREE.Points(
      g,
      new THREE.PointsMaterial({
        color,
        size,
        sizeAttenuation: false,
        map: o.ring ? this.ring : this.disc,
        alphaTest: 0.5,
        transparent: true,
        opacity: o.opacity,
        depthTest: !o.onTop,
        depthWrite: false,
      }),
    );
    pts.renderOrder = o.order;
    this.add(pts);
    return pts;
  }

  private addFat(idx: number[], wf: WireframeMsg, P: (i: number) => [number, number, number], color: number, width: number, order: number): void {
    if (!idx.length) return;
    const pos: number[] = [];
    for (const b of idx) pos.push(...P(wf.beamA[b]!), ...P(wf.beamB[b]!));
    const m = new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true });
    this.fatMats.push(m);
    const fat = new LineSegments2(new LineSegmentsGeometry().setPositions(pos), m);
    fat.renderOrder = order;
    this.add(fat);
  }

  private addLines(
    idx: number[],
    wf: WireframeMsg,
    P: (i: number) => [number, number, number],
    colorOf: (b: number) => number,
    o: { opacity: number; onTop: boolean; order: number },
  ): THREE.LineSegments {
    const pos: number[] = [];
    const col: number[] = [];
    const c = new THREE.Color();
    for (const b of idx) {
      pos.push(...P(wf.beamA[b]!), ...P(wf.beamB[b]!));
      c.setHex(colorOf(b));
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const lines = new THREE.LineSegments(
      g,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: o.opacity, depthTest: !o.onTop, depthWrite: false }),
    );
    lines.renderOrder = o.order;
    this.add(lines);
    return lines;
  }
}
