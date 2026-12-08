// Webview entry: rendering + UI only. No BeamNG logic here (see docs/DESIGN.md §3).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FacePicker } from './facePick';
import type { PartTris } from '../skin/subpart';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  PROTOCOL_VERSION,
  type DiagnosticMsg,
  type EditFocusMsg,
  type HostToWebview,
  type SkinAction,
  type SrcRef,
  type TreeNode,
  type VehicleLoadedMsg,
  type VehicleSummary,
  type WebviewToHost,
} from '../protocol/messages';
import { EditWire, type EditSelection, type PickSet } from './editWire';
import { TriangleLayer } from './triangles';
import { blankSkin, isLiveQuality, paintPartArea, partTris, SkinRaster, type SkinDoc } from './skinEdit';
import { MirrorError, mirrorClip, mirrorLayer, partnerNames, remirror, type MirrorPlace } from '../skin/mirror';
import { ANY_PART, pairOf, pairPartners, setPair, type AllPartPairs, type PartPairs } from '../skin/partPairs';
import { clipGroupOf, clipLabel, hasSubpart, withClipParts, type SubpartStep, effectiveFlags, EXPORT_WIDTHS, findLayer, fontsUsed, groupLayers, HISTORY_STEPS, idMaker, skinSnapshot, imageFiles, insertLayers, mirrorOf, toggleClipPart, walkLayers, LAYER_CLIP_MARK, outermost, parseLayerClip, type LayerClip, type SkinGroup, type SkinLayer, type SkinPreset } from '../skin/project';
import { LocateMarkers } from './locate';
import { invalidate, takeFrame } from './frame';
import { normalBytes } from '../skin/relief';
import { SkinLayout } from './skinLayout';
import { SkinPanel } from './skinPanel';
import { SkinTools, TOOL_KEYS, type Handle, type SkinTool, type ToolHost } from './skinTools';
import { encodePng, flipRows, SkinView } from './skinView';
import { SkinAgent } from './agent';
import { fontProblems, SkinFonts, TextBoxes } from './skinText';
import { centre, groupTransform, mirrorPartNames, mirrorPartner, mirrorX, selectionAxes, type Vec3 } from './groupEdit';
import { MeshLayer, type Instance, type MaterialInfo, type MeshTier, type ViewLayer } from './meshes';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();
const send = (m: WebviewToHost) => vscode.postMessage(m);

// ---------------------------------------------------------------- error reporting (first, so nothing fails silently)
const errors: string[] = [];
function reportError(message: string): void {
  errors.push(message);
  send({ type: 'log', level: 'error', message });
  const h = document.getElementById('hud');
  if (h) h.textContent = `⚠ Viewer error (see Output → BeamNG Viewer):\n${message.split('\n')[0]}\n\n${h.textContent ?? ''}`;
}
window.addEventListener('error', (e) => reportError(`${e.message} @ ${e.filename}:${e.lineno}:${e.colno}\n${(e.error as Error | undefined)?.stack ?? ''}`));
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason as Error | undefined;
  reportError(`Unhandled promise rejection: ${r?.stack ?? String(e.reason)}`);
});

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const hud = $<HTMLDivElement>('hud');
const hover = $<HTMLDivElement>('hover');
const tabbody = $<HTMLDivElement>('tabbody');
const showNodes = $<HTMLInputElement>('showNodes');
const showBeams = $<HTMLInputElement>('showBeams');
const colorByPart = $<HTMLInputElement>('colorByPart');
const showMeshes = $<HTMLInputElement>('showMeshes');
const showHidden = $<HTMLInputElement>('showHidden');
const showProps = $<HTMLInputElement>('showProps');
const showLights = $<HTMLInputElement>('showLights');
const showCones = $<HTMLInputElement>('showCones');
const modeSwitch = $<HTMLDivElement>('modeSwitch');
const partsBtn = $<HTMLButtonElement>('partsBtn');
const partFilter = $<HTMLInputElement>('partFilter');
const partList = $<HTMLDivElement>('partList');
const card = $<HTMLDivElement>('card');
const pinBtn = $<HTMLButtonElement>('pin');
const focusOpacity = $<HTMLInputElement>('focusOpacity');
const ctxOpacity = $<HTMLInputElement>('ctxOpacity');
const ctxWire = $<HTMLInputElement>('ctxWire');
const showLabels = $<HTMLInputElement>('showLabels');
const frameBtn = $<HTMLButtonElement>('frame');
const snapSelect = $<HTMLSelectElement>('snap');
const showTris = $<HTMLInputElement>('showTris');
const flatCanvas = $<HTMLCanvasElement>('flat');
const flatOverlay = $<HTMLCanvasElement>('flatOverlay');
const skinIn = {
  color: $<HTMLInputElement>('skinColor'),
  metal: $<HTMLInputElement>('skinMetal'),
  rough: $<HTMLInputElement>('skinRough'),
  channel: $<HTMLSelectElement>('skinChannel'),
  layout: $<HTMLInputElement>('gLayout'),
  mask: $<HTMLInputElement>('gMask'),
  lineColor: $<HTMLInputElement>('gLineColor'),
  lineOpacity: $<HTMLInputElement>('gLineOpacity'),
  contrast: $<HTMLInputElement>('gContrast'),
  ref: $<HTMLInputElement>('gRef'),
  refOpacity: $<HTMLInputElement>('gRefOpacity'),
  lit: $<HTMLInputElement>('skinLit'),
  fit: $<HTMLButtonElement>('skinFit'),
  newBtn: $<HTMLButtonElement>('skinNew'),
  open: $<HTMLButtonElement>('skinOpen'),
  save: $<HTMLButtonElement>('skinSave'),
  saveAs: $<HTMLButtonElement>('skinSaveAs'),
  size: $<HTMLSelectElement>('skinSize'),
  data: $<HTMLSelectElement>('skinData'),
  exportBtn: $<HTMLButtonElement>('skinExport'),
  renderBtn: $<HTMLButtonElement>('skinRender'),
  quality: $<HTMLSelectElement>('skinQuality'),
};
const gmButtons = { translate: $<HTMLButtonElement>('gmMove'), rotate: $<HTMLButtonElement>('gmRotate'), scale: $<HTMLButtonElement>('gmScale') };
const pivotSelect = $<HTMLSelectElement>('pivot');
const axesSelect = $<HTMLSelectElement>('gizmoAxes');
const mirrorBox = $<HTMLInputElement>('mirrorX');
const selAllBtn = $<HTMLButtonElement>('selAll');
const boxsel = $<HTMLDivElement>('boxsel');
const editTris = $<HTMLInputElement>('editTris');

// ---------------------------------------------------------------- three.js setup
// Note: three.js always creates the context with alpha, so the framebuffer alpha must be kept at 1 by the
// shaders themselves (see meshes.ts FRAG `opaque`), or meshes become see-through to the page.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
const css = getComputedStyle(document.body);
const scene = new THREE.Scene();
scene.background = new THREE.Color(css.backgroundColor || '#1e1e1e');

// BeamNG is Z-up; everything vehicle-related lives under this root (DESIGN.md §4).
const vehicleRoot = new THREE.Group();
vehicleRoot.rotation.x = -Math.PI / 2;
scene.add(vehicleRoot);

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
camera.position.set(4, 2.5, 4);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
const grid = new THREE.GridHelper(10, 20, 0x555555, 0x333333);
scene.add(grid);
const meshes = new MeshLayer(vehicleRoot, renderer, send);
const editWire = new EditWire(vehicleRoot, $<HTMLDivElement>('labels'));
const tris = new TriangleLayer(vehicleRoot);
// one setting, a checkbox in each bar
for (const [a, b] of [[showTris, editTris], [editTris, showTris]] as const) {
  a.addEventListener('change', () => {
    b.checked = a.checked;
    rebuildGeometry();
    renderHud();
  });
}

// ---------------------------------------------------------------- gizmo (E2): move the selected node
// The target lives under vehicleRoot, so in 'local' space the arrows are BeamNG's X (red), Y (green), Z (blue, up).
const gizmoTarget = new THREE.Object3D();
vehicleRoot.add(gizmoTarget);
const gizmo = new TransformControls(camera, canvas);
gizmo.setMode('translate');
gizmo.setSpace('local');
gizmo.setSize(0.9);
scene.add(gizmo.getHelper());
/** Selected, movable nodes the gizmo transforms, and their mirror partners (moved mirrored) */
let gizmoMovers: number[] = [];
let gizmoPartners: number[] = [];
/** Positions at drag start (also to put them back if the host refuses), and the pivot */
let dragStart: Map<number, Vec3> | undefined;
let pivot0: Vec3 = [0, 0, 0];
/** Gizmo orientation at drag start (vehicle axes = identity, or the selection's own axes) */
let q0 = new THREE.Quaternion();
/** 3D cursor (BeamNG space): a free pivot, placed with Ctrl+click on a node or any surface */
let cursor3d: Vec3 | undefined;
const cursorMarker = new THREE.Group();
{
  const mat = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true });
  const r = 0.04;
  const g = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-r, 0, 0), new THREE.Vector3(r, 0, 0), new THREE.Vector3(0, -r, 0), new THREE.Vector3(0, r, 0), new THREE.Vector3(0, 0, -r), new THREE.Vector3(0, 0, r),
  ]);
  const cross = new THREE.LineSegments(g, mat);
  cross.renderOrder = 20;
  const ring = new THREE.Mesh(new THREE.RingGeometry(r * 0.55, r * 0.7, 24), new THREE.MeshBasicMaterial({ color: 0xff5a5a, depthTest: false, transparent: true, side: THREE.DoubleSide }));
  ring.renderOrder = 20;
  cursorMarker.add(cross, ring);
  cursorMarker.visible = false;
  vehicleRoot.add(cursorMarker);
}
/** The pointer went down on the gizmo: the matching pointerup is not a pick */
let gizmoTouched = false;
/** A move sent to the host, waiting for edit/result */
let pendingMove: { from: Map<number, Vec3> } | undefined;
let meshStatus = '';
/** HUD note after a live reload */
let reloadNote = '';
/** Status from the host (e.g. a syntax error while typing; the last good version stays on screen) */
let liveNote = '';

function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
  invalidate();
}
window.addEventListener('resize', resize);
resize();
/** Skin mode's dividers (car | rail | skin | dock); a size change resizes the car's renderer. */
const skinLayout = new SkinLayout(document.body, $('skinbar'), $('splitCar'), $('splitDock'), () => resize());
/**
 * Keep the depth range tight around what is on screen. A fixed near of size/1000 with far of
 * size*100 wasted depth precision, so coplanar parts z-fought and "popped" while orbiting.
 */
function updateClipPlanes(): void {
  const d = camera.position.distanceTo(controls.target);
  const near = Math.max(d * 0.01, 0.001);
  const far = d * 4 + modelSize * 4;
  if (Math.abs(camera.near - near) > near * 0.05 || Math.abs(camera.far - far) > far * 0.05) {
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
  }
}

/** Rolling frame-part timings in ms (exponential average; for performance probes, read through state()). */
const perf: Record<string, number> = {};
let lastFrame = 0;
function timed<T>(key: string, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  const dt = performance.now() - t0;
  perf[key] = perf[key] === undefined ? dt : perf[key]! * 0.9 + dt * 0.1;
  return r;
}

// Render on demand (frame.ts): any input, host message or resize asks for frames; so do a moving camera
// (damping), blinking markers and a waiting skin change. Idle, nothing is drawn.
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerout', 'wheel', 'keydown', 'keyup', 'input', 'change', 'click']) {
  window.addEventListener(type, invalidate, { capture: true, passive: true });
}
// back from a hidden tab: draw again
document.addEventListener('visibilitychange', invalidate);
window.addEventListener('focus', invalidate);
renderer.setAnimationLoop(() => {
  const gliding = stepOrbitTween();
  const moving = controls.update() || gliding;
  const blinking = carLocate.blinking || !!skinView?.locate.blinking;
  if (!takeFrame() && !moving && !blinking && !(skinMode && skinRenderPending)) {
    lastFrame = 0;
    return;
  }
  const now = performance.now();
  if (lastFrame) perf.frame = perf.frame === undefined ? now - lastFrame : perf.frame * 0.9 + (now - lastFrame) * 0.1;
  lastFrame = now;
  updateClipPlanes();
  carLocate.update();
  // the skin canvases first, so the car and the flat view show the same state
  if (skinMode && skinRenderPending) timed('raster', flushSkinRender);
  timed('car', () => renderer.render(scene, camera));
  editWire.updateLabels(camera, canvas, editMode && showLabels.checked);
  tris.resize(canvas.clientWidth, canvas.clientHeight);
  if (skinMode) {
    timed('flat', () => skinView?.render());
    timed('overlay', () => {
      skinTools?.drawOverlay();
      drawSubpartOverlay();
    });
    timed('carOverlay', drawCarHandles);
  }
});

// ---------------------------------------------------------------- state
let summary: VehicleSummary | undefined;
let data: VehicleLoadedMsg | undefined;
/** Hidden slot paths ("/" hides everything). An item is hidden if its partPath starts with one. */
const hidden = new Set<string>();
let selectedPart: string | undefined;
let activeTab: 'parts' | 'problems' = 'parts';
/** Edit mode (docs/editor-spec.md): the host sends the focus as the text cursor moves. */
let editMode = false;
let pinned = false;
let focus: EditFocusMsg | null = null;
let focusNote = '';
/** Name of the focused part, kept while a live update briefly clears `focus` (so it is not a part switch). */
let focusPartName: string | undefined;
/** What was clicked in edit mode (own node, foreign node, beam). */
let sel: EditSelection = {};
/** The part overview is open even though something is focused. */
let overviewOpen = false;

let points: THREE.Points | undefined;
let lines: THREE.LineSegments | undefined;
/** Visible item -> index into wireframe arrays (for picking). */
let visibleNodes: number[] = [];
let visibleBeams: number[] = [];
/** What picking tests, in order: node sets first, then meshes and beams. */
let nodeSets: PickSet[] = [];
let beamSets: PickSet[] = [];
const partColors: THREE.Color[] = [];
let modelSize = 1;

function partColor(i: number): THREE.Color {
  // golden-angle hues: distinct, stable per part index
  return new THREE.Color().setHSL(((i * 137.508) % 360) / 360, 0.65, 0.58);
}

function isHidden(partPath: string): boolean {
  for (const h of hidden) if (partPath.startsWith(h)) return true;
  return false;
}

// ---------------------------------------------------------------- geometry
const NODE_COLOR = new THREE.Color(0xff9a3c);
const BEAM_COLOR = new THREE.Color(0x7fa7d9);
const SELECT_COLOR = new THREE.Color(0xffffff);

/** Edit-mode tier of a mesh instance. */
function tierOf(inst: Instance): MeshTier {
  if (!focus) return 'context';
  const rows = inst.kind === 'flexbody' ? focus.rows.flexbodies : focus.rows.props;
  const cur = inst.kind === 'flexbody' ? focus.cursor.flexbodies : focus.cursor.props;
  return cur.includes(inst.index) ? 'cursor' : rows.includes(inst.index) ? 'focus' : 'context';
}

function opacities(): [number, number] {
  return [Number(focusOpacity.value) / 100, Number(ctxOpacity.value) / 100];
}

function rebuildGeometry(): void {
  const wf0 = data?.wireframe;
  meshes.setGhostHighlight(editMode && wf0 && sel.hotNode !== undefined ? wf0.partPaths[wf0.nodePart[sel.hotNode]!] : undefined);
  meshes.setTiers(editMode ? tierOf : undefined, ...opacities());
  meshes.updateVisibility(isHidden, {
    flexbodies: showMeshes.checked,
    props: showProps.checked,
    // light markers are a Render-tab aid; the skin editor (and its renders) shows the car only
    lights: showLights.checked && !skinMode,
    cones: showCones.checked,
    unbound: showHidden.checked,
  });
  const wf = data?.wireframe;
  for (const o of [points, lines]) {
    if (o) {
      vehicleRoot.remove(o);
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
  points = lines = undefined;
  visibleNodes = [];
  visibleBeams = [];
  nodeSets = [];
  beamSets = [];
  editWire.clear();
  syncGizmo();
  tris.clear();
  if (!wf) return;
  buildTriangles(wf);
  if (skinMode) return; // the skin editor shows meshes only
  if (editMode) {
    editWire.build(wf, focus, { contextWire: ctxWire.checked, partHidden: wf.partPaths.map(isHidden), sel, partners: gizmoPartners });
    nodeSets = editWire.nodeSets;
    beamSets = editWire.beamSets;
    for (const s of nodeSets) visibleNodes.push(...s.idx);
    for (const s of beamSets) visibleBeams.push(...s.idx);
    return;
  }

  const partHidden = wf.partPaths.map(isHidden);
  const color = (part: number, base: THREE.Color): THREE.Color => {
    if (selectedPart !== undefined && wf.partPaths[part] === selectedPart) return SELECT_COLOR;
    return colorByPart.checked ? partColors[part]! : base;
  };

  if (showNodes.checked) {
    const pos: number[] = [];
    const col: number[] = [];
    for (let i = 0; i < wf.nodeIds.length; i++) {
      if (partHidden[wf.nodePart[i]!]) continue;
      visibleNodes.push(i);
      pos.push(wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!);
      const c = color(wf.nodePart[i]!, NODE_COLOR);
      col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    points = new THREE.Points(g, new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true }));
    vehicleRoot.add(points);
    nodeSets = [{ obj: points, idx: visibleNodes }];
  }

  if (showBeams.checked) {
    const pos: number[] = [];
    const col: number[] = [];
    for (let i = 0; i < wf.beamA.length; i++) {
      if (partHidden[wf.beamPart[i]!]) continue;
      const a = wf.beamA[i]!;
      const b = wf.beamB[i]!;
      visibleBeams.push(i);
      pos.push(wf.nodePos[3 * a]!, wf.nodePos[3 * a + 1]!, wf.nodePos[3 * a + 2]!);
      pos.push(wf.nodePos[3 * b]!, wf.nodePos[3 * b + 1]!, wf.nodePos[3 * b + 2]!);
      const c = color(wf.beamPart[i]!, BEAM_COLOR);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55 }));
    vehicleRoot.add(lines);
    beamSets = [{ obj: lines, idx: visibleBeams }];
  }
}

function fitCamera(): void {
  const wf = data?.wireframe;
  if (!wf || wf.nodeIds.length === 0) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(wf.nodePos, 3));
  g.computeBoundingBox();
  const box = g.boundingBox!.clone().applyMatrix4(vehicleRoot.matrixWorld);
  g.dispose();
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  modelSize = Math.max(size.x, size.y, size.z, 0.1);
  grid.position.y = box.min.y;
  carCentre.copy(center);
  orbitTween = undefined;
  controls.target.copy(center);
  // front-three-quarter view (BeamNG front is -Y, which maps to +Z here)
  camera.position.copy(center).add(new THREE.Vector3(1, 0.6, 1.2).normalize().multiplyScalar(modelSize * 1.4));
  camera.near = modelSize / 1000;
  camera.far = modelSize * 100;
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------- orbit centre (user, 2026-12-07)
// Ctrl+Shift+click on the car: the camera orbits around that point from now on (the view slides so the point is in
// the middle, keeping its direction and distance). Home: back to the car's centre. Both glide over ORBIT_MS.
/** The car's centre (where fitCamera aims; Home goes back to it). */
const carCentre = new THREE.Vector3();
const ORBIT_MS = 250;
let orbitTween: { t0: number; fromT: THREE.Vector3; toT: THREE.Vector3; fromC: THREE.Vector3; toC: THREE.Vector3 } | undefined;
let orbitNote = '';
let orbitNoteTimer: number | undefined;
function noteOrbit(text: string): void {
  orbitNote = text;
  if (orbitNoteTimer !== undefined) clearTimeout(orbitNoteTimer);
  orbitNoteTimer = window.setTimeout(() => {
    orbitNote = '';
    renderHud();
  }, 3000);
  renderHud();
}
/** Glide the orbit centre to `to`, the camera moved along by the same amount (the view keeps its direction). */
function moveOrbitCentre(to: THREE.Vector3, keepDistanceTo?: THREE.Vector3): void {
  const fromT = controls.target.clone();
  const fromC = camera.position.clone();
  // the camera keeps its direction; its distance becomes the distance to the clicked point (no zoom jump)
  const dir = fromC.clone().sub(fromT).normalize();
  const dist = keepDistanceTo ? keepDistanceTo.distanceTo(fromC) : fromC.distanceTo(fromT);
  orbitTween = { t0: performance.now(), fromT, toT: to.clone(), fromC, toC: to.clone().add(dir.multiplyScalar(dist)) };
  invalidate();
}
/** One frame of the glide; true while it moves. */
function stepOrbitTween(): boolean {
  const t = orbitTween;
  if (!t) return false;
  const k = Math.min(1, (performance.now() - t.t0) / ORBIT_MS);
  const e = k * k * (3 - 2 * k);
  controls.target.lerpVectors(t.fromT, t.toT, e);
  camera.position.lerpVectors(t.fromC, t.toC, e);
  if (k >= 1) orbitTween = undefined;
  return true;
}
/** The visible car surface (or node / beam) under the pointer, if any. */
function orbitPointAt(ev: MouseEvent): THREE.Vector3 | undefined {
  const rect = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const shown = (o: THREE.Object3D) => {
    for (let x: THREE.Object3D | null = o; x; x = x.parent) if (!x.visible) return false;
    return true;
  };
  const hit = raycaster.intersectObjects(meshes.pickables(true), false).find((h) => shown(h.object)) ?? raycaster.intersectObject(vehicleRoot, true).find((h) => shown(h.object));
  return hit?.point;
}
let orbitClick = false;
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    if (ev.button !== 0 || !(ev.ctrlKey || ev.metaKey) || !ev.shiftKey || ev.altKey) return;
    // before everything else on the canvas (capture, registered first): no pan, select, locate or 3D cursor
    ev.stopImmediatePropagation();
    ev.preventDefault();
    orbitClick = true;
    const p = orbitPointAt(ev);
    if (!p) return noteOrbit('Orbit centre: nothing under the pointer (Ctrl+Shift+click on the car; Home: back to the car)');
    moveOrbitCentre(p, p);
    noteOrbit('Orbit centre set: the camera turns around that point (Home: back to the car)');
  },
  { capture: true },
);
for (const t of ['pointerup', 'click'] as const) {
  canvas.addEventListener(
    t,
    (ev) => {
      if (!orbitClick) return;
      ev.stopImmediatePropagation();
      if (t === 'click') orbitClick = false;
    },
    { capture: true },
  );
}
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Home' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
  if (skinTools?.typingText) return;
  e.preventDefault();
  moveOrbitCentre(carCentre);
  noteOrbit('Orbit centre: back to the middle of the car');
});

// ---------------------------------------------------------------- picking
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

type Hit = { kind: 'node'; i: number } | { kind: 'beam'; i: number } | { kind: 'tri'; i: number } | { kind: 'mesh'; inst: Instance; mat?: MaterialInfo };

/** Triangles: render mode shows every visible part's; JBeam mode the focus part's (others dimmed with Other wire). */
function buildTriangles(wf: NonNullable<VehicleLoadedMsg['wireframe']>): void {
  if (!showTris.checked) return;
  const hiddenPart = wf.partPaths.map(isHidden);
  const visible: number[] = [];
  for (let t = 0; t < wf.triA.length; t++) if (!hiddenPart[wf.triPart[t]!]) visible.push(t);
  if (!editMode) {
    tris.build(wf, visible, { onTop: false, opacity: 0.35 });
    return;
  }
  if (!focus) return;
  const own = new Set(focus.rows.triangles);
  tris.build(wf, focus.rows.triangles, {
    dim: ctxWire.checked ? visible.filter((t) => !own.has(t)) : [],
    cursor: focus.cursor.triangles,
    selected: sel.tri,
    onTop: true,
    opacity: 0.4,
  });
}

function pick(ev: MouseEvent): Hit | undefined {
  const rect = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  // thresholds in world units, scaled with distance to the target so picking feels constant on screen
  const dist = camera.position.distanceTo(controls.target);
  raycaster.params.Points = { threshold: dist * 0.008 };
  raycaster.params.Line = { threshold: dist * 0.004 };
  // nodes win (they are small targets); otherwise the nearer of mesh and beam
  for (const set of nodeSets) {
    const h = raycaster.intersectObject(set.obj)[0];
    if (h?.index !== undefined) return { kind: 'node', i: set.idx[h.index]! };
  }
  // with nothing focused in edit mode, the ghost car is how you pick a part
  const meshHit = raycaster.intersectObjects(meshes.pickables(editMode && !focus), false).find((h) => h.object.userData.inst);
  let beamHit: { i: number; distance: number } | undefined;
  for (const set of beamSets) {
    const h = raycaster.intersectObject(set.obj)[0];
    if (h?.index !== undefined && (!beamHit || h.distance < beamHit.distance)) beamHit = { i: set.idx[Math.floor(h.index / 2)]!, distance: h.distance };
  }
  if (beamHit && (!meshHit || beamHit.distance <= meshHit.distance)) return { kind: 'beam', i: beamHit.i };
  const triHit = tris.pick(raycaster);
  if (triHit && (!meshHit || triHit.distance <= meshHit.distance)) return { kind: 'tri', i: triHit.i };
  if (meshHit) return { kind: 'mesh', inst: meshHit.object.userData.inst as Instance, mat: meshes.materialAt(meshHit) };
  return undefined;
}

function describe(hit: Hit): { text: string; src?: SrcRef; part: string } {
  if (hit.kind === 'mesh') {
    const i = hit.inst;
    const head =
      i.kind === 'flexbody'
        ? `flexbody ${i.mesh}${i.shownInGame ? '' : '  (not drawn in game: no nodes)'}`
        : i.kind === 'prop'
          ? `prop ${i.mesh}  func=${i.func || '-'}`
          : `${i.mesh} light prop  func=${i.func || '-'}  (marker only)`;
    return { text: [head, i.partPath, ...materialLines(hit.mat)].join('\n'), src: i.src, part: i.partPath };
  }
  const wf = data!.wireframe!;
  if (hit.kind === 'node') {
    const p = wf.nodePos.slice(3 * hit.i, 3 * hit.i + 3).map((v) => v.toFixed(3));
    const part = wf.partPaths[wf.nodePart[hit.i]!]!;
    return { text: `node ${wf.nodeIds[hit.i]}  (${p.join(', ')})\n${part}`, src: wf.srcs[wf.nodeSrc[hit.i]!], part };
  }
  if (hit.kind === 'tri') {
    const part = wf.partPaths[wf.triPart[hit.i]!]!;
    const kind = ['', '  NONCOLLIDABLE', '  pressure'][wf.triKind[hit.i]!] ?? '';
    return { text: `triangle ${triName(hit.i)}${kind}\n${part}`, src: wf.srcs[wf.triSrc[hit.i]!], part };
  }
  const part = wf.partPaths[wf.beamPart[hit.i]!]!;
  return {
    text: `beam ${wf.nodeIds[wf.beamA[hit.i]!]} – ${wf.nodeIds[wf.beamB[hit.i]!]}\n${part}`,
    src: wf.srcs[wf.beamSrc[hit.i]!],
    part,
  };
}

let downAt: { x: number; y: number } | undefined;
// Alt+drag: box-select own nodes (Shift adds). Capture phase + stopImmediatePropagation keeps orbit and gizmo out of it.
let boxFrom: { x: number; y: number; add: boolean } | undefined;
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    if (!editMode || !focus || !ev.altKey || ev.button !== 0) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    downAt = undefined;
    boxFrom = { x: ev.clientX, y: ev.clientY, add: ev.shiftKey };
    Object.assign(boxsel.style, { display: 'block', left: `${ev.clientX}px`, top: `${ev.clientY}px`, width: '0px', height: '0px' });
  },
  { capture: true },
);
window.addEventListener('pointermove', (ev) => {
  if (!boxFrom) return;
  Object.assign(boxsel.style, {
    left: `${Math.min(boxFrom.x, ev.clientX)}px`,
    top: `${Math.min(boxFrom.y, ev.clientY)}px`,
    width: `${Math.abs(ev.clientX - boxFrom.x)}px`,
    height: `${Math.abs(ev.clientY - boxFrom.y)}px`,
  });
});
window.addEventListener('pointerup', (ev) => {
  if (!boxFrom) return;
  const b = boxFrom;
  boxFrom = undefined;
  boxsel.style.display = 'none';
  if (!focus || !data?.wireframe) return;
  const [x0, x1] = [Math.min(b.x, ev.clientX), Math.max(b.x, ev.clientX)];
  const [y0, y1] = [Math.min(b.y, ev.clientY), Math.max(b.y, ev.clientY)];
  if (x1 - x0 < 3 && y1 - y0 < 3) return;
  const inside = focus.rows.nodes.filter((i) => {
    const [x, y] = nodeScreen(i);
    return x >= x0 && x <= x1 && y >= y0 && y <= y1;
  });
  remember();
  hideCard();
  sel = { nodes: b.add ? [...new Set([...(sel.nodes ?? []), ...inside])] : inside };
  rebuildGeometry();
  renderHud();
});
// Nodes win over the gizmo: its arrows often cover neighbouring nodes. Capture phase runs before the
// gizmo's own pointerdown, so a press on another node never grabs an arrow.
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    if (!editMode || ev.button !== 0 || !gizmo.object || !data?.wireframe) return;
    const hit = pick(ev);
    // a node wins, unless it is the single node the gizmo sits on (then its centre handle drags it)
    gizmo.enabled = !(hit?.kind === 'node' && !(gizmoMovers.length === 1 && gizmoMovers[0] === hit.i));
  },
  { capture: true },
);
canvas.addEventListener('pointerdown', (ev) => (downAt = { x: ev.clientX, y: ev.clientY }));
canvas.addEventListener('pointerup', (ev) => {
  // skin mode: Ctrl+click = "where is this on the flat skin?"; plain clicks / drags on layers: see "skin layers on the car"
  if (skinMode && ev.button === 0 && (ev.ctrlKey || ev.metaKey) && downAt && Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) <= 4) {
    locateFromCar(ev);
    return;
  }
  if (ev.button !== 0 || skinMode) return; // right = pan, 3/4 = back/forward
  gizmo.enabled = true;
  if (gizmoTouched) {
    gizmoTouched = false;
    return;
  }
  if (!downAt || Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) > 4) return; // it was a drag
  if (editMode && (ev.ctrlKey || ev.metaKey) && data?.wireframe) {
    placeCursor(ev);
    return;
  }
  const hit = data?.wireframe ? pick(ev) : undefined;
  if (editMode) {
    editClick(hit, ev);
    return;
  }
  if (!hit) {
    select(undefined);
    return;
  }
  const d = describe(hit);
  select(d.part);
  // shift+click on a mesh: open its material definition instead of the jbeam row
  const matSrc = hit.kind === 'mesh' ? hit.mat?.def?.src : undefined;
  if (ev.shiftKey && matSrc) send({ type: 'reveal', src: matSrc });
  else if (d.src) send({ type: 'reveal', src: d.src });
});

let hoverQueued = false;
canvas.addEventListener('pointermove', (ev) => {
  if (hoverQueued || !data?.wireframe) return;
  hoverQueued = true;
  requestAnimationFrame(() => {
    hoverQueued = false;
    const hit = ev.buttons ? undefined : pick(ev);
    if (!hit) {
      hover.style.display = 'none';
      return;
    }
    hover.textContent = describe(hit).text;
    hover.style.display = 'block';
    hover.style.left = `${ev.clientX + 12}px`;
    hover.style.top = `${ev.clientY + 12}px`;
  });
});
canvas.addEventListener('pointerleave', () => (hover.style.display = 'none'));

const LAYER_LEGEND: Record<ViewLayer, string> = {
  full: '',
  baseColor: 'Base colour: the albedo map × factor (no shading).',
  normal: 'Normal: tangent-space map (flat = lavender 0.5,0.5,1). BC5 maps store RG; Z is rebuilt.',
  roughness: 'Roughness: black = glossy, white = rough (map.r × roughnessFactor).',
  metallic: 'Metallic: black = dielectric, white = metal (map.r × metallicFactor).',
  ao: 'Ambient occlusion: white = unoccluded, dark = occluded (map.r).',
  opacity: 'Opacity: white = opaque (base alpha × opacity map × factor).',
  emissive: 'Emissive: map × emissiveFactor (clamped; the nits intensity is not shown).',
  uv: 'UV checker: 8×8 tiles per UV unit; red tint = outside 0..1 (tiling); colour ramp shows U/V direction.',
  lit: 'Lit preview: studio reflections from metallic, roughness and clear coat (normal maps not yet). Not the game\'s exact lighting.',
};

/** Hover lines for a mesh's material in the current layer. */
function materialLines(mat: MaterialInfo | undefined): string[] {
  if (!mat) return [];
  const lines = [`material ${mat.name}${mat.name !== mat.slot ? ` (slot ${mat.slot})` : ''}${mat.def ? '' : '  — not defined in any materials.json'}`];
  const layer = meshes.getLayer();
  if (mat.def && layer !== 'full' && layer !== 'uv' && layer !== 'lit') {
    const map = mat.def.maps[layer];
    lines.push(map ? `${layer}: ${map}` : `${layer}: no map (factor only, hatched)`);
  }
  if (mat.def && layer === 'lit') {
    const d = mat.def;
    const cc = d.layer2?.clearCoatFactor ?? d.clearCoatFactor;
    lines.push(`roughness ${d.layer2?.roughnessFactor ?? d.roughnessFactor ?? 1} · metallic ${d.layer2?.metallicFactor ?? d.metallicFactor ?? 0}${cc ? ` · clear coat ${cc}` : ''} (factors; maps multiply)`);
  }
  if (mat.def?.src) lines.push('shift+click: open material definition');
  return lines;
}

const paintColor = $<HTMLInputElement>('paintColor');
const paintReset = $<HTMLButtonElement>('paintReset');
/** Show the .pc paint in the picker (three.js converts linear <-> sRGB hex). */
function syncPaintPicker(): void {
  const p = meshes.pcPaint();
  paintColor.value = p ? `#${new THREE.Color(p[0], p[1], p[2]).getHexString()}` : '#cccccc';
}
paintColor.addEventListener('input', () => {
  const c = new THREE.Color(paintColor.value); // sRGB hex -> linear working space
  meshes.setPaint([c.r, c.g, c.b]);
});
paintReset.addEventListener('click', () => {
  meshes.setPaint(undefined);
  syncPaintPicker();
});

const layerSelect = $<HTMLSelectElement>('layer');
layerSelect.addEventListener('change', () => {
  meshes.setLayer(layerSelect.value as ViewLayer);
  renderHud();
});

function select(part: string | undefined): void {
  selectedPart = part;
  meshes.setSelected(part);
  rebuildGeometry();
  renderSide();
}

// ---------------------------------------------------------------- edit mode
function setEditMode(on: boolean): void {
  if (on === editMode) return;
  editMode = on;
  document.body.classList.toggle('editing', on);
  cursorMarker.visible = on && !!cursor3d;
  updateSwitch();
  hover.style.display = 'none';
  sel = {};
  hideCard();
  overviewOpen = false;
  if (on) meshes.setSelected(undefined);
  else {
    focus = null;
    focusPartName = undefined;
    focusNote = '';
    meshes.setSelected(selectedPart);
  }
  resize(); // the side panel collapses
  // the part selected in the render view becomes the focus
  send({ type: 'edit/mode', on, partPath: on ? selectedPart : undefined });
  rebuildGeometry();
  renderOverview();
  renderHud();
}
modeSwitch.addEventListener('click', (e) => {
  const mode = (e.target as HTMLElement).dataset.mode;
  if (mode === 'render' || mode === 'jbeam' || mode === 'skin') setMode(mode);
});

function updateSwitch(): void {
  const mode = skinMode ? 'skin' : editMode ? 'jbeam' : 'render';
  for (const s of modeSwitch.querySelectorAll('span')) s.classList.toggle('on', s.dataset.mode === mode);
}

/** Render | JBeam | Skin */
function setMode(mode: 'render' | 'jbeam' | 'skin'): void {
  if (mode === 'skin') {
    if (editMode) setEditMode(false);
    enterSkin();
  } else {
    if (skinMode) leaveSkin();
    setEditMode(mode === 'jbeam');
  }
  updateSwitch();
}

// ---------------------------------------------------------------- skin editor (docs/texture-editor-spec.md)
let skinMode = false;
const skinRaster = new SkinRaster();
skinRaster.maxWidth = renderer.capabilities.maxTextureSize;
/** Text layers' boxes, kept in step with their text and type settings (skinText.ts). */
const textBoxes = new TextBoxes();
/** The computer's fonts for text layers: the list is asked for when Skin mode opens, each face loaded when used. */
const skinFonts = new SkinFonts(
  (id) => send({ type: 'skin/fontData', id }),
  () => {
    // a face arrived (or failed): measure and draw the texts again
    skinRaster.fontsChanged();
    if (skinDoc) textBoxes.sync(skinDoc, skinFonts);
    skinRenderPending = true;
    skinPanel?.render();
    renderHud();
    invalidate();
  },
);
skinRaster.fonts = skinFonts;
skinFonts.onRefresh = () => send({ type: 'skin/fonts', refresh: true });
/** After a change: texts' boxes follow their text, linked mirrors their originals, mirrored texts their boxes. */
function followTextsAndMirrors(doc: SkinDoc): void {
  textBoxes.sync(doc, skinFonts);
  followMirrors(doc);
  textBoxes.sync(doc, skinFonts);
}
/** local storage key of the live quality (a view setting, not part of the project) */
const QUALITY_KEY = 'beamngViewer.liveQuality';
try {
  const q = localStorage.getItem(QUALITY_KEY);
  if (isLiveQuality(q)) skinRaster.quality = q;
} catch {
  // no storage: the default
}
let skinDoc: SkinDoc | undefined;
/** "Where is this?" (Ctrl+click on the car or the flat skin): markers on the car, and the last result for the HUD. */
const carLocate = new LocateMarkers(true);
scene.add(carLocate.group);
let locateNote = '';
let locateUv: [number, number] | undefined;
/** how long the last lookup took (ms; for tests) */
let locateMs = 0;
/** The project file (unset until saved or opened), unsaved changes, and the last file action's outcome for the HUD. */
let skinPath: string | undefined;
let skinDirty = false;
let skinNote = '';
/** Shapes, selection and the layers panel (created with the flat view). */
let skinTools: SkinTools | undefined;
let skinPanel: SkinPanel | undefined;
/** Redraw the skin canvases on the next frame (drags change the document many times per frame). */
let skinRenderPending = false;
/** Undo history: document snapshots (size, background, layers). */
const skinUndo: string[] = [];
const skinRedo: string[] = [];
/** The state before a pointer/slider change in progress (one undo step when it ends). */
let skinLiveBefore: string | undefined;

/** Redraw the skin canvases now if a change is waiting, and send the changed area to both views. */
function flushSkinRender(): void {
  if (!skinRenderPending || !skinDoc) return;
  skinRenderPending = false;
  skinRaster.render(skinDoc);
  skinRaster.upload(skinView ? [renderer, skinView.renderer] : [renderer]);
}

function pushSkinUndo(snap: string): void {
  skinUndo.push(snap);
  if (skinUndo.length > 200) skinUndo.shift();
  skinRedo.length = 0;
}

/** After any change to the document: redraw, mark unsaved, refresh panels. */
function skinChanged(): void {
  timed('changed', () => {
    skinRenderPending = true;
    skinTools?.prune();
    syncSubpart();
    skinPanel?.render();
    syncSkinInputs();
    markSkinDirty();
    renderHud();
  });
}

function undoSkin(redo = false): void {
  if (!skinDoc) return;
  skinTools?.cancelDrawing();
  flushSubpart();
  const from = redo ? skinRedo : skinUndo;
  const to = redo ? skinUndo : skinRedo;
  const snap = from.pop();
  if (!snap) return;
  to.push(skinSnapshot(skinDoc));
  Object.assign(skinDoc, JSON.parse(snap) as Partial<SkinDoc>);
  syncMirrors(skinDoc);
  skinChanged();
}

function resetSkinHistory(): void {
  skinUndo.length = 0;
  skinRedo.length = 0;
  skinLiveBefore = undefined;
  skinTools?.select([]);
}

const skinHost: ToolHost = {
  doc: () => skinDoc,
  edit: (fn) => {
    if (!skinDoc) return;
    skinHost.endLive(true);
    pushSkinUndo(skinSnapshot(skinDoc));
    fn(skinDoc);
    followTextsAndMirrors(skinDoc);
    skinChanged();
  },
  live: (fn) => {
    if (!skinDoc) return;
    skinLiveBefore ??= skinSnapshot(skinDoc);
    fn(skinDoc);
    // linked mirrors move with their originals while dragging
    followTextsAndMirrors(skinDoc);
    skinChanged();
  },
  endLive: (keep) => {
    const before = skinLiveBefore;
    if (before === undefined || !skinDoc) return;
    skinLiveBefore = undefined;
    if (keep) pushSkinUndo(before);
    else {
      Object.assign(skinDoc, JSON.parse(before) as Partial<SkinDoc>);
      syncMirrors(skinDoc);
      skinChanged();
    }
  },
  fonts: () => skinFonts,
  newMaterial: () => structuredClone(skinPanel?.defaults ?? { color: '#000714', metallic: 0.08, roughness: 0.48 }),
  lineWidth: () => (skinPanel?.lineWidthPx ?? 16) / (skinDoc?.height ?? 4096),
  note: (text) => {
    skinNote = text;
    renderHud();
  },
  changed: () => {
    pointBoxBtn.classList.toggle('on', !!skinTools?.pointBox);
    guidesBtn.classList.toggle('on', !!skinTools?.guidesShown);
    snapBtn.classList.toggle('on', !!skinTools?.snapOn);
    skinPanel?.render();
    for (const b of document.querySelectorAll<HTMLButtonElement>('#skinTools [data-tool]')) b.classList.toggle('on', b.dataset.tool === skinTools?.tool);
    renderHud();
  },
};
for (const b of document.querySelectorAll<HTMLButtonElement>('#skinTools [data-tool]')) b.addEventListener('click', () => skinTools?.setTool(b.dataset.tool as SkinTool));
$<HTMLButtonElement>('skinFlipH').addEventListener('click', () => skinTools?.flipSelection('h'));
// the handles box around selected points (Q3), on or off
const pointBoxBtn = $<HTMLButtonElement>('skinPointBox');
pointBoxBtn.addEventListener('click', () => {
  if (skinTools) skinTools.pointBox = !skinTools.pointBox;
});
// rulers and guides shown (Shift+click: remove every guide), snapping to them on
const guidesBtn = $<HTMLButtonElement>('skinGuides');
guidesBtn.addEventListener('click', (e) => {
  if (!skinTools) return;
  if (e.shiftKey) skinTools.clearGuides();
  else skinTools.guidesShown = !skinTools.guidesShown;
});
const snapBtn = $<HTMLButtonElement>('skinSnap');
snapBtn.addEventListener('click', () => {
  if (skinTools) skinTools.snapOn = !skinTools.snapOn;
});
$<HTMLButtonElement>('skinFlipV').addEventListener('click', () => skinTools?.flipSelection('v'));
$<HTMLButtonElement>('skinUndo').addEventListener('click', () => undoSkin());
$<HTMLButtonElement>('skinRedo').addEventListener('click', () => undoSkin(true));

/** Keys in Skin mode (outside text fields). Returns whether the key was used. */
function skinKey(e: KeyboardEvent): boolean {
  const t = skinTools;
  if (!t) return false;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  // G / S / R on points in progress (Q3): every key goes to it
  if (t.transformKey(e)) return true;
  // Subpart mode: B / L, the lasso's keys, Esc
  if (subpartKey(e)) return true;
  // the layer's style (U3): Ctrl+Alt, as Ctrl+C / Ctrl+V copy and paste whole layers
  if (ctrl && e.altKey && key === 'c') {
    t.copyStyleOfSelection();
    return true;
  }
  if (ctrl && e.altKey && key === 'v') {
    t.pasteStyleOnSelection();
    return true;
  }
  if (ctrl && key === 'z') {
    undoSkin(e.shiftKey);
    return true;
  }
  if (ctrl && key === 'y') {
    undoSkin(true);
    return true;
  }
  if (ctrl && key === 'd') {
    t.duplicateSelection();
    return true;
  }
  if (ctrl && key === 'a') {
    t.selectAll();
    return true;
  }
  if (ctrl || e.altKey) return false;
  // with points of a polygon/line selected (Q3): G moves, S scales, R rotates them, like Blender (else G groups,
  // R is the rectangle)
  if (!e.shiftKey && (key === 'g' || key === 's' || key === 'r') && t.startTransform(key === 'g' ? 'grab' : key === 's' ? 'scale' : 'rotate')) return true;
  if (e.key === 'Escape') {
    if (skinView?.pickMesh) {
      setHideMeshMode(false);
      return true;
    }
    if (t.cancelDrawing()) return true;
    if (t.clearPoints()) return true;
    if (t.clearGuide()) return true;
    if (patternPasteArmed) {
      patternPasteArmed = false;
      skinNote = '';
      renderHud();
      return true;
    }
    if (locateNote) {
      clearLocate();
      renderHud();
      return true;
    }
    if (t.selection.length) {
      t.select([]);
      return true;
    }
    return false;
  }
  if (e.key === 'Enter' && t.drawingPoints) {
    t.closePolygon();
    return true;
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    if (e.key === 'Backspace' && t.undoPolygonPoint()) return true;
    t.deleteSelection();
    return true;
  }
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const a = arrows[e.key];
  if (a && skinDoc) {
    const n = e.shiftKey ? 10 : 1;
    t.nudge((a[0] * n) / skinDoc.width, (a[1] * n) / skinDoc.height);
    return true;
  }
  if (key === 'i') {
    skinFileAction('image');
    return true;
  }
  if (e.shiftKey && key === 'm') {
    mirrorSkinSelection();
    return true;
  }
  if (e.shiftKey && (key === 'h' || key === 'v')) {
    t.flipSelection(key);
    return true;
  }
  if (key === 'g') {
    // not Ctrl+G: VS Code gets every key a webview sees, and Ctrl+G opens "Go to line"
    if (e.shiftKey) t.ungroupSelection();
    else t.groupSelection();
    return true;
  }
  const tool = TOOL_KEYS[key];
  if (tool) {
    t.setTool(tool);
    return true;
  }
  return false;
}

/** 0..1 -> a slider value in % with 0.1 steps (fine enough to hit every byte level of an exported map). */
const pct = (v: number) => Math.round(v * 1000) / 10;

/** Export clicked on a never-saved project: save first, then export. */
let exportAfterSave = false;
let renderAfterSave = false;
let skinBusy = false;
/** created on first use: a second WebGL context only when the skin editor is opened */
let skinView: SkinView | undefined;
let skinInfo: ReturnType<MeshLayer['skinInfo']> | undefined;
let layerBeforeSkin: ViewLayer = 'full';

function enterSkin(): void {
  if (skinMode) return;
  skinMode = true;
  if (!skinFonts.listed) send({ type: 'skin/fonts' });
  document.body.classList.add('skinning');
  hover.style.display = 'none';
  if (!skinView) {
    skinView = new SkinView(flatCanvas, send, skinRaster.textures);
    skinView.onChange = renderHud;
    skinView.onLocate = locateFromFlat;
    skinView.onPickMesh = pickedMesh;
    skinView.onBrush = (u, v, r, phase, remove) => subpartStroke(phase, () => (subpart ? subpart.pt.brush(u - Math.floor(u), v - Math.floor(v), r, skinView!.getAspect()) : []), remove);
    skinView.onBrushLinked = (u, v, remove) => subpartLinked(subpart?.pt.containing(u - Math.floor(u), v - Math.floor(v))[0], remove);
    skinView.onBrushSize = setBrushSize;
    skinView.onLasso = subpartLasso;
    skinView.onHoverMesh = (mesh) => {
      if (pickMode === 'draw') skinNote = mesh ? `Draw on part: ${mesh} (click to draw on it; Esc ends)` : DRAW_HELP;
      else skinNote = mesh ? `Hide mesh: ${mesh} (click hides it; Esc ends)` : HIDE_HELP;
      renderHud();
    };
    skinTools = new SkinTools(skinView, flatCanvas, flatOverlay, skinHost);
    skinPanel = new SkinPanel($('skinPanel'), skinTools, skinHost);
    skinPanel.pictureMissing = (file) => !skinRaster.hasPicture(file);
    skinPanel.onMirror = () => mirrorSkinSelection();
    skinPanel.mirrorTrouble = (id) => mirrorTrouble.get(id);
    skinPanel.skinParts = () => [...skinParts()].sort();
    skinPanel.onShowPart = (part) => skinView?.highlightMesh(part);
    skinPanel.onSubpart = startSubpart;
    skinPanel.subpartActive = () => subpart && { group: subpart.group, part: subpart.part, mode: subpart.mode };
    skinPanel.onSubpartMode = setSubpartMode;
    skinPanel.setPresets(savedPresets);
    skinPanel.onSavePreset = (name, material) => {
      const tileFile = material.pattern && !material.pattern.tile.startsWith('builtin:') ? material.pattern.tile : undefined;
      const bytes = tileFile && skinPictureBytes.get(tileFile);
      send({ type: 'skin/savePreset', preset: { name, material, ...(tileFile && bytes ? { tile: { file: tileFile, base64: toBase64(bytes) } } : {}) } });
    };
    skinPanel.onDeletePreset = (name) => send({ type: 'skin/deletePreset', name });
    skinPanel.onUsePreset = (p) => {
      // a picture tile the project doesn't have yet goes to the host first (like pasted layers' pictures)
      if (!p.tile || skinRaster.hasPicture(p.tile.file)) return skinPanel?.useMaterial(p.material);
      const tile = p.tile;
      pendingPictureUse = (renamed) => {
        const file = renamed[tile.file] ?? tile.file;
        const bytes = fromBase64(tile.base64);
        skinPictureBytes.set(file, bytes);
        void decodePicture(bytes).then((pic) => {
          skinRaster.setPicture(file, pic);
          skinPanel?.useMaterial({ ...p.material, pattern: { ...p.material.pattern!, tile: file } });
        });
      };
      send({ type: 'skin/pasteImages', images: [{ file: tile.file, bytes: fromBase64(tile.base64) }] });
    };
    skinPanel.onPatternPicture = (via) => {
      if (via === 'file') send({ type: 'skin/image', purpose: 'pattern' });
      else {
        patternPasteArmed = true;
        skinNote = 'Pattern: press Ctrl+V to paste the tile picture (e.g. a few pixels cut from a data map); Esc cancels.';
        renderHud();
      }
    };
  }
  skinDoc ??= newSkinDoc();
  syncSkinInputs();
  skinHost.changed();
  skinRenderPending = true;
  flushSkinRender();
  meshes.setSkinOverride(skinRaster.textures);
  layerBeforeSkin = meshes.getLayer();
  applyCarLayer();
  resize();
  rebuildGeometry(); // no node/beam wire while painting
  refreshSkin();
  skinView.fit();
  renderHud();
}

function leaveSkin(): void {
  if (!skinMode) return;
  endSubpart();
  setHideMeshMode(false);
  skinMode = false;
  document.body.classList.remove('skinning');
  clearLocate();
  meshes.setSkinOverride(undefined);
  layerSelect.value = layerBeforeSkin;
  meshes.setLayer(layerBeforeSkin);
  resize();
  rebuildGeometry();
  renderHud();
}

function applyCarLayer(): void {
  const l: ViewLayer = skinIn.lit.checked ? 'lit' : 'full';
  layerSelect.value = l;
  meshes.setLayer(l);
}

/** Skin materials, layout, reference and mask from what is loaded now (after meshes/materials arrive). */
function refreshSkin(): void {
  if (!skinMode || !skinView) return;
  loadHiddenUvMeshes();
  skinInfo = meshes.skinInfo();
  skinView.setLayout(skinInfo.layout);
  skinView.setReference(skinInfo.colorMap);
  skinView.setCoverage(skinInfo.parts);
  skinView.setMeshTris(skinInfo.tris);
  // draw on one part: clipped groups take the parts' triangles (hidden meshes have none: drawn unclipped)
  const tris = skinInfo.tris;
  skinRaster.setClipSource((part) => tris.get(part));
  // the subpart being brushed takes the new triangles (the choice follows the document)
  skinInfoGen++;
  if (subpart) {
    const t = tris.get(subpart.part);
    if (!t) endSubpart();
    else {
      subpart.pt = partTris(t);
      syncSubpart();
    }
  }
  skinRenderPending = true;
  // the car's pieces may have changed: the mirror collects them again
  mirrorLook = undefined;
  renderPairs();
  showMeshesBtn.textContent = `Show hidden (${skinInfo.hiddenFound.length})`;
  showMeshesBtn.disabled = skinInfo.hiddenFound.length === 0;
  applyGuides();
  renderHud();
}

// ---- meshes hidden from the flat view's layout lines and mask (stray UV bits that cover the real panels)
/** Mesh names hidden from the layout and mask, per vehicle model (a view setting in local storage, not part of the project). */
let hiddenUvMeshes = new Set<string>();
let hiddenUvModel = '';
const hiddenUvKey = (model: string) => `beamngViewer.hiddenUvMeshes.${model}`;
function loadHiddenUvMeshes(): void {
  const model = summary?.model ?? '';
  if (model === hiddenUvModel) return;
  hiddenUvModel = model;
  hiddenUvMeshes = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(hiddenUvKey(model)) ?? '[]') as unknown;
    if (Array.isArray(raw)) for (const n of raw) if (typeof n === 'string') hiddenUvMeshes.add(n);
  } catch {
    // no storage or a bad value: nothing hidden
  }
  meshes.setSkinIgnored(hiddenUvMeshes);
  mirrorLook = undefined;
}
/**
 * The hidden set changed: the editor stops (or starts again) using those meshes everywhere, and linked mirrors
 * are fitted again without them (one undo step).
 */
function hiddenUvChanged(): void {
  saveHiddenUvMeshes();
  meshes.setSkinIgnored(hiddenUvMeshes);
  refreshSkin();
  refitMirrors();
}
/** The car's pieces or the pairs changed: linked mirrors are fitted again (one undo step). */
function refitMirrors(): void {
  mirrorLook = undefined;
  if (skinDoc && [...walkLayers(skinDoc.layers)].some(({ layer }) => layer.mirror?.linked)) {
    skinHost.endLive(true);
    const before = skinSnapshot(skinDoc);
    mirrorSeen.clear();
    mirrorTrouble.clear();
    if (followMirrors(skinDoc)) {
      pushSkinUndo(before);
      skinChanged();
    }
  }
  carHandleKey = '';
}
function saveHiddenUvMeshes(): void {
  try {
    localStorage.setItem(hiddenUvKey(hiddenUvModel), JSON.stringify([...hiddenUvMeshes].sort()));
  } catch {
    // no storage: kept for this session only
  }
}
const hideMeshBtn = $<HTMLButtonElement>('skinHideMesh');
const showMeshesBtn = $<HTMLButtonElement>('skinShowMeshes');
const HIDE_HELP = 'Hide mesh: click a mesh on the flat skin (yellow under the pointer) or on the car to hide its layout lines and mask. Esc or the button ends.';
/** What a click on a mesh does while picking: hide it, or draw on it (item 5). */
let pickMode: 'hide' | 'draw' | undefined;
const drawOnPartBtn = $<HTMLButtonElement>('skinDrawOnPart');
const DRAW_HELP =
  'Draw on part: click a part on the flat skin (yellow under the pointer) or on the car. Selected layers go into a group clipped to it (else a new empty one); a selected clipped group gets the part added. Shift+click picks several parts (again: takes one off). Esc ends.';
function setPickMode(mode: 'hide' | 'draw' | undefined): void {
  if (!skinView) return;
  pickMode = mode;
  skinView.pickMesh = !!mode;
  hideMeshBtn.classList.toggle('on', mode === 'hide');
  drawOnPartBtn.classList.toggle('on', mode === 'draw');
  document.body.classList.toggle('pickmesh', !!mode);
  if (!mode) skinView.clearHover();
  skinNote = mode === 'hide' ? HIDE_HELP : mode === 'draw' ? DRAW_HELP : '';
  renderHud();
}
function setHideMeshMode(on: boolean): void {
  setPickMode(on ? 'hide' : undefined);
}
function pickedMesh(mesh: string, add = false): void {
  if (pickMode === 'draw') drawOnPart(mesh, add);
  else hideUvMesh(mesh);
}
/**
 * Draw on parts (item 5, Q1): a selected clipped group gets the part added (Shift: added, or taken off if it has
 * it); one selected unclipped group gets the clip; other selected layers are grouped into a new group clipped to
 * the part; with nothing selected a new empty one goes on top. It becomes the selection, so new shapes go into
 * it, and so the next Shift+click adds to it. A plain click ends the picking, Shift+click keeps it going. One undo
 * step each.
 */
function drawOnPart(part: string, add = false): void {
  const doc = skinDoc;
  const t = skinTools;
  if (!add) setPickMode(undefined);
  if (!doc || !t) return;
  const ids = outermost(doc, t.selection).filter((id) => !effectiveFlags(doc, id).locked);
  const only = ids.length === 1 ? findLayer(doc, ids[0]!)?.layer : undefined;
  const more = add ? ' Shift+click more parts to add them (again: takes one off); Esc ends.' : '';
  if (only?.type === 'group' && only.clip) {
    const was = only.clip.parts;
    const parts = add ? toggleClipPart(was, part) : was.includes(part) ? was : [...was, part];
    if (!parts) return skinHost.note(`"${only.name}" has to show on at least one part; ${part} is its last.${more}`);
    if (parts !== was) {
      skinHost.edit((d) => {
        const g = findLayer(d, only.id)?.layer;
        if (g?.type !== 'group') return;
        g.clip = withClipParts(g.clip, parts);
        // a name the editor gave follows the parts
        if (g.name === `On ${clipLabel(was)}`) g.name = `On ${clipLabel(parts)}`;
      });
    }
    t.select([only.id]);
    skinHost.note(`"${findLayer(skinDoc!, only.id)?.layer.name ?? only.name}" shows only on ${parts.join(', ')}.${more}`);
    return;
  }
  let id: string | undefined;
  let name = `On ${part}`;
  skinHost.edit((d) => {
    if (only?.type === 'group' && !only.clip) {
      const g = findLayer(d, only.id)?.layer;
      if (g?.type === 'group') {
        g.clip = { parts: [part] };
        id = g.id;
        name = g.name;
      }
      return;
    }
    const gid = idMaker(d)();
    if (ids.length) id = groupLayers(d, ids, gid);
    else {
      d.layers.push({ id: gid, name, visible: true, locked: false, opacity: 1, type: 'group', children: [], open: true });
      id = gid;
    }
    const g = id ? findLayer(d, id)?.layer : undefined;
    if (g?.type === 'group') {
      g.clip = { parts: [part] };
      g.name = name;
    }
  });
  if (!id) return;
  t.select([id]);
  skinHost.note(
    add
      ? `Drawing on ${part}: "${name}" shows only there.${more}`
      : `Drawing on ${part}: "${name}" shows only on that part, and new shapes go into it while it (or a layer in it) is selected. Select something outside it, or Esc, to draw on the whole skin.`,
  );
}
/** The flat view dims all but the part of the clipped group being drawn into (item 5). */
function updatePartFocus(): void {
  if (!skinView || !skinDoc || !skinTools || !skinInfo) return;
  skinView.setFocusPart(skinTools.drawGroup(skinDoc)?.clip?.parts, skinInfo.parts);
}
drawOnPartBtn.addEventListener('click', () => setPickMode(pickMode === 'draw' ? undefined : 'draw'));
// ---- mesh subpart (2026-12-07): a clipped group shows on only part of a part, chosen in Subpart mode (style pane:
// Draw on part → Subpart). Brush (B): left adds the triangles it touches, Shift+left takes off, double-click a
// linked piece, Shift+wheel sizes it; on the flat skin and the car. Lasso (L): an area drawn anywhere on the flat
// skin (never the car), freehand (drag) or by points (clicks), Shift: a cut. The document keeps the brushed
// triangles (faces) and, once a lasso is drawn, every later stroke as a step in order. One undo step per stroke
// (a double-click's two clicks merge into it).
type SubpartMode = 'brush' | 'lasso';
let subpart:
  | {
      group: string;
      part: string;
      pt: PartTris;
      mode: SubpartMode;
      /** the brushed triangles (faces) */
      sel: Set<number>;
      /** the steps after them (from the first lasso on) */
      steps: SubpartStep[];
      /** a stroke in progress; `tris`: its own triangles when it becomes a step */
      stroke?: { remove: boolean; moved: boolean; tris?: Set<number> };
      commitTimer?: number;
      /** counts changes (the flat view's fill is drawn again) */
      version: number;
    }
  | undefined;
const facePicker = new FacePicker();
const carBrush = $<HTMLDivElement>('carBrush');
const SUBPART_CLICK_MS = 400;
/** Counts skin refreshes (the car's triangles may have changed: the face picker builds again). */
let skinInfoGen = 0;

/** The subpart's group with its faces and steps for the part, as the document has them now. */
function subpartDoc(): { g: SkinGroup; points?: number[]; steps?: SubpartStep[] } | undefined {
  const g = subpart && skinDoc ? findLayer(skinDoc, subpart.group)?.layer : undefined;
  if (!subpart || g?.type !== 'group' || !g.clip?.parts.includes(subpart.part)) return undefined;
  return { g, points: g.clip.faces?.[subpart.part], steps: g.clip.steps?.[subpart.part] };
}
/** The part still shows whole (no faces, no steps). */
function subpartWhole(): boolean {
  const d = subpartDoc();
  return !d?.points && !d?.steps;
}
function startSubpart(group: string, part: string): void {
  if (subpart?.group === group && subpart.part === part) return endSubpart();
  const mode = subpart?.mode ?? 'brush';
  endSubpart();
  const tris = skinInfo?.tris.get(part);
  if (!tris || !skinView) {
    skinHost.note(`${part} is not on this car (or hidden): nothing to choose from`);
    return;
  }
  setPickMode(undefined);
  subpart = { group, part, pt: partTris(tris), mode, sel: new Set(), steps: [], version: 0 };
  syncSubpart();
  skinView.setSubpart(subpart.pt.tris);
  document.body.classList.add('brushing');
  setSubpartMode(mode);
}
function endSubpart(): void {
  if (!subpart) return;
  if (subpart.commitTimer !== undefined) clearTimeout(subpart.commitTimer);
  skinHost.endLive(true);
  subpart = undefined;
  facePicker.clear();
  if (skinView) {
    skinView.cancelLasso();
    skinView.brushOn = skinView.lassoOn = false;
    skinView.setSubpart(undefined);
  }
  document.body.classList.remove('brushing');
  carBrush.classList.remove('on');
  skinNote = '';
  skinPanel?.render();
  renderHud();
}
function setSubpartMode(mode: SubpartMode): void {
  if (!subpart || !skinView) return;
  flushSubpart();
  skinView.cancelLasso();
  subpart.mode = mode;
  skinView.brushOn = mode === 'brush';
  skinView.lassoOn = mode === 'lasso';
  if (mode === 'lasso') carBrush.classList.remove('on');
  showSubpart();
  skinPanel?.render();
}
/** The HUD line from the current choice (the fill on the flat view is drawn with the overlay). */
function showSubpart(): void {
  if (!subpart || !skinView) return;
  subpart.version++;
  const { pt, sel, part, steps, mode } = subpart;
  const d = subpartDoc();
  const whole = subpartWhole() && !sel.size && !steps.length;
  const what = whole ? 'whole part (nothing chosen yet)' : `${sel.size} of ${pt.count} triangles${steps.length ? ` + ${steps.length} step(s) after them` : ''}`;
  const how =
    mode === 'brush'
      ? `Brush: left drag adds, Shift+left takes off${whole ? ' (from the whole part)' : ''}, double-click a whole piece, Shift+wheel size (${Math.round(skinView.brushPx)} px); on the flat skin or the car. L: lasso.`
      : `Lasso (flat skin only): drag freehand, or click points and close on the first point / double-click / Enter; Shift at the start cuts${whole ? ' (from the whole part)' : ''}; Backspace drops a point, Esc the lasso. B: brush.`;
  skinNote = `Subpart of ${part} in "${d?.g.name ?? ''}": ${what}. ${how} Done or Esc ends.`;
  renderHud();
}
/** Brush hits: into the stroke's own step, or added to / taken off the triangles (the first take-off on a whole part starts from all of it). */
function subpartHit(hits: Iterable<number>, remove: boolean): void {
  const s = subpart;
  if (!s) return;
  if (s.stroke?.tris) for (const i of hits) s.stroke.tris.add(i);
  else {
    if (remove && !s.sel.size && subpartWhole()) for (let i = 0; i < s.pt.count; i++) s.sel.add(i);
    for (const i of hits) {
      if (remove) s.sel.delete(i);
      else s.sel.add(i);
    }
  }
  showSubpart();
}
/** A subpart click waiting to see if it is a double-click is committed now (before undo, save, ...). */
function flushSubpart(): void {
  if (subpart?.commitTimer === undefined) return;
  clearTimeout(subpart.commitTimer);
  subpart.commitTimer = undefined;
  skinHost.endLive(true);
}
/** Write the choice into the group: live (a brush stroke; its undo step ends on commit) or as one edit. */
function subpartWrite(how: 'live' | 'edit'): void {
  const s = subpart;
  if (!s || !subpartDoc()) return;
  const faces = s.sel.size || !s.steps.length || subpartDoc()?.points ? s.pt.points(s.sel) : undefined;
  const steps = s.steps.length ? structuredClone(s.steps) : undefined;
  skinHost[how]((d) => {
    const g = findLayer(d, s.group)?.layer;
    if (g?.type !== 'group' || !g.clip) return;
    if (faces) g.clip.faces = { ...g.clip.faces, [s.part]: faces };
    else if (g.clip.faces) {
      delete g.clip.faces[s.part];
      if (!Object.keys(g.clip.faces).length) delete g.clip.faces;
    }
    if (steps) g.clip.steps = { ...g.clip.steps, [s.part]: steps };
  });
}
function subpartStroke(phase: 'down' | 'move' | 'up', hits: () => Iterable<number>, remove: boolean): void {
  const s = subpart;
  if (!s) return;
  if (!subpartDoc()) return endSubpart();
  if (phase === 'down') {
    // a second click soon after the first: the two may be a double-click, so they stay one step for now
    if (s.commitTimer !== undefined) clearTimeout(s.commitTimer);
    s.commitTimer = undefined;
    // after a lasso, strokes are steps of their own (so they come after it)
    s.stroke = { remove, moved: false, ...(s.steps.length ? { tris: new Set<number>() } : {}) };
  } else if (phase === 'move') {
    if (!s.stroke) return;
    s.stroke.moved = true;
  }
  if (!s.stroke) return;
  subpartHit(hits(), s.stroke.remove);
  if (phase !== 'up') return;
  const { moved, tris, remove: cut } = s.stroke;
  s.stroke = undefined;
  if (tris?.size) s.steps.push(cut ? { tris: s.pt.points(tris), cut: true } : { tris: s.pt.points(tris) });
  subpartWrite('live');
  if (moved) skinHost.endLive(true);
  else
    s.commitTimer = window.setTimeout(() => {
      s.commitTimer = undefined;
      skinHost.endLive(true);
    }, SUBPART_CLICK_MS);
}
/** Double-click: the clicks before it are undone, and the whole piece under the pointer is added (or taken off). */
function subpartLinked(tri: number | undefined, remove: boolean): void {
  const s = subpart;
  if (!s) return;
  if (s.commitTimer !== undefined) clearTimeout(s.commitTimer);
  s.commitTimer = undefined;
  skinHost.endLive(false);
  syncSubpart();
  if (tri !== undefined) {
    const piece = s.pt.linked(tri);
    if (s.steps.length) s.steps.push(remove ? { tris: s.pt.points(piece), cut: true } : { tris: s.pt.points(piece) });
    else subpartHit(piece, remove);
    subpartWrite('edit');
  }
  showSubpart();
}
/** A lasso closed on the flat skin: a step (a cut on a whole part starts from all of it). One undo step. */
function subpartLasso(pts: number[], cut: boolean): void {
  const s = subpart;
  if (!s || !subpartDoc()) return;
  flushSubpart();
  if (cut && !s.sel.size && !s.steps.length && subpartWhole()) for (let i = 0; i < s.pt.count; i++) s.sel.add(i);
  s.steps.push(cut ? { lasso: pts, cut: true } : { lasso: pts });
  subpartWrite('edit');
  showSubpart();
}
/** After undo/redo or any other change: the choice follows the document (ends when the group or part is gone). */
function syncSubpart(): void {
  if (!subpart || subpart.stroke || skinLiveBefore !== undefined) return;
  const d = subpartDoc();
  if (!d) return endSubpart();
  subpart.sel = d.points ? subpart.pt.select(d.points) : new Set();
  subpart.steps = structuredClone(d.steps ?? []);
  showSubpart();
}
function setBrushSize(px: number): void {
  if (!skinView) return;
  skinView.brushPx = Math.min(300, Math.max(2, px));
  showSubpart();
}
/** Subpart keys: B brush, L lasso, Enter / Backspace / Esc for the lasso, Esc ends. */
function subpartKey(e: KeyboardEvent): boolean {
  if (!subpart || !skinView || e.ctrlKey || e.metaKey || e.altKey) return false;
  const key = e.key.toLowerCase();
  if (key === 'b' || key === 'l') {
    setSubpartMode(key === 'b' ? 'brush' : 'lasso');
    return true;
  }
  if (e.key === 'Enter') return skinView.finishLasso();
  if (e.key === 'Backspace') return skinView.popLassoPoint();
  if (e.key === 'Escape') {
    if (!skinView.cancelLasso()) endSubpart();
    return true;
  }
  return false;
}

/** The subpart as it will show, filled yellow on the flat view (cached until it or the view changes); the lasso being drawn. */
const subFill = { key: '', canvas: document.createElement('canvas') };
function drawSubpartOverlay(): void {
  const s = subpart;
  if (!s || !skinView) return;
  const c = flatOverlay;
  const ctx = c.getContext('2d')!;
  const dpr = window.devicePixelRatio || 1;
  const { ox, oy, k, aspect } = skinView.screenMap();
  const key = `${s.version}|${ox},${oy},${k}|${c.width}x${c.height}`;
  if (key !== subFill.key) {
    subFill.key = key;
    const f = subFill.canvas;
    f.width = c.width;
    f.height = c.height;
    const fc = f.getContext('2d')!;
    const whole = !s.sel.size && !s.steps.length && !s.stroke && subpartWhole();
    const steps = [...s.steps, ...(s.stroke?.tris?.size ? [{ tris: s.pt.points(s.stroke.tris), ...(s.stroke.remove ? { cut: true as const } : {}) }] : [])];
    const faces = whole ? undefined : s.pt.points(s.sel);
    paintPartArea(fc, s.pt.tris, faces, whole ? undefined : steps, aspect * k * dpr, k * dpr, ox * dpr, oy * dpr, 0);
    fc.globalCompositeOperation = 'source-in';
    fc.fillStyle = '#ffd700';
    fc.fillRect(0, 0, f.width, f.height);
    fc.globalCompositeOperation = 'source-over';
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 0.35;
  ctx.drawImage(subFill.canvas, 0, 0);
  ctx.globalAlpha = 1;
  const d = skinView.lassoDraft();
  if (!d || d.pts.length < 2) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = (u: number, v: number): [number, number] => [ox + u * aspect * k, oy + v * k];
  const path = new Path2D();
  for (let i = 0; i + 1 < d.pts.length; i += 2) {
    const [x, y] = at(d.pts[i]!, d.pts[i + 1]!);
    if (i) path.lineTo(x, y);
    else path.moveTo(x, y);
  }
  if (d.hover) path.lineTo(...at(...d.hover));
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke(path);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = d.cut ? '#ff5050' : '#ffd700';
  ctx.stroke(path);
  // the first point: a click there closes the lasso
  const [fx, fy] = at(d.pts[0]!, d.pts[1]!);
  ctx.beginPath();
  ctx.arc(fx, fy, 5, 0, Math.PI * 2);
  ctx.stroke();
}

// the subpart brush on the car: a press on the car paints (on empty space it still orbits)
function carBrushAt(ev: MouseEvent): void {
  const r = skinView?.brushPx ?? 24;
  carBrush.style.left = `${ev.clientX - r}px`;
  carBrush.style.top = `${ev.clientY - r}px`;
  carBrush.style.width = carBrush.style.height = `${2 * r}px`;
}
function carSubpartHits(ev: MouseEvent, r: number): Set<number> {
  const s = subpart;
  if (!s) return new Set();
  facePicker.setPart(`${s.part}|${skinInfoGen}|${hidden.size}`, meshes.skinFaces(s.part), s.pt);
  const rect = canvas.getBoundingClientRect();
  return facePicker.pick(renderer, scene, camera, ev.clientX - rect.left, ev.clientY - rect.top, r);
}
let carPainting = false;
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    // the lasso is for the flat skin only: on the car a press still turns the camera
    if (!skinMode || subpart?.mode !== 'brush' || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const rect = canvas.getBoundingClientRect();
    mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(mouse, camera);
    if (!raycaster.intersectObjects(meshes.pickables(true), false).length) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    canvas.setPointerCapture(ev.pointerId);
    carPainting = true;
    const r = skinView?.brushPx ?? 24;
    subpartStroke('down', () => carSubpartHits(ev, r), ev.shiftKey);
  },
  { capture: true },
);
canvas.addEventListener(
  'pointermove',
  (ev) => {
    carBrush.classList.toggle('on', subpart?.mode === 'brush' && skinMode);
    if (subpart?.mode !== 'brush') return;
    carBrushAt(ev);
    if (!carPainting) return;
    ev.stopImmediatePropagation();
    const r = skinView?.brushPx ?? 24;
    subpartStroke('move', () => carSubpartHits(ev, r), false);
  },
  { capture: true },
);
canvas.addEventListener('pointerleave', () => carBrush.classList.remove('on'));
canvas.addEventListener(
  'pointerup',
  (ev) => {
    if (!carPainting) return;
    ev.stopImmediatePropagation();
    carPainting = false;
    carBrushClick = true;
    const r = skinView?.brushPx ?? 24;
    subpartStroke('up', () => carSubpartHits(ev, r), false);
  },
  { capture: true },
);
// the click after a brush stroke selects nothing on the car
let carBrushClick = false;
canvas.addEventListener(
  'click',
  (ev) => {
    if (!carBrushClick) return;
    carBrushClick = false;
    ev.stopImmediatePropagation();
  },
  { capture: true },
);
canvas.addEventListener(
  'dblclick',
  (ev) => {
    if (!skinMode || subpart?.mode !== 'brush') return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    const hit = [...carSubpartHits(ev, 0)][0];
    subpartLinked(hit, ev.shiftKey);
  },
  { capture: true },
);
canvas.addEventListener(
  'wheel',
  (ev) => {
    if (!skinMode || subpart?.mode !== 'brush' || !ev.shiftKey) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    setBrushSize((skinView?.brushPx ?? 24) * Math.exp(-(ev.deltaY || ev.deltaX) * 0.0015));
    carBrushAt(ev);
  },
  { capture: true, passive: false },
);

function hideUvMesh(mesh: string): void {
  hiddenUvMeshes.add(mesh);
  hiddenUvChanged();
  skinNote = `Hidden from the layout and mask: ${mesh} (${hiddenUvMeshes.size} hidden; Show hidden brings them back). Click another, or Esc to end.`;
  renderHud();
}
hideMeshBtn.addEventListener('click', () => setPickMode(pickMode === 'hide' ? undefined : 'hide'));

// ---- M4: the part pairs table (which part each part mirrors onto; the user's fixes kept per vehicle by the host)
let allPairs: AllPartPairs = {};
const pairsBtn = $<HTMLButtonElement>('skinPairs');
const pairsBox = $<HTMLDivElement>('pairsBox');
const vehiclePairs = (): PartPairs => allPairs[summary?.model ?? ''] ?? {};
const skinParts = (): Set<string> => new Set(skinInfo ? skinInfo.tris.keys() : []);
/** The partner candidates the mirror uses: the user's pair, else the name's, else any part (by shape). */
function mirrorPartners(): (mesh: string) => string[] {
  return pairPartners(vehiclePairs(), skinParts());
}
/** The part a part mirrors onto, if known (its pair, yours or by name): a multi-part clip's other parts (Q1). */
function partnerOfPart(part: string): string | undefined {
  return mirrorPartners()(part)[0];
}
function pairsChanged(): void {
  refitMirrors();
  renderPairs();
  renderHud();
}
function changePair(part: string, onto: string | undefined): void {
  const model = summary?.model ?? '';
  const next = setPair(vehiclePairs(), part, onto);
  // shown at once; the host keeps it and sends every vehicle's pairs back
  allPairs = { ...allPairs, [model]: next };
  send({ type: 'skin/savePairs', model, pairs: next });
  pairsChanged();
  skinNote = onto === undefined ? `${part} mirrors automatically again` : `${part} mirrors onto ${onto === ANY_PART ? 'any part (by shape)' : onto === part ? 'itself' : onto}`;
  renderHud();
}
let pairsMs = 0;
function renderPairs(): void {
  pairsBtn.classList.toggle('on', pairsBox.classList.contains('on'));
  if (!pairsBox.classList.contains('on')) return;
  const set = skinParts();
  const parts = [...set].sort();
  const pairs = vehiclePairs();
  const t0 = performance.now();
  const look = parts.length ? (mirrorLook ??= meshes.skinMirrorPieces(mirrorPartners())) : undefined;
  const el = (tag: string, text = '', cls = '') => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const head = el('div', '', 'head');
  head.append(el('b', `Part pairs (mirror) · ${summary?.model ?? ''}`));
  const reset = el('button', 'All automatic') as HTMLButtonElement;
  reset.type = 'button';
  reset.id = 'pairsReset';
  reset.disabled = Object.keys(pairs).length === 0;
  reset.title = 'Forget your fixes for this vehicle: every part mirrors by name, else by shape';
  reset.addEventListener('click', () => {
    const model = summary?.model ?? '';
    allPairs = { ...allPairs, [model]: {} };
    send({ type: 'skin/savePairs', model, pairs: {} });
    pairsChanged();
  });
  const close = el('button', '✕') as HTMLButtonElement;
  close.type = 'button';
  close.title = 'Close';
  close.addEventListener('click', () => {
    pairsBox.classList.remove('on');
    skinView?.highlightMesh(undefined);
    renderPairs();
  });
  head.append(reset, close);
  const table = el('table');
  const hr = el('tr');
  for (const t of ['Part', 'Mirrors onto', 'Found by', 'Lands on']) hr.append(el('th', t));
  table.append(hr);
  for (const part of parts) {
    const tr = el('tr');
    tr.dataset.part = part;
    const auto = pairOf({}, set, part);
    const cur = pairOf(pairs, set, part);
    const sel = document.createElement('select');
    const opt = (value: string, text: string) => {
      const o = el('option', text) as HTMLOptionElement;
      o.value = value;
      sel.append(o);
    };
    opt('', `Auto (${auto.source === 'name' ? auto.partner! : 'by shape'})`);
    opt(ANY_PART, 'Any part (by shape)');
    opt(part, 'Itself (centre part)');
    for (const p of parts) if (p !== part) opt(p, p);
    sel.value = pairs[part] ?? '';
    sel.addEventListener('change', () => changePair(part, sel.value === '' ? undefined : sel.value));
    const lands = look?.landsOn(part) ?? { onto: [], errors: [] };
    // a named / chosen partner the pieces don't land on (or errors) is worth a look
    const off = (cur.partner !== undefined && !lands.onto.includes(cur.partner)) || lands.errors.length > 0;
    const landsText = [...lands.onto, ...lands.errors.map((e) => `⚠ ${e}`)].join(', ') || '—';
    const td = el('td');
    td.append(sel);
    tr.append(el('td', part), td, el('td', cur.source === 'yours' ? 'your fix' : cur.source === 'name' ? 'name' : 'shape', 'src'), el('td', landsText, off ? 'bad' : ''));
    tr.addEventListener('mouseenter', () => skinView?.highlightMesh(part));
    tr.addEventListener('mouseleave', () => skinView?.highlightMesh(undefined));
    table.append(tr);
  }
  pairsMs = performance.now() - t0;
  const foot = el('div', parts.length ? `${parts.length} skin parts; hover a row to see it on the flat skin. Checked in ${Math.round(pairsMs)} ms.` : 'No skin parts on this car.', 'src');
  pairsBox.replaceChildren(head, table, foot);
}
pairsBtn.addEventListener('click', () => {
  pairsBox.classList.toggle('on');
  if (!pairsBox.classList.contains('on')) skinView?.highlightMesh(undefined);
  renderPairs();
});
showMeshesBtn.addEventListener('click', () => {
  hiddenUvMeshes.clear();
  hiddenUvChanged();
  skinNote = '';
  renderHud();
});
// on the car: a click on a skin mesh hides it (dragging on empty space still orbits)
let swallowCarClick = false;
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    if (!skinMode || !skinView?.pickMesh || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const at = skinUvFromCar(ev);
    if (!at) return;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    swallowCarClick = true;
    pickedMesh(at.mesh, ev.shiftKey);
  },
  { capture: true },
);
for (const t of ['pointerup', 'click'] as const) {
  canvas.addEventListener(
    t,
    (ev) => {
      if (!swallowCarClick) return;
      ev.stopImmediatePropagation();
      if (t === 'click') swallowCarClick = false;
    },
    { capture: true },
  );
}

function applyGuides(): void {
  skinView?.setGuides({ layout: skinIn.layout.checked, mask: skinIn.mask.checked, reference: skinIn.ref.checked, refOpacity: Number(skinIn.refOpacity.value) / 100, lineColor: skinIn.lineColor.value, lineOpacity: Number(skinIn.lineOpacity.value) / 100, contrast: skinIn.contrast.checked });
}

function newSkinDoc(): SkinDoc {
  return blankSkin(summary?.model ?? 'vehicle', skinView?.state().aspect ?? 2);
}

function syncSkinInputs(): void {
  if (!skinDoc) return;
  // export sizes keep the document's aspect
  const aspect = skinDoc.width / skinDoc.height;
  const widths = [...new Set([...EXPORT_WIDTHS, skinDoc.width])].sort((a, b) => a - b);
  skinIn.size.replaceChildren(
    ...widths.map((w) => {
      const o = document.createElement('option');
      o.value = String(w);
      o.textContent = `${w}×${Math.round(w / aspect)}`;
      return o;
    }),
  );
  skinIn.size.value = String(skinDoc.width);
  // live quality: each option with the size it gives for this project (capped at the export size and the GPU limit)
  const doc = skinDoc;
  const was = skinRaster.quality;
  for (const o of skinIn.quality.options) {
    if (!isLiveQuality(o.value)) continue;
    skinRaster.quality = o.value;
    const w = skinRaster.liveWidth(doc);
    const text = `${o.value} · ${w}×${Math.max(1, Math.round((w * doc.height) / doc.width))}`;
    if (o.textContent !== text) o.textContent = text;
  }
  skinRaster.quality = was;
  skinIn.quality.value = was;
  skinIn.color.value = skinDoc.background.color;
  skinIn.metal.value = String(pct(skinDoc.background.metallic));
  skinIn.rough.value = String(pct(skinDoc.background.roughness));
}

// background: one undo step per slider drag / colour pick
for (const el2 of [skinIn.color, skinIn.metal, skinIn.rough]) {
  el2.addEventListener('input', () =>
    skinHost.live((d) => (d.background = { color: skinIn.color.value, metallic: Number(skinIn.metal.value) / 100, roughness: Number(skinIn.rough.value) / 100 })),
  );
  el2.addEventListener('change', () => skinHost.endLive(true));
}
skinIn.size.addEventListener('change', () => setSkinSize(Number(skinIn.size.value)));
// live quality: redraw at the new size; not an edit (no undo step, the project stays as saved)
skinIn.quality.addEventListener('change', () => {
  const q = skinIn.quality.value;
  if (!isLiveQuality(q) || q === skinRaster.quality) return;
  skinRaster.quality = q;
  try {
    localStorage.setItem(QUALITY_KEY, q);
  } catch {
    // not remembered
  }
  skinRenderPending = true;
  syncSkinInputs();
  renderHud();
});
skinIn.newBtn.addEventListener('click', () => skinFileAction('new'));
skinIn.open.addEventListener('click', () => skinFileAction('open'));
skinIn.save.addEventListener('click', () => skinFileAction('save'));
skinIn.saveAs.addEventListener('click', () => skinFileAction('saveAs'));
skinIn.exportBtn.addEventListener('click', () => skinFileAction('export'));
skinIn.renderBtn.addEventListener('click', () => skinFileAction('render'));
$<HTMLButtonElement>('toolImage').addEventListener('click', () => skinFileAction('image'));

const fmtUv = ([u, v]: [number, number]) => `u ${u.toFixed(3)}, v ${v.toFixed(3)}`;

/** Ctrl+click on the car: the skin UV there, shown on the flat skin; other car spots with the same UV blink too. */
function locateFromCar(ev: MouseEvent): void {
  const rect = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const hit = raycaster.intersectObjects(meshes.pickables(true), false).find((h) => h.object.userData.inst && !meshes.skinIgnores(h.object));
  if (!hit) return;
  const at = meshes.skinUvAt(hit);
  if (!at) {
    carLocate.show([hit.point]);
    skinView?.locate.clear();
    locateUv = undefined;
    locateNote = `📍 No skin here: ${meshes.materialAt(hit)?.name ?? 'this material'} is not a skin material.`;
    renderHud();
    return;
  }
  const others = meshes.skinPointsAt(at.uv[0], at.uv[1]).filter((p) => p.point.distanceTo(hit.point) > 0.005);
  carLocate.show([hit.point, ...others.map((p) => p.point)]);
  skinView?.showLocate([at.uv]);
  locateUv = at.uv;
  locateNote = `📍 Skin ${fmtUv(at.uv)} on ${at.mesh}${others.length ? ` · the same spot of the skin also shows in ${others.length} other place(s) on the car` : ''} · Esc clears`;
  renderHud();
}

// ---------------------------------------------------------------- skin layers on the car (S5)

/** The skin UV under the pointer on the car (only `on` when given: the part a drag started on), or undefined. */
function skinUvFromCar(ev: MouseEvent, on?: THREE.Object3D): { uv: [number, number]; mesh: string; obj: THREE.Object3D } | undefined {
  const rect = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  const hits = on ? raycaster.intersectObject(on, false) : raycaster.intersectObjects(meshes.pickables(true), false);
  const hit = hits.find((h) => h.object.userData.inst && !meshes.skinIgnores(h.object));
  const at = hit && meshes.skinUvAt(hit);
  return at && hit ? { uv: at.uv, mesh: at.mesh, obj: hit.object } : undefined;
}

/** "Edit on car": the selection's handles shown (and draggable) on the car. */
const onCarToggle = $<HTMLInputElement>('skinOnCar');
const carOverlay = $<HTMLCanvasElement>('carOverlay');
onCarToggle.addEventListener('change', () => {
  document.body.classList.toggle('oncar', onCarToggle.checked);
  carHandleKey = '';
  renderHud();
});
/** Handles on the car: 3D spots per handle (recomputed when the handles move), and where they were drawn last. */
let carHandleKey = '';
let carHandleSpots: Array<{ handle: Handle; uv: [number, number]; point: THREE.Vector3; normal?: THREE.Vector3; obj: THREE.Object3D }> = [];
let carHandleDrawn: Array<{ spot: (typeof carHandleSpots)[number]; x: number; y: number }> = [];
/** Which spots the camera sees (not covered by their own part), for the camera and handles they were worked out for. */
let carHandleSeen: { key: string; seen: boolean[] } = { key: '', seen: [] };
const seenRay = new THREE.Raycaster();

/** A spot is seen when the first hit along the ray from the camera to it, on its own part, is the spot itself. */
function spotSeen(s: (typeof carHandleSpots)[number]): boolean {
  const dir = s.point.clone().sub(camera.position);
  const dist = dir.length();
  seenRay.set(camera.position, dir.normalize());
  seenRay.far = dist + 0.01;
  const hit = seenRay.intersectObject(s.obj, false)[0];
  return !hit || hit.distance >= dist - 0.005;
}

/** Draw the selection's handles on the car (once per frame, Skin mode with "Edit on car"). */
function drawCarHandles(): void {
  const c = carOverlay;
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) {
    c.width = Math.round(r.width * dpr);
    c.height = Math.round(r.height * dpr);
  }
  const ctx = c.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  carHandleDrawn = [];
  if (!skinMode || !onCarToggle.checked || !skinTools) return;
  const hs = skinTools.handlesUv();
  const key = hs.map((x) => `${x.handle.kind}:${x.uv[0].toFixed(5)},${x.uv[1].toFixed(5)}`).join('|');
  if (key !== carHandleKey) {
    carHandleKey = key;
    const spots = meshes.skinPointsAtMany(hs.map((x) => x.uv));
    carHandleSpots = hs.flatMap((x, i) => spots[i]!.map((s) => ({ handle: x.handle, uv: x.uv, ...s })));
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const v = new THREE.Vector3();
  const seenKey = `${key}|${camera.matrixWorld.elements.map((e) => e.toFixed(4)).join(',')}`;
  if (carHandleSeen.key !== seenKey) carHandleSeen = { key: seenKey, seen: carHandleSpots.map(spotSeen) };
  carHandleSpots.forEach((s, i) => {
    // facing away from the camera, or covered by its own part (the far side of the body): not shown
    if (s.normal && s.normal.dot(v.copy(s.point).sub(camera.position)) > 0) return;
    if (!carHandleSeen.seen[i]) return;
    v.copy(s.point).project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) return;
    const x = ((v.x + 1) / 2) * r.width;
    const y = ((1 - v.y) / 2) * r.height;
    carHandleDrawn.push({ spot: s, x, y });
    const h = s.handle;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = h.kind === 'fade' ? '#ff9f1c' : h.kind === 'repeat' ? '#2ec4b6' : '#3ea6ff';
    ctx.fillStyle = h.kind === 'fade' && !h.end ? '#ff9f1c' : '#fff';
    ctx.beginPath();
    if (h.kind === 'rotate' || h.kind === 'repeat') ctx.arc(x, y, 5, 0, Math.PI * 2);
    else if (h.kind === 'fade') {
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x + 5, y);
      ctx.lineTo(x, y + 5);
      ctx.lineTo(x - 5, y);
      ctx.closePath();
    } else ctx.rect(x - 4, y - 4, 8, 8);
    ctx.fill();
    ctx.stroke();
  });
}

/** The handle drawn on the car under the pointer (within 8 px), if any. */
function carHandleAt(ev: MouseEvent): (typeof carHandleSpots)[number] | undefined {
  const r = canvas.getBoundingClientRect();
  let best: (typeof carHandleSpots)[number] | undefined;
  let bd = 8;
  for (const d of carHandleDrawn) {
    const dist = Math.hypot(d.x - (ev.clientX - r.left), d.y - (ev.clientY - r.top));
    if (dist < bd) {
      bd = dist;
      best = d.spot;
    }
  }
  return best;
}

/** A layer being moved on the car: the part it started on and the last UV taken. */
let carSkinDrag: { obj: THREE.Object3D; last: [number, number]; pending?: PointerEvent } | undefined;
/** A UV jump bigger than this between two pointer events is a seam on the skin layout, not a move. */
const CAR_SEAM_JUMP = 0.05;

// before OrbitControls (capture runs first): a press on a layer moves the layer instead of turning the camera
canvas.addEventListener(
  'pointerdown',
  (ev) => {
    if (!skinMode || !skinTools || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    // a handle shown on the car (Edit on car) wins over the layer under it
    const spot = onCarToggle.checked ? carHandleAt(ev) : undefined;
    if (spot && skinTools.carHandleDown(spot.handle, spot.uv)) {
      controls.enabled = false;
      carSkinDrag = { obj: spot.obj, last: spot.uv };
      canvas.setPointerCapture(ev.pointerId);
      return;
    }
    const at = skinUvFromCar(ev);
    if (!at || !skinTools.carDown(at.uv, ev.shiftKey)) return;
    controls.enabled = false;
    if (skinTools.carDragging) {
      carSkinDrag = { obj: at.obj, last: at.uv };
      canvas.setPointerCapture(ev.pointerId);
    }
  },
  { capture: true },
);
canvas.addEventListener('pointermove', (ev) => {
  const d = carSkinDrag;
  if (!d) return;
  // one raycast per frame, against the part the drag started on
  const first = !d.pending;
  d.pending = ev;
  if (!first) return;
  requestAnimationFrame(() => {
    const e = d.pending;
    d.pending = undefined;
    if (!e || carSkinDrag !== d) return;
    const at = skinUvFromCar(e, d.obj);
    if (!at || Math.hypot(at.uv[0] - d.last[0], at.uv[1] - d.last[1]) > CAR_SEAM_JUMP) return;
    d.last = at.uv;
    skinTools?.carMove(at.uv, e.shiftKey);
  });
});
canvas.addEventListener('pointerup', (ev) => {
  if (!skinMode) return;
  if (carSkinDrag || !controls.enabled) {
    carSkinDrag = undefined;
    skinTools?.carUp();
    controls.enabled = true;
    return;
  }
  // a plain click on the car away from any layer clears the selection (a drag turned the camera instead)
  if (ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey && downAt && Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) <= 4) skinTools?.select([]);
});

/** Ctrl+click on the flat skin: every spot on the car that shows this point of the skin. */
function locateFromFlat(uv: [number, number]): void {
  const t0 = performance.now();
  const spots = meshes.skinPointsAt(uv[0], uv[1]);
  locateMs = performance.now() - t0;
  skinView?.showLocate([uv]);
  carLocate.show(spots.map((s) => s.point));
  locateUv = uv;
  const meshNames = [...new Set(spots.map((s) => s.mesh))];
  locateNote = spots.length
    ? `📍 Skin ${fmtUv(uv)}: ${spots.length} spot(s) on the car (${meshNames.slice(0, 4).join(', ')}${meshNames.length > 4 ? ', …' : ''}) · Esc clears`
    : `📍 Skin ${fmtUv(uv)}: no part of the car shows this point of the skin.`;
  renderHud();
}

/**
 * Shift+M / the row menu: the selected layers mirrored to the other side of the car, through the 3D model
 * (docs/texture-editor-spec.md, item 6 step M1). The copies go right above their originals and become the selection.
 */
function mirrorSkinSelection(): void {
  const doc = skinDoc;
  const t = skinTools;
  if (!doc || !t) return;
  if (t.followsNote(doc)) return;
  const all = t.editable(doc);
  if (!all.length) return skinHost.note('Mirror: select a layer first');
  // a mirror isn't mirrored again, and a layer has one mirror
  const ls = all.filter((l) => !l.mirror && !mirrorOf(doc, l.id));
  if (!ls.length) {
    const l = all[0]!;
    const m = l.mirror ? undefined : mirrorOf(doc, l.id);
    if (m) t.select([m.id]);
    return skinHost.note(l.mirror ? `${l.name} is a mirror already; mirror its original instead` : `${l.name} has a mirror already: ${m!.name} (selected)`);
  }
  const t0 = performance.now();
  const { place, onto, worst } = mirrorPlaceFor(doc);
  const W = doc.width;
  const H = doc.height;
  let made: SkinLayer[];
  const landed = ls.map(() => ({}) as { part?: string; from?: string });
  try {
    const next = idMaker(doc);
    made = ls.map((l, i) => mirrorLayer(l, place, W, H, next, 'forwards', landed[i], partnerOfPart));
  } catch (e) {
    if (e instanceof MirrorError) return skinHost.note(`Not mirrored: ${e.message}`);
    throw e;
  }
  const ids: string[] = [];
  skinHost.edit((d) =>
    made.forEach((m, i) => {
      const f = findLayer(d, ls[i]!.id);
      if (!f) return;
      m.mirror = { of: f.layer.id, linked: true };
      // drawn on one part (item 5): a layer inside a clipped group mirrors into a group clipped to the part it
      // lands on (one there already, else a new one right above the original's group), not next to its original
      const g = clipGroupOf(d, f.layer.id);
      const part = landed[i]!.part;
      if (g && g.id !== f.layer.id && part && !g.clip!.parts.includes(part)) {
        // a subpart (mesh subpart) goes along: the same triangles on the other side
        const from = landed[i]!.from;
        const sub = !!from && hasSubpart(g.clip, from);
        const own: NonNullable<SkinGroup['clip']> = { parts: [from ?? part] };
        if (from && g.clip!.faces?.[from]) own.faces = { [from]: g.clip!.faces[from]! };
        if (from && g.clip!.steps?.[from]) own.steps = { [from]: g.clip!.steps[from]! };
        const clip = sub ? mirrorClip(own, from!, part, partnerOfPart, place, W, H) : { parts: [part] };
        let into = [...walkLayers(d.layers)].find(
          (w) => w.layer.type === 'group' && (sub ? JSON.stringify(w.layer.clip) === JSON.stringify(clip) : !!w.layer.clip?.parts.includes(part) && !hasSubpart(w.layer.clip, part)) && !effectiveFlags(d, w.layer.id).locked,
        )?.layer as SkinGroup | undefined;
        if (!into) {
          const gf = findLayer(d, g.id)!;
          into = { id: idMaker(d)(), name: `On ${part}`, visible: true, locked: false, opacity: 1, type: 'group', children: [], open: true, clip };
          gf.list.splice(gf.index + 1, 0, into);
        }
        into.children.push(m);
      } else f.list.splice(f.index + 1, 0, m);
      ids.push(m.id);
      // just made from the original as it is: nothing to redo after this edit
      mirrorSeen.set(m.id, mirrorKey(f.layer, m));
    }),
  );
  t.select(ids);
  const parts = [...onto];
  skinHost.note(
    `Mirrored ${ls.length === 1 ? ls[0]!.name : `${ls.length} layers`} to the other side of the car, onto ${parts.slice(0, 3).join(', ')}${parts.length > 3 ? ', …' : ''}` +
      ` (placement fits the part within ${Math.max(1, Math.round(worst.px))} px, ${Math.round(performance.now() - t0)} ms)`,
  );
}

/** The car's skin pieces for the mirror, collected once (again after the car's meshes change); placements are kept. */
let mirrorLook: ReturnType<MeshLayer['skinMirrorPieces']> | undefined;

/**
 * The mirror placement of the piece of skin under a pixel (item 6), in image pixels; `onto` collects the parts
 * it landed on, `worst` the largest misfit of a placement used (pixels).
 */
function mirrorPlaceFor(doc: SkinDoc): { place: MirrorPlace; onto: Set<string>; worst: { px: number } } {
  const look = (mirrorLook ??= meshes.skinMirrorPieces(mirrorPartners()));
  const W = doc.width;
  const H = doc.height;
  const onto = new Set<string>();
  const worst = { px: 0 };
  const place: MirrorPlace = ([x, y]) => {
    const piece = look.pieceAt(x / W, y / H);
    if (piece === undefined) return { error: 'no part of the car is near this spot of the skin' };
    const r = look.place(piece);
    if ('error' in r) return r;
    onto.add(r.part);
    // UV placement -> pixel placement (the image is W x H)
    const A = r.M;
    const rms = r.rms * Math.max(W, H);
    worst.px = Math.max(worst.px, rms);
    return { M: [[A[0][0], (A[0][1] * W) / H], [(A[1][0] * H) / W, A[1][1]]], t: [r.t[0] * W, r.t[1] * H], part: r.part, from: r.from, rms };
  };
  return { place, onto, worst };
}

/** Per linked mirror: its original (and picture setting) as last mirrored. A mirror without an entry is redone. */
const mirrorSeen = new Map<string, string>();
/** Per linked mirror: why it couldn't follow its original the last time. */
const mirrorTrouble = new Map<string, string>();
const mirrorKey = (original: SkinLayer, mirror: SkinLayer) => `${JSON.stringify(original)}|${mirror.mirror?.mirrored ? 'mirrored' : 'forwards'}`;

/**
 * Linked mirrors follow their originals: each one whose original (or picture setting) changed since it was last
 * mirrored is redone through the car. A mirror whose original is gone becomes an ordinary layer. One that can't
 * follow (its original moved off the car, onto a shared spot, ...) stays where it was and says why. Returns
 * whether anything changed.
 */
function followMirrors(doc: SkinDoc): boolean {
  let lookup: MirrorPlace | undefined;
  let changed = false;
  const W = doc.width;
  const H = doc.height;
  for (const { layer: m } of [...walkLayers(doc.layers)]) {
    if (!m.mirror) continue;
    const original = findLayer(doc, m.mirror.of)?.layer;
    if (!original) {
      delete m.mirror;
      mirrorSeen.delete(m.id);
      mirrorTrouble.delete(m.id);
      changed = true;
      continue;
    }
    if (!m.mirror.linked) {
      // unlinked: linking again redoes it
      mirrorSeen.delete(m.id);
      mirrorTrouble.delete(m.id);
      continue;
    }
    const key = mirrorKey(original, m);
    if (mirrorSeen.get(m.id) === key) continue;
    mirrorSeen.set(m.id, key);
    lookup ??= mirrorPlaceFor(doc).place;
    try {
      const fresh = remirror(original, m, lookup, W, H, idMaker(doc), partnerOfPart);
      const f = findLayer(doc, m.id);
      if (f) f.list[f.index] = fresh;
      mirrorTrouble.delete(m.id);
      changed = true;
    } catch (e) {
      if (!(e instanceof MirrorError)) throw e;
      if (mirrorTrouble.get(m.id) !== e.message) skinNote = `⚠ ${m.name} can't follow ${original.name}: ${e.message}. It stays where it was.`;
      mirrorTrouble.set(m.id, e.message);
    }
  }
  return changed;
}

/** After open / undo / redo: the mirrors are as saved; take them as up to date (the car may not even be there). */
function syncMirrors(doc: SkinDoc): void {
  // texts too: as saved, each keeps its box
  textBoxes.reset();
  textBoxes.sync(doc, skinFonts);
  mirrorSeen.clear();
  mirrorTrouble.clear();
  for (const { layer: m } of walkLayers(doc.layers)) {
    const original = m.mirror?.linked && findLayer(doc, m.mirror.of)?.layer;
    if (original) mirrorSeen.set(m.id, mirrorKey(original, m));
  }
}

function clearLocate(): void {
  carLocate.clear();
  skinView?.locate.clear();
  locateUv = undefined;
  locateNote = '';
}

function markSkinDirty(): void {
  skinVersion++;
  scheduleAutosave();
  if (skinDirty) return;
  skinDirty = true;
  renderHud();
}

// ---------------------------------------------------------------- saving (autosave, history file)

/** Autosave this long after the last change (a saved project only; never mid-drag or while typing). */
const AUTOSAVE_MS = 1500;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
/** counts changes; a save in flight remembers the count it saved, so a change made meanwhile stays unsaved */
let skinVersion = 0;
let savingVersion: number | undefined;

function scheduleAutosave(): void {
  if (autosaveTimer !== undefined) clearTimeout(autosaveTimer);
  autosaveTimer = skinPath ? setTimeout(autosave, AUTOSAVE_MS) : undefined;
}

function cancelAutosave(): void {
  if (autosaveTimer !== undefined) clearTimeout(autosaveTimer);
  autosaveTimer = undefined;
}

/** Save now if a saved project has changes; wait while a change is still in progress or a save is on its way. */
function autosave(): void {
  autosaveTimer = undefined;
  if (!skinDoc || !skinPath || !skinDirty) return;
  if (savingVersion !== undefined || skinBusy || skinLiveBefore !== undefined || skinTools?.typingText !== undefined) {
    scheduleAutosave();
    return;
  }
  sendSkinSave({ auto: true });
}

// the panel hidden (another tab, VS Code closing): don't wait for the timer
document.addEventListener('visibilitychange', () => {
  if (document.hidden && autosaveTimer !== undefined) autosave();
});

/** Send the project to the host to write: the document and the newest undo steps (written next to it). */
function sendSkinSave(o: { saveAs?: boolean; auto?: boolean } = {}): void {
  if (!skinDoc) return;
  cancelAutosave();
  savingVersion = skinVersion;
  send({
    type: 'skin/save',
    doc: skinDoc,
    path: skinPath,
    saveAs: !!o.saveAs,
    ...(o.auto ? { auto: true } : {}),
    history: { undo: skinUndo.slice(-HISTORY_STEPS), redo: skinRedo.slice(-HISTORY_STEPS) },
  });
}

/** Export width (height keeps the aspect); stored in the project. */
function setSkinSize(width: number): void {
  if (!skinDoc || !(width > 0) || width === skinDoc.width) return;
  skinHost.edit((d) => {
    const aspect = d.width / d.height;
    d.width = width;
    d.height = Math.max(1, Math.round(width / aspect));
  });
}

/** New / Open / Save / Save as / Export: the host shows the dialogs and touches the files. */
function skinFileAction(action: SkinAction): void {
  if (!skinDoc || skinBusy) return;
  skinNote = '';
  switch (action) {
    case 'new':
    case 'open':
      // a saved project keeps its changes (saved now) instead of asking to discard them
      if (skinPath && skinDirty) sendSkinSave({ auto: true });
      send({ type: action === 'new' ? 'skin/new' : 'skin/open', dirty: skinDirty && !skinPath });
      break;
    case 'save':
    case 'saveAs':
      sendSkinSave({ saveAs: action === 'saveAs' });
      break;
    case 'image':
      skinTools?.cancelDrawing();
      send({ type: 'skin/image' });
      break;
    case 'export':
      // every export saves the project first (a new project: the host asks where; exports live next to it)
      exportAfterSave = true;
      sendSkinSave();
      break;
    case 'render':
      // renders live next to the project file too, and show what was saved
      renderAfterSave = true;
      sendSkinSave();
      break;
  }
  renderHud();
}

/** The agent (MCP) tools' side in the editor (agent.ts, docs/agent-mcp.md). */
const skinAgent = new SkinAgent({
  ensureSkin: () => {
    if (!data) return false;
    if (!skinMode) setMode('skin');
    return skinMode && !!skinDoc && !!skinInfo?.materials.length;
  },
  doc: () => skinDoc,
  vehicle: () => (summary ? `${summary.model}${summary.config ? ` (${summary.config})` : ''}` : (skinDoc?.vehicle ?? '')),
  project: () => ({ path: skinPath, dirty: skinDirty }),
  selection: () => skinTools?.selection ?? [],
  select: (ids) => skinTools?.select(ids),
  edit: (fn) => skinHost.edit(fn),
  undo: (steps) => {
    let n = 0;
    for (; n < steps && skinUndo.length; n++) undoSkin();
    return n;
  },
  mirrorSelection: () => {
    mirrorSkinSelection();
    return skinNote;
  },
  parts: () => (skinInfo ? { tris: skinInfo.tris, hidden: [...hiddenUvMeshes].sort() } : undefined),
  partner: (mesh) => partnerOfPart(mesh),
  renderFlat: (w, h, guides) => {
    skinRenderPending = true;
    flushSkinRender();
    return skinView!.renderImage(w, h, guides);
  },
  renderCar: (view, w, h) => {
    skinRenderPending = true;
    flushSkinRender();
    return renderCarView(CAR_VIEWS[view as keyof typeof CAR_VIEWS], w, h);
  },
  encodePng,
  fontsReady: () => (skinDoc ? skinFonts.whenReady(fontsUsed(skinDoc)) : Promise.resolve()),
});

/** The car views of Render PNGs: the camera's direction from the car (viewer space: +X the car's left, +Z its front, +Y up). */
const CAR_VIEWS: Record<'left' | 'right' | 'front' | 'rear' | 'top', [number, number, number]> = {
  left: [1, 0, 0],
  right: [-1, 0, 0],
  front: [0, 0, 1],
  rear: [0, 0, -1],
  top: [0, 1, 0],
};

/** The car's bounds in viewer space (its nodes), or undefined before a vehicle is loaded. */
function vehicleBox(): THREE.Box3 | undefined {
  const wf = data?.wireframe;
  if (!wf || wf.nodeIds.length === 0) return undefined;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(wf.nodePos, 3));
  g.computeBoundingBox();
  vehicleRoot.updateMatrixWorld(true);
  const box = g.boundingBox!.clone().applyMatrix4(vehicleRoot.matrixWorld);
  g.dispose();
  return box;
}

/**
 * The car from one side at w×h (RGBA, rows top first): a narrow lens from far away (nearly flat, like a drawing),
 * the whole car in frame, the top view with the front up. What the car view shows (lit or unlit, the live skin),
 * without the grid, the gizmo and markers.
 */
function renderCarView(dir: [number, number, number], w: number, h: number): Uint8Array {
  const box = vehicleBox() ?? new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  const centre = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.1);
  const fov = 20;
  const d = new THREE.Vector3(...dir).normalize();
  // fit the car's bounding sphere in the narrower of the two angles
  const half = (Math.min(fov, (2 * Math.atan(Math.tan((fov * Math.PI) / 360) * (w / h)) * 180) / Math.PI) * Math.PI) / 360;
  const dist = (r / Math.sin(half)) * 1.02;
  const cam = new THREE.PerspectiveCamera(fov, w / h, Math.max(dist - r * 2, 0.01), dist + r * 2);
  cam.position.copy(centre).addScaledVector(d, dist);
  if (Math.abs(d.y) > 0.99) cam.up.set(0, 0, 1); // looking down: the car's front (+Z) at the top
  cam.lookAt(centre);
  cam.updateMatrixWorld(true);
  const hidden = [grid, gizmo.getHelper(), carLocate.group, cursorMarker].filter((o) => o.visible);
  for (const o of hidden) o.visible = false;
  const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  const out = new Uint8Array(w * h * 4);
  try {
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, out);
  } finally {
    renderer.setRenderTarget(null);
    rt.dispose();
    for (const o of hidden) o.visible = true;
    invalidate();
  }
  return flipRows(out, w, h);
}

/** Flat skin width of Render PNGs (the export width if smaller); car views are CAR_RENDER pixels. */
const FLAT_RENDER_WIDTH = 2048;
const CAR_RENDER: [number, number] = [1280, 720];

/** Render PNGs: the flat skin plain and with the mask and layout, and the car from five sides; the host writes them. */
async function renderSkinPngs(): Promise<void> {
  if (!skinDoc || !skinPath || !skinView) return;
  const doc = skinDoc;
  skinBusy = true;
  skinNote = 'Rendering pictures…';
  renderHud();
  try {
    await skinFonts.whenReady(fontsUsed(doc));
    skinRenderPending = true;
    flushSkinRender();
    const name = doc.name;
    const fw = Math.min(FLAT_RENDER_WIDTH, doc.width);
    const fh = Math.max(1, Math.round((fw * doc.height) / doc.width));
    const files: Array<{ name: string; bytes: Uint8Array }> = [];
    files.push({ name: `${name}_flat.png`, bytes: await encodePng(skinView.renderImage(fw, fh, false), fw, fh) });
    files.push({ name: `${name}_flat_mask.png`, bytes: await encodePng(skinView.renderImage(fw, fh, true), fw, fh) });
    for (const [view, dir] of Object.entries(CAR_VIEWS)) {
      files.push({ name: `${name}_car_${view}.png`, bytes: await encodePng(renderCarView(dir, ...CAR_RENDER), ...CAR_RENDER) });
    }
    send({ type: 'skin/render', path: skinPath, files });
  } catch (e) {
    skinBusy = false;
    skinNote = `⚠ Render failed: ${e instanceof Error ? e.message : String(e)}`;
    send({ type: 'log', level: 'warn', message: skinNote });
  }
  renderHud();
}

async function exportSkin(): Promise<void> {
  if (!skinDoc || !skinPath) return;
  const doc = skinDoc;
  const data = skinIn.data.value === 'grey' ? 'grey' : 'red';
  skinBusy = true;
  skinNote = `Exporting ${doc.width}×${doc.height}…`;
  renderHud();
  try {
    const t0 = performance.now();
    // texts draw only in a loaded font: wait for theirs
    await skinFonts.whenReady(fontsUsed(doc));
    const files = await skinRaster.exportPngs(doc, data);
    skinNote = `Encoded in ${Math.round(performance.now() - t0)} ms, writing…`;
    send({ type: 'skin/export', path: skinPath, doc, data, files });
  } catch (e) {
    skinBusy = false;
    skinNote = `⚠ Export failed: ${e instanceof Error ? e.message : String(e)}`;
    send({ type: 'log', level: 'warn', message: skinNote });
  }
  renderHud();
}

/** postMessage may hand typed arrays over as plain objects depending on the VS Code version. */
function asBytes(x: unknown): Uint8Array {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  return Uint8Array.from(Object.values(x as Record<string, number>));
}

/** Decode a picture for an image layer (PNG, JPEG, WebP). */
function decodePicture(bytes: unknown): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([asBytes(bytes) as BlobPart]));
}

/** Pictures of an opened project's image layers into the rasterizer, then redraw. */
async function loadSkinPictures(images: Array<{ file: string; bytes: Uint8Array }>): Promise<void> {
  const bad: string[] = [];
  await Promise.all(
    images.map(async (im) => {
      try {
        skinRaster.setPicture(im.file, await decodePicture(im.bytes));
        skinPictureBytes.set(im.file, asBytes(im.bytes));
      } catch {
        bad.push(im.file);
      }
    }),
  );
  if (bad.length) skinNote += ` · ⚠ could not decode ${bad.join(', ')}`;
  skinRenderPending = true;
  skinPanel?.render();
  renderHud();
}

/** "picture: paste" picked for a pattern: the next pasted picture becomes the tile, not an image layer. */
let patternPasteArmed = false;

/** The bytes of every picture the editor has decoded (by project file name), so a copy can carry them along. */
const skinPictureBytes = new Map<string, Uint8Array>();

/** A field that takes keys itself (text, numbers, sliders, lists); a checkbox or button keeps the shortcuts working. */
function isTypingField(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'color'].includes((el as HTMLInputElement).type);
}

const isTextField = (t: EventTarget | null) => !!t && ((t as HTMLElement).tagName === 'INPUT' || (t as HTMLElement).tagName === 'TEXTAREA');

function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Ctrl+C / Ctrl+X in Skin mode: the selected layers (groups with their children) go on the clipboard as JSON
 * text, with the pictures their image layers use, so they paste into this or another project. Like paste, VS Code
 * runs its copy/cut command back in a focused webview, which fires these events.
 */
function onSkinCopy(e: ClipboardEvent, cut: boolean): void {
  if (!skinMode || !skinDoc || !skinTools || isTextField(e.target)) return;
  const ls = outermost(skinDoc, skinTools.selection)
    .map((id) => findLayer(skinDoc!, id)!.layer)
    .filter((l) => !cut || !effectiveFlags(skinDoc!, l.id).locked);
  if (!ls.length) return;
  e.preventDefault();
  const images: Record<string, string> = {};
  for (const f of imageFiles({ ...skinDoc, layers: ls })) {
    const b = skinPictureBytes.get(f);
    if (b) images[f] = toBase64(b);
  }
  const clip: LayerClip = { [LAYER_CLIP_MARK]: 1, vehicle: skinDoc.vehicle, layers: ls, images };
  e.clipboardData?.setData('text/plain', JSON.stringify(clip));
  if (cut) skinTools.deleteSelection();
  skinNote = `${cut ? 'Cut' : 'Copied'} ${ls.length} layer(s)${Object.keys(images).length ? ` with ${Object.keys(images).length} picture(s)` : ''}; Ctrl+V pastes them here or in another project`;
  send({ type: 'log', level: 'info', message: `skin ${cut ? 'cut' : 'copy'}: ${ls.length} layer(s)` });
  renderHud();
}
document.addEventListener('copy', (e) => onSkinCopy(e, false));
document.addEventListener('cut', (e) => onSkinCopy(e, true));
// Chromium enables the copy/cut command (VS Code's execCommand) only over selected text, unless the page cancels
// beforecopy / beforecut to say it handles the copy itself. It also needs a real key press or click just before
// (user activation): Ctrl+C by hand works, VS Code's copy command run by a test does not reach the page.
for (const kind of ['beforecopy', 'beforecut']) {
  document.addEventListener(kind, (e) => {
    if (skinMode && skinDoc && skinTools?.selection.length && !isTextField(e.target)) e.preventDefault();
  });
}

/** The user's saved material presets (from the host). */
let savedPresets: SkinPreset[] = [];
/** A preset's picture tile waiting for the host to store it (pasteLayers result): what to do with the name it got. */
let pendingPictureUse: ((renamed: Record<string, string>) => void) | undefined;

/** Copied layers waiting for the host to store the pictures they brought (pasteLayers result). */
let pendingLayerPaste: { layers: SkinLayer[]; images: Record<string, string> } | undefined;

/** Ctrl+V with copied layers on the clipboard: pictures to the host first (if any), then into the document. */
function pasteSkinLayers(clip: { layers: SkinLayer[]; images: Record<string, string> }): void {
  const files = Object.keys(clip.images);
  if (!files.length) return finishLayerPaste(clip.layers, {});
  pendingLayerPaste = clip;
  send({ type: 'skin/pasteImages', images: files.map((file) => ({ file, bytes: fromBase64(clip.images[file]!) })) });
}

/** Insert pasted layers above the selection (else on top), pictures under the names the host gave them. */
function finishLayerPaste(layers: SkinLayer[], renamed: Record<string, string>, images: Record<string, string> = {}): void {
  if (!skinDoc || !skinTools) return;
  for (const [file, b64] of Object.entries(images)) {
    const to = renamed[file];
    if (!to || skinRaster.hasPicture(to)) continue;
    const bytes = fromBase64(b64);
    skinPictureBytes.set(to, bytes);
    void decodePicture(bytes).then((pic) => {
      skinRaster.setPicture(to, pic);
      skinRenderPending = true;
      skinPanel?.render();
    });
  }
  let ids: string[] = [];
  const above = skinTools.selection;
  skinHost.edit((d) => (ids = insertLayers(d, layers, above, renamed)));
  skinTools.select(ids);
  skinNote = `Pasted ${layers.length} layer(s)`;
  send({ type: 'log', level: 'info', message: `skin paste: ${layers.length} layer(s)` });
  renderHud();
}

/**
 * Ctrl+V in Skin mode: layers copied in the editor are pasted; else a picture on the clipboard becomes an image layer. In VS Code the key goes to the
 * workbench, which runs the paste command back in the webview (execCommand), so this arrives as a paste event.
 * Pictures in other formats (BMP, GIF, ...) are re-encoded as PNG; the host stores them like a picked file.
 */
document.addEventListener('paste', (e) => {
  if (!skinMode || !skinDoc) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return; // text into a field (renaming a layer)
  e.preventDefault();
  const clip = parseLayerClip(e.clipboardData?.getData('text/plain'));
  if (clip) return pasteSkinLayers(clip);
  const file = [...(e.clipboardData?.items ?? [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
  if (!file) {
    skinNote = 'Paste: the clipboard has no picture. Copy an image (e.g. right-click → Copy image in a browser, or a screenshot) and press Ctrl+V again.';
    send({ type: 'log', level: 'info', message: 'skin paste: no picture on the clipboard' });
    renderHud();
    return;
  }
  void pasteSkinImage(file);
});

async function pasteSkinImage(file: Blob & { name?: string }): Promise<void> {
  try {
    let bytes = new Uint8Array(await file.arrayBuffer());
    let ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[file.type];
    if (!ext) {
      const pic = await createImageBitmap(file);
      const c = document.createElement('canvas');
      c.width = pic.width;
      c.height = pic.height;
      c.getContext('2d')!.drawImage(pic, 0, 0);
      const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!png) throw new Error('could not convert it to PNG');
      bytes = new Uint8Array(await png.arrayBuffer());
      ext = 'png';
    }
    // clipboard pictures are usually called image.png; a real file name (pasted from Explorer) is kept
    const own = file.name && !/^image\.\w+$/i.test(file.name) ? file.name.replace(/\.[^.]+$/, '') : 'pasted';
    const purpose = patternPasteArmed ? 'pattern' : 'layer';
    patternPasteArmed = false;
    send({ type: 'skin/pasteImage', name: `${own}.${ext}`, bytes, purpose });
  } catch (err) {
    skinNote = `⚠ Paste failed: ${err instanceof Error ? err.message : String(err)}`;
    renderHud();
  }
}

/** A picture for the pattern tile: decode it, then the panel puts it in the selection's fill. */
async function useSkinPatternPicture(im: { file: string; bytes: Uint8Array }): Promise<void> {
  try {
    const pic = await decodePicture(im.bytes);
    skinRaster.setPicture(im.file, pic);
    skinPictureBytes.set(im.file, asBytes(im.bytes));
    skinPanel?.usePatternTile(im.file);
    skinNote = `Pattern tile ${im.file} (${pic.width}×${pic.height})`;
    send({ type: 'log', level: 'info', message: `skin pattern tile: ${im.file} ${pic.width}×${pic.height}` });
  } catch (e) {
    skinNote = `⚠ Could not decode ${im.file}: ${e instanceof Error ? e.message : String(e)}`;
  }
  renderHud();
}

/** The picked picture: decode it and place it as a new image layer. */
async function placeSkinImage(im: { file: string; name: string; bytes: Uint8Array }): Promise<void> {
  try {
    const pic = await decodePicture(im.bytes);
    skinRaster.setPicture(im.file, pic);
    skinPictureBytes.set(im.file, asBytes(im.bytes));
    skinTools?.placeImage(im.file, [pic.width, pic.height], im.name);
    skinNote = `Placed ${im.file} (${pic.width}×${pic.height}); it is copied into the project's images/ folder when you save`;
    send({ type: 'log', level: 'info', message: `skin image placed: ${im.file} ${pic.width}×${pic.height}` });
  } catch (e) {
    skinNote = `⚠ Could not decode ${im.file}: ${e instanceof Error ? e.message : String(e)}`;
  }
  renderHud();
}

function onSkinResult(r: Extract<HostToWebview, { type: 'skin/result' }>): void {
  if (r.action === 'export' || r.action === 'render') skinBusy = false;
  const sentVersion = savingVersion;
  if (r.action === 'save' || r.action === 'saveAs') savingVersion = undefined;
  if (!r.ok) {
    if (r.action === 'save' || r.action === 'saveAs') exportAfterSave = renderAfterSave = false;
    // a failed autosave is tried again at the next change
    const what = r.auto ? 'Autosave' : r.action === 'saveAs' ? 'Save as' : r.action[0]!.toUpperCase() + r.action.slice(1);
    skinNote = r.cancelled ? '' : `⚠ ${what} failed: ${r.message ?? 'unknown error'}`;
    renderHud();
    return;
  }
  switch (r.action) {
    case 'new':
    case 'open':
      skinDoc = r.doc ?? newSkinDoc();
      syncMirrors(skinDoc);
      skinPath = r.path;
      skinRaster.clearPictures();
      skinPictureBytes.clear();
      if (r.images?.length) void loadSkinPictures(r.images);
      skinNote = r.action === 'open' ? `Opened ${baseName(r.path ?? '')}${r.message ? ` (${r.message})` : ''}` : 'New blank skin';
      resetSkinHistory();
      // undo goes on where it ended when the project was last saved (its history file)
      if (r.history) {
        skinUndo.push(...r.history.undo);
        skinRedo.push(...r.history.redo);
      }
      skinChanged();
      skinDirty = false;
      cancelAutosave();
      savingVersion = undefined; // an answer for the project before is ignored (its path differs)
      flushSkinRender();
      break;
    case 'save':
    case 'saveAs':
      // an autosave of a project that was closed meanwhile (New / Open): nothing here changes
      if (r.auto && r.path !== skinPath) break;
      skinPath = r.path;
      if (skinDoc && r.doc) skinDoc.name = r.doc.name;
      // changed while it was being written: still unsaved (and saved again shortly)
      skinDirty = sentVersion !== undefined && skinVersion !== sentVersion;
      if (skinDirty) scheduleAutosave();
      if (!r.auto || r.missing?.length) skinNote = `Saved ${baseName(r.path ?? '')}${r.missing?.length ? ` · ⚠ no picture for ${r.missing.join(', ')}` : ''}`;
      if (exportAfterSave) {
        exportAfterSave = false;
        void exportSkin();
      }
      if (renderAfterSave) {
        renderAfterSave = false;
        void renderSkinPngs();
      }
      break;
    case 'image':
      if (r.image && r.purpose === 'pattern') void useSkinPatternPicture(r.image);
      else if (r.image) void placeSkinImage(r.image);
      break;
    case 'pasteLayers': {
      const use = pendingPictureUse;
      pendingPictureUse = undefined;
      if (use) {
        use(r.renamed ?? {});
        break;
      }
      const p = pendingLayerPaste;
      pendingLayerPaste = undefined;
      if (p) finishLayerPaste(p.layers, r.renamed ?? {}, p.images);
      if (r.message) skinNote += ` · ⚠ ${r.message}`;
      break;
    }
    case 'preset':
      skinNote = r.message ?? '';
      break;
    case 'render':
      skinNote = `Rendered ${r.files?.length ?? 0} pictures to ${dirName(r.files?.[0] ?? '')}: ${(r.files ?? []).map(baseName).join(', ')}`;
      break;
    case 'export':
      skinNote = `Exported ${r.files?.length ?? 0} PNGs to ${dirName(r.files?.[0] ?? '')}: ${(r.files ?? []).map(baseName).join(', ')}`;
      break;
  }
  renderHud();
}

/**
 * Performance probe: draw a rectangle and move it once per frame (like a mouse drag) for `ms`, then log
 * the frame intervals and the frame-part timings (the VS Code test reads the log line).
 */
async function skinProbe(ms: number): Promise<void> {
  if (!skinMode) setMode('skin');
  const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
  let id = '';
  skinHost.edit((d) => {
    id = `probe${Date.now()}`;
    d.layers.push({ id, name: 'probe', visible: true, locked: false, opacity: 1, type: 'shape', kind: 'rect', rotation: 0, box: { x: 0.3, y: 0.4, w: 0.1, h: 0.1 }, material: { color: '#000714', metallic: 0.1, roughness: 0.5 } });
  });
  /** `move(i)` changes the document once per pointer event (a real mouse sends a few per frame). */
  const phase = async (label: string, move?: (d: SkinDoc, i: number) => void): Promise<string> => {
    for (const k of Object.keys(perf)) delete perf[k];
    const frames: number[] = [];
    let last = await frame();
    const t0 = last;
    let i = 0;
    while (last - t0 < ms) {
      if (move) for (let e = 0; e < 3; e++) skinHost.live((d) => move(d, ++i));
      const now = await frame();
      frames.push(now - last);
      last = now;
    }
    if (move) skinHost.endLive(false);
    frames.sort((a, b) => a - b);
    const pct = (p: number) => frames[Math.min(frames.length - 1, Math.floor(frames.length * p))]!.toFixed(1);
    const parts = Object.entries(perf)
      .filter(([k]) => k !== 'frame')
      .map(([k, v]) => `${k} ${v.toFixed(1)}`)
      .join(', ');
    return `${label}: median ${pct(0.5)} / p90 ${pct(0.9)} ms (${parts})`;
  };
  const box = (d: SkinDoc) => {
    const l = d.layers.find((x) => x.id === id);
    return l && l.type !== 'group' ? l.box : undefined;
  };
  const out = [
    await phase('idle'),
    await phase('drag small shape', (d, i) => {
      const b = box(d);
      if (b) b.x = 0.3 + 0.1 * Math.sin(i / 20);
    }),
    await phase('drag large shape', (d, i) => {
      const b = box(d);
      if (b) Object.assign(b, { w: 0.4, h: 0.4, x: 0.4 + 0.1 * Math.sin(i / 20), y: 0.5 });
    }),
    await phase('background slider', (d, i) => (d.background = { ...d.background, metallic: 0.5 + 0.4 * Math.sin(i / 20) })),
  ];
  undoSkin();
  const size = `${canvas.width}x${canvas.height} + flat ${flatCanvas.width}x${flatCanvas.height} @${window.devicePixelRatio}`;
  send({ type: 'log', level: 'info', message: `skin probe (${size}): ${out.join(' | ')}` });
}

/** skin/command: what a skin bar button does (the VS Code tests drive the editor with it). */
function onSkinCommand(m: Extract<HostToWebview, { type: 'skin/command' }>): void {
  if (!skinMode) setMode('skin');
  if (m.width) setSkinSize(m.width);
  if (m.data) skinIn.data.value = m.data;
  skinFileAction(m.action);
}

const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
const dirName = (p: string) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
skinIn.channel.addEventListener('change', () => skinView?.setChannel(Number(skinIn.channel.value)));
for (const el2 of [skinIn.layout, skinIn.mask, skinIn.lineColor, skinIn.lineOpacity, skinIn.contrast, skinIn.ref, skinIn.refOpacity]) el2.addEventListener('input', applyGuides);
skinIn.lit.addEventListener('change', applyCarLayer);
skinIn.fit.addEventListener('click', () => skinView?.fit());

/** "Info" in the skin bar: the details and key help in the HUD (off: one short status, plus notes and warnings). */
const skinInfoToggle = $<HTMLInputElement>('skinInfo');
skinInfoToggle.addEventListener('change', () => renderHud());

function skinHud(): string[] {
  const full = skinInfoToggle.checked;
  const lines: string[] = [];
  const info = skinInfo;
  const st = skinView?.state();
  // always: the project, what a running tool needs, warnings and notes
  if (skinDoc) lines.push(`🎨 ${skinDoc.name}${skinPath ? '' : ' (not saved)'}${!skinDirty ? (skinPath ? ' · saved' : '') : skinPath ? ' · saving…' : ' · unsaved changes'}`);
  else lines.push('🎨 Skin editor');
  if (skinTools?.transformText) lines.push(skinTools.transformText);
  if (skinTools?.drawingPoints) lines.push(`${skinTools.drawingPoints} points; Enter or click the first point to close, Esc cancels`);
  if (!info || !info.materials.length) {
    lines.push('No skin to paint: the config equips none, and no materials.json of the vehicle defines a <material>.skin.<name> on the skin UV.');
  } else {
    const templates = meshes.skinTemplateNames();
    if (templates.length) lines.push(`This config has no skin: the editor paints through ${templates.join(', ')} (a skin the vehicle offers) for the layout and mask. The car goes back to its own paint when you leave Skin mode.`);
  }
  if (skinDoc) {
    for (const p of fontProblems(skinDoc, skinFonts)) {
      const f = `${p.font.family} ${p.font.style}`;
      if (p.kind === 'missing') lines.push(`⚠ Font ${f} is not on this computer: its text is drawn in Arial, in the same place. Install it, or pick another font in the text's style.`);
      else if (p.kind === 'style') lines.push(`⚠ ${p.font.family} has no style "${p.font.style}" on this computer: drawn in ${p.used}.`);
      else lines.push(`⚠ Font ${f} could not be loaded (${p.message}): drawn in Arial.`);
    }
  }
  if (skinNote) lines.push(skinNote);
  if (locateNote) lines.push(locateNote);
  if (liveNote) lines.push(liveNote);
  if (!full) return lines;
  // Info on: the details and the key help
  if (skinTools && skinDoc) {
    const t = skinTools;
    lines.push(`Tool: ${t.tool} · ${skinDoc.layers.length} layer(s) · ${t.selection.length} selected · undo ${skinUndo.length} / redo ${skinRedo.length}`);
  }
  if (info?.materials.length) lines.push(`Skin materials: ${info.materials.join(', ')}`);
  if (skinDoc) {
    lines.push(`Project: ${skinDoc.name}${skinPath ? ` (${skinPath})` : ' (not saved)'}`);
    lines.push(`Canvas ${skinDoc.width}×${skinDoc.height} · layout ${st?.layoutLines ?? 0} edges · reference ${st?.refLoaded ? '✓' : '–'}`);
    lines.push(`Mask: ${st?.masks ?? 0} file(s) ${st?.maskLoaded ? '✓' : '…'}, baked through ${st?.coverage ?? 0} mesh parts (read with each mesh's own UV, like the game)`);
  }
  lines.push('Flat view: wheel = zoom, right/middle drag (or Alt+drag) = pan. Ctrl+click the car or the flat skin: the same spot blinks in both.');
  lines.push(`On the car: click a layer to select it (Shift adds), drag it along the body; drag elsewhere turns the camera; arrows nudge.${onCarToggle.checked ? ` Edit on car: ${carHandleDrawn.length} handle(s) shown on the car, drag them like on the flat skin.` : ' Tick "Edit on car" to get the handles on the car.'}`);
  if (skinTools) {
    lines.push('Layers: click a layer to see its style in the pane below the list (click the pane header to fold it, drag the line above it to resize); right-click a row for its menu; the lines under a layer are its effects (click one to jump there). Background is the bottom row.');
    lines.push('Images: Ctrl+V pastes a picture from the clipboard (or I / the picture tool picks a file); corner handles keep its proportions (Shift frees them); "Tint" paints the fill colour through it.');
    lines.push('Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste layers (also into another project); Ctrl+A selects all; Ctrl+D duplicates.');
    lines.push('Repeat: switch it on in the layer\'s style; set the count, drag the teal handle on the second copy for the spacing. A fade on it covers the whole row.');
    lines.push('Fade: switch it on in the layer\'s style; drag the orange handles (filled = start) and type opacity stops (position %:opacity %).');
    lines.push('Groups: G groups the selection, Shift+G ungroups. A click selects the whole group; double-click selects inside it. Drag rows in the layers list to reorder or nest.');
    lines.push('Flip: Shift+H left/right, Shift+V upside down (in place). Mirror to the other side of the car: Shift+M (or right-click a layer). Style: Ctrl+Alt+C copies the style of the selected layer, Ctrl+Alt+V pastes it onto the selection.');
  }
  return lines;
}
partsBtn.addEventListener('click', () => {
  overviewOpen = !overviewOpen;
  renderOverview();
});
partFilter.addEventListener('input', renderOverview);

// ---------------------------------------------------------------- gizmo behaviour
const isLocked = (i: number) => !!focus?.locked.some((l) => l.node === i);
const posOf = (i: number): Vec3 => {
  const wf = data!.wireframe!;
  return [wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!];
};

/**
 * Attach the gizmo to the selected, movable own nodes (at the pivot, no rotation, unit scale), or hide it.
 * With Mirror X, each mover's partner in the same part (not itself selected) moves mirrored.
 */
function syncGizmo(): void {
  const wf = data?.wireframe;
  if (gizmo.dragging) return;
  const movers = editMode && focus && wf ? (sel.nodes ?? []).filter((i) => focus!.rows.nodes.includes(i) && !isLocked(i)) : [];
  gizmoMovers = movers;
  gizmoPartners = [];
  if (!movers.length || !wf) {
    if (gizmo.object) gizmo.detach();
    return;
  }
  if (mirrorBox.checked) {
    // the part's own nodes, plus those of its mirrored twin part (door_L <-> door_R) when that exists
    const twins = new Set(mirrorPartNames(focus!.partName));
    const twinParts = new Set(wf.partPaths.map((p, k) => (twins.has(p.slice(p.lastIndexOf('/') + 1)) ? k : -1)).filter((k) => k >= 0));
    const own = [...focus!.rows.nodes];
    if (twinParts.size) for (let i = 0; i < wf.nodeIds.length; i++) if (twinParts.has(wf.nodePart[i]!)) own.push(i);
    const taken = new Set(movers);
    for (const i of movers) {
      const j = mirrorPartner(i, wf.nodeIds, wf.nodePos, own);
      if (j !== undefined && !taken.has(j) && !isLocked(j)) {
        taken.add(j);
        gizmoPartners.push(j);
      }
    }
  }
  const pivot =
    pivotSelect.value === 'active' ? posOf(movers[movers.length - 1]!) : pivotSelect.value === 'cursor' && cursor3d ? cursor3d : centre(movers, wf.nodePos);
  gizmoTarget.position.set(...pivot);
  gizmoTarget.quaternion.copy(axesSelect.value === 'selection' ? selectionAxes(movers.map(posOf)) : new THREE.Quaternion());
  gizmoTarget.scale.set(1, 1, 1);
  if (gizmo.object !== gizmoTarget) gizmo.attach(gizmoTarget);
}

function applySnap(): void {
  const step = Number(snapSelect.value);
  gizmo.setTranslationSnap(step > 0 ? step : null);
  gizmo.setRotationSnap(step > 0 ? THREE.MathUtils.degToRad(1) : null);
  gizmo.setScaleSnap(step > 0 ? 0.01 : null);
}

function setGizmoMode(mode: 'translate' | 'rotate' | 'scale'): void {
  gizmo.setMode(mode);
  for (const [m, b] of Object.entries(gmButtons)) b.classList.toggle('on', m === mode);
  renderHud();
}
for (const [m, b] of Object.entries(gmButtons)) b.addEventListener('click', () => setGizmoMode(m as 'translate' | 'rotate' | 'scale'));
for (const el2 of [pivotSelect, mirrorBox, axesSelect]) {
  el2.addEventListener('change', () => {
    rebuildGeometry();
    renderHud();
  });
}

/** Ctrl+click: put the 3D cursor on the node under the pointer, else on the nearest surface (ghosted parts too). */
function placeCursor(ev: MouseEvent): void {
  const hit = pick(ev); // also aims the raycaster
  let p: Vec3 | undefined;
  const ctx = editWire.contextSet;
  const ctxHit = ctx && hit?.kind !== 'node' ? raycaster.intersectObject(ctx.obj)[0] : undefined;
  if (hit?.kind === 'node') p = posOf(hit.i);
  else if (ctxHit?.index !== undefined) p = posOf(ctx!.idx[ctxHit.index]!);
  else {
    const meshHit = raycaster.intersectObjects(meshes.pickables(true), false)[0];
    const tri = tris.pick(raycaster);
    const world = meshHit && (!tri || meshHit.distance <= tri.distance) ? meshHit.point : tri ? raycaster.ray.at(tri.distance, new THREE.Vector3()) : undefined;
    if (world) {
      const v = vehicleRoot.worldToLocal(world.clone());
      p = [v.x, v.y, v.z];
    }
  }
  if (!p) return;
  cursor3d = p;
  cursorMarker.position.set(...p);
  cursorMarker.visible = editMode;
  if (pivotSelect.value !== 'cursor') pivotSelect.value = 'cursor';
  rebuildGeometry();
  renderHud();
}
selAllBtn.addEventListener('click', selectAll);

function selectAll(): void {
  if (!focus) return;
  remember();
  hideCard();
  sel = { nodes: [...focus.rows.nodes] };
  rebuildGeometry();
  renderHud();
}
snapSelect.addEventListener('change', applySnap);
applySnap();

gizmo.addEventListener('dragging-changed', (e) => {
  controls.enabled = !e.value;
  if (!e.value) rebuildGeometry(); // back to the pivot, no rotation, unit scale
});
gizmo.addEventListener('mouseDown', () => {
  gizmoTouched = true;
  if (!gizmoMovers.length || !data?.wireframe) return;
  dragStart = new Map([...gizmoMovers, ...gizmoPartners].map((i) => [i, posOf(i)]));
  pivot0 = [gizmoTarget.position.x, gizmoTarget.position.y, gizmoTarget.position.z];
  q0 = gizmoTarget.quaternion.clone();
});

/** Where each dragged node is now: movers follow the gizmo, partners follow it mirrored across x = 0. */
function draggedPositions(): Map<number, Vec3> {
  const out = new Map<number, Vec3>();
  for (const [i, p0] of dragStart ?? []) {
    // a partner is reflected onto the movers' side, transformed like them, and reflected back
    out.set(i, gizmoPartners.includes(i) ? mirrorX(groupTransform(gizmoTarget, pivot0, mirrorX(p0), q0)) : groupTransform(gizmoTarget, pivot0, p0, q0));
  }
  return out;
}

// live preview: the wire follows the gizmo; nothing is written until release
gizmo.addEventListener('objectChange', () => {
  const wf = data?.wireframe;
  if (!wf || !dragStart) return;
  for (const [i, p] of draggedPositions()) wf.nodePos.splice(3 * i, 3, ...p);
  rebuildGeometry();
  renderHud();
});
gizmo.addEventListener('mouseUp', () => {
  const start = dragStart;
  if (!start) return;
  const now = draggedPositions();
  dragStart = undefined;
  const moves: Array<{ node: number; delta: [number, number, number] }> = [];
  for (const [i, p0] of start) {
    const p = now.get(i)!;
    const d: [number, number, number] = [p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]];
    if (Math.hypot(...d) > 1e-7) moves.push({ node: i, delta: d });
  }
  if (!moves.length) return;
  pendingMove = { from: start };
  const ids = moves.map((m) => data?.wireframe?.nodeIds[m.node]);
  liveNote = `writing ${ids.slice(0, 4).join(', ')}${ids.length > 4 ? ` … (${ids.length})` : ''}…`;
  send({ type: 'edit/moveNodes', moves });
  renderHud();
});

// ---------------------------------------------------------------- edit mode: clicks
/** Part name of a slot path ("/a/b/part" -> "part"). */
const partName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Edit-mode click. Never opens another file by itself:
 * own node -> select it (and show its row in the part's own file, keeping focus here);
 * foreign node -> "defined elsewhere" card; beam -> details card; nothing focused -> focus the clicked part.
 */
function editClick(hit: Hit | undefined, ev: MouseEvent): void {
  const wf = data!.wireframe!;
  if (!focus) {
    const path = hit?.kind === 'mesh' ? hit.inst.partPath : hit?.kind === 'node' ? wf.partPaths[wf.nodePart[hit.i]!] : undefined;
    if (path) send({ type: 'edit/focusPart', partPath: path });
    return;
  }
  remember();
  hideCard();
  if (liveNote.startsWith('⚠ not moved')) liveNote = ''; // a refused move's note lasts until the next click
  if (!hit) sel = {};
  else if (hit.kind === 'node') {
    if (focus.rows.nodes.includes(hit.i)) {
      const cur = sel.nodes ?? [];
      if (ev.shiftKey) sel = { nodes: cur.includes(hit.i) ? cur.filter((n) => n !== hit.i) : [...cur, hit.i] };
      else sel = { nodes: [hit.i] };
      const src = wf.srcs[wf.nodeSrc[hit.i]!];
      if (src) send({ type: 'reveal', src, preserveFocus: true });
    } else {
      sel = { hotNode: hit.i };
      showNodeCard(hit.i, ev);
    }
  } else if (hit.kind === 'beam') {
    sel = { beam: hit.i };
    showBeamCard(hit.i, ev);
    send({ type: 'inspect/beam', index: hit.i });
  } else if (hit.kind === 'tri') {
    sel = { tri: hit.i };
    showTriCard(hit.i, ev);
    send({ type: 'inspect/triangle', index: hit.i });
    const src = wf.srcs[wf.triSrc[hit.i]!];
    if (src && focus.rows.triangles.includes(hit.i)) send({ type: 'reveal', src, preserveFocus: true });
  } else {
    sel = {};
    if (hit.inst.src) send({ type: 'reveal', src: hit.inst.src, preserveFocus: true });
  }
  rebuildGeometry();
  renderHud();
}

// ---------------------------------------------------------------- edit mode: back / forward (mouse 4/5, Alt+Left/Right)
/** One place the user was: focused part, what was clicked, and the camera. */
interface NavStep {
  partPath?: string;
  sel: EditSelection;
  /** camera position then orbit target */
  cam: number[];
}
const navBack: NavStep[] = [];
const navFwd: NavStep[] = [];
/** Set while the host refocuses the part we navigated to; its selection is applied when the focus arrives. */
let pendingNav: NavStep | undefined;

function here(): NavStep {
  return { partPath: focus?.partPaths[0], sel: { ...sel }, cam: [...camera.position.toArray(), ...controls.target.toArray()] };
}

/** Record where we are before a click or a refocus changes it. */
function remember(): void {
  if (pendingNav || !editMode) return;
  const h = here();
  if (!h.partPath) return;
  const top = navBack[navBack.length - 1];
  if (top && top.partPath === h.partPath && JSON.stringify(top.sel) === JSON.stringify(h.sel)) return;
  navBack.push(h);
  if (navBack.length > 200) navBack.shift();
  navFwd.length = 0;
}

function navigate(dir: -1 | 1): void {
  if (!editMode) return;
  const from = dir < 0 ? navBack : navFwd;
  const step = from.pop();
  if (!step) return;
  const cur = here();
  if (cur.partPath) (dir < 0 ? navFwd : navBack).push(cur);
  camera.position.fromArray(step.cam, 0);
  controls.target.fromArray(step.cam, 3);
  controls.update();
  if (step.partPath && step.partPath !== focus?.partPaths[0]) {
    pendingNav = step;
    send({ type: 'edit/focusPart', partPath: step.partPath });
  } else applySel(step.sel);
}

/** Restore a selection, reopening its card next to the node/beam it belongs to. */
function applySel(s: EditSelection): void {
  const wf = data?.wireframe;
  sel = { ...s };
  hideCard();
  if (wf) {
    const at = (i: number): At => {
      const [clientX, clientY] = nodeScreen(i);
      return { clientX, clientY };
    };
    if (s.hotNode !== undefined) showNodeCard(s.hotNode, at(s.hotNode));
    if (s.beam !== undefined) {
      showBeamCard(s.beam, at(wf.beamA[s.beam]!));
      send({ type: 'inspect/beam', index: s.beam });
    }
    if (s.tri !== undefined) {
      showTriCard(s.tri, at(wf.triA[s.tri]!));
      send({ type: 'inspect/triangle', index: s.tri });
    }
  }
  rebuildGeometry();
  renderHud();
}

window.addEventListener('mousedown', (e) => {
  if (e.button === 3 || e.button === 4) e.preventDefault();
});
window.addEventListener('mouseup', (e) => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault();
  navigate(e.button === 3 ? -1 : 1);
});

/** Page coordinates of a node. */
function nodeScreen(i: number): [number, number] {
  const wf = data!.wireframe!;
  vehicleRoot.updateMatrixWorld(true);
  const v = vehicleRoot.localToWorld(new THREE.Vector3(wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!)).project(camera);
  const r = canvas.getBoundingClientRect();
  return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
}

function hideCard(): void {
  card.style.display = 'none';
  card.replaceChildren();
  card.dataset.kind = '';
}

type At = { clientX: number; clientY: number };

function placeCard(ev: At): void {
  card.style.display = 'block';
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  card.style.left = `${Math.max(8, Math.min(ev.clientX + 16, window.innerWidth - w - 8))}px`;
  card.style.top = `${Math.max(8, Math.min(ev.clientY + 16, window.innerHeight - h - 8))}px`;
}

function cardShell(kind: string, title: string): HTMLElement {
  card.replaceChildren();
  card.dataset.kind = kind;
  const x = el('span', 'x', '✕');
  x.title = 'Close (Esc)';
  x.addEventListener('click', () => {
    sel = {};
    hideCard();
    rebuildGeometry();
  });
  card.append(x, el('div', 'title', title));
  return card;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

/** A node of another part: where it is defined and how your part reaches it. Opening it is the user's choice. */
function showNodeCard(i: number, ev: At): void {
  const wf = data!.wireframe!;
  const f = focus!;
  const owner = wf.partPaths[wf.nodePart[i]!]!;
  const src = wf.srcs[wf.nodeSrc[i]!];
  const c = cardShell('node', `↗ ${wf.nodeIds[i]} is defined in another part`);
  c.append(el('div', 'sub', `part ${partName(owner)}`));
  if (src) c.append(el('div', 'sub', `${src.vpath}:${src.line + 1}`));
  const ends = (b: number) => wf.beamA[b] === i || wf.beamB[b] === i;
  const name = (b: number) => `${wf.nodeIds[wf.beamA[b]!]}–${wf.nodeIds[wf.beamB[b]!]}`;
  const how = el('ul');
  const mine = f.rows.beams.filter(ends);
  if (mine.length) how.append(el('li', '', `your beams: ${mine.map(name).join(', ')}`));
  const byPart = new Map<string, number[]>();
  for (const b of f.attachBeams.filter(ends)) {
    const p = partName(wf.partPaths[wf.beamPart[b]!]!);
    byPart.set(p, [...(byPart.get(p) ?? []), b]);
  }
  for (const [p, bs] of byPart) how.append(el('li', '', `beams in ${p}: ${bs.map(name).join(', ')}`));
  const via = f.attachments.find((a) => a.node === i)?.via ?? [];
  if (via.includes('prop')) how.append(el('li', '', 'a prop of your part uses it as a reference node'));
  if (via.includes('flexbody')) how.append(el('li', '', `your meshes bind to it (groups: ${f.meshGroups.join(', ')})`));
  c.append(el('div', 'sub', `Tied to ${f.partName} by:`), how);
  if (src) c.append(button('Open definition', () => send({ type: 'reveal', src })));
  c.append(button(`Edit ${partName(owner)}`, () => send({ type: 'edit/focusPart', partPath: owner })));
  placeCard(ev);
}

/** Beam details: filled in when the host answers inspect/beam. */
function showBeamCard(b: number, ev: At): void {
  const wf = data!.wireframe!;
  const owner = wf.partPaths[wf.beamPart[b]!]!;
  const own = focus?.rows.beams.includes(b);
  const c = cardShell('beam', `beam ${wf.nodeIds[wf.beamA[b]!]} – ${wf.nodeIds[wf.beamB[b]!]}`);
  c.append(el('div', 'sub', own ? `in ${partName(owner)} (this part)` : `defined in another part: ${partName(owner)}`));
  const body = el('div', 'muted', 'loading properties…');
  body.dataset.beam = String(b);
  c.append(body);
  const src = wf.srcs[wf.beamSrc[b]!];
  if (src && !own) c.append(button('Open definition', () => send({ type: 'reveal', src })));
  placeCard(ev);
}

/** "a – b – c" */
function triName(t: number): string {
  const wf = data!.wireframe!;
  return [wf.triA[t]!, wf.triB[t]!, wf.triC[t]!].map((i) => wf.nodeIds[i]).join(' – ');
}

/** Triangle details: filled in when the host answers inspect/triangle. */
function showTriCard(t: number, ev: At): void {
  const wf = data!.wireframe!;
  const owner = wf.partPaths[wf.triPart[t]!]!;
  const own = focus?.rows.triangles.includes(t);
  const c = cardShell('tri', `triangle ${triName(t)}`);
  c.append(el('div', 'sub', own ? `in ${partName(owner)} (this part)` : `defined in another part: ${partName(owner)}`));
  c.append(el('div', 'sub', 'Coloured face = front (outside, (B−A)×(C−A)); magenta = back.'));
  const body = el('div', 'muted', 'loading properties…');
  body.dataset.tri = String(t);
  c.append(body);
  const src = wf.srcs[wf.triSrc[t]!];
  if (src && !own) c.append(button('Open definition', () => send({ type: 'reveal', src })));
  placeCard(ev);
}

function fillTriCard(index: number, d: Extract<HostToWebview, { type: 'inspect/triangle' }>['details']): void {
  const body = card.querySelector<HTMLElement>(`[data-tri="${index}"]`);
  if (!body) return;
  body.className = '';
  body.replaceChildren(el('div', 'sub', `area ${d.area.toFixed(4)} m²${d.fromQuad ? ' · half of a quad' : ''}${d.src ? ` · line ${d.src.line + 1}` : ''}`));
  const t = el('table');
  for (const [k, v] of d.props) {
    const tr = el('tr');
    tr.append(el('td', 'k beam', k), el('td', '', String(v)));
    t.append(tr);
  }
  for (const [k, v] of d.defaults) {
    const tr = el('tr', 'muted');
    tr.style.padding = '0';
    tr.append(el('td', 'k', k), el('td', '', `${v} (game default)`));
    t.append(tr);
  }
  body.append(t);
}

function fillBeamCard(index: number, d: Extract<HostToWebview, { type: 'inspect/beam' }>['details']): void {
  const body = card.querySelector<HTMLElement>(`[data-beam="${index}"]`);
  if (!body) return;
  body.className = '';
  body.replaceChildren(el('div', 'sub', `length ${d.length.toFixed(3)} m${d.src ? ` · line ${d.src.line + 1}` : ''}`));
  const t = el('table');
  if (!d.props.length) t.append(el('tr', '', 'no properties set: game defaults'));
  for (const [k, v] of d.props) {
    const tr = el('tr');
    tr.append(el('td', `k${k.startsWith('beam') ? ' beam' : ''}`, k), el('td', '', String(v)));
    t.append(tr);
  }
  body.append(t);
  if (!d.props.some(([k]) => k === 'beamSpring' || k === 'beamStrength')) {
    body.append(el('div', 'sub', 'Unset beam values use the game defaults.'));
  }
}

// ---------------------------------------------------------------- edit mode: part overview
function renderOverview(): void {
  // not while a reload is waiting for the host to refocus
  const show = editMode && (overviewOpen || (!focus && focusNote !== 'Reloading…')) && !!data?.tree;
  document.body.classList.toggle('overview', show);
  partsBtn.classList.toggle('on', show);
  if (!show) return;
  const wf = data!.wireframe;
  const counts = new Map<string, number>();
  if (wf) for (const p of wf.nodePart) counts.set(wf.partPaths[p]!, (counts.get(wf.partPaths[p]!) ?? 0) + 1);
  const meshCounts = new Map<string, number>();
  for (const f of data!.flexbodies) meshCounts.set(f.partPath, (meshCounts.get(f.partPath) ?? 0) + 1);
  const q = partFilter.value.trim().toLowerCase();
  partList.replaceChildren();
  const walk = (n: TreeNode, depth: number) => {
    if (n.chosenPartName && (!q || n.chosenPartName.toLowerCase().includes(q) || n.id.toLowerCase().includes(q))) {
      const row = el('div', 'prow');
      row.style.paddingLeft = `${8 + (q ? 0 : depth * 10)}px`;
      row.title = `${n.partPath}\nslot ${n.id}`;
      row.append(el('span', '', n.chosenPartName));
      const nn = counts.get(n.partPath) ?? 0;
      const nm = meshCounts.get(n.partPath) ?? 0;
      row.append(el('span', 'tag', [nn ? `${nn} nodes` : '', nm ? `${nm} meshes` : ''].filter(Boolean).join(' · ')));
      row.addEventListener('click', () => {
        overviewOpen = false;
        send({ type: 'edit/focusPart', partPath: n.partPath });
        renderOverview();
      });
      partList.append(row);
    }
    for (const c of n.children) walk(c, depth + 1);
  };
  walk(data!.tree!, 0);
}
pinBtn.addEventListener('click', () => {
  pinned = !pinned;
  pinBtn.classList.toggle('on', pinned);
  send({ type: 'edit/pin', pinned });
});
for (const r of [focusOpacity, ctxOpacity]) {
  r.addEventListener('input', () => meshes.setTierOpacity(...opacities()));
}
ctxWire.addEventListener('change', rebuildGeometry);

/** Point the camera at the focus part (its nodes and meshes), keeping the view direction. */
function frameFocus(): void {
  const wf = data?.wireframe;
  if (!focus || !wf) return;
  const box = meshes.boxOf((inst) => tierOf(inst) !== 'context');
  for (const i of focus.rows.nodes.length ? focus.rows.nodes : focus.attachments.map((a) => a.node)) {
    box.expandByPoint(new THREE.Vector3(wf.nodePos[3 * i]!, wf.nodePos[3 * i + 1]!, wf.nodePos[3 * i + 2]!));
  }
  if (box.isEmpty()) return;
  vehicleRoot.updateMatrixWorld(true);
  box.applyMatrix4(vehicleRoot.matrixWorld);
  const center = box.getCenter(new THREE.Vector3());
  const size = Math.max(box.getSize(new THREE.Vector3()).length(), 0.2);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, size * 2.2);
  controls.update();
}
frameBtn.addEventListener('click', frameFocus);
window.addEventListener('keydown', (e) => {
  if (editMode && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && (e.target as HTMLElement).tagName !== 'INPUT') {
    e.preventDefault();
    selectAll();
    return;
  }
  if (editMode && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    navigate(e.key === 'ArrowLeft' ? -1 : 1);
    return;
  }
  if (skinMode && !isTypingField(e.target) && skinKey(e)) {
    e.preventDefault();
    return;
  }
  if (!editMode || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'f' || e.key === 'F') frameFocus();
  if (e.key === 'w' || e.key === 'W') setGizmoMode('translate');
  if (e.key === 'e' || e.key === 'E') setGizmoMode('rotate');
  if (e.key === 'r' || e.key === 'R') setGizmoMode('scale');
  if (e.key === 'Escape') {
    remember();
    sel = {};
    hideCard();
    overviewOpen = false;
    rebuildGeometry();
    renderOverview();
    renderHud();
  }
});

function focusHud(): string[] {
  const lines = [`✎ Edit mode${pinned ? '  📌 pinned' : ''}`];
  const wf = data?.wireframe;
  if (!focus || !wf) {
    lines.push(focusNote || 'Put the text cursor in a .jbeam part of this vehicle.');
    return lines;
  }
  const r = focus.rows;
  lines.push(`${focus.partName}  ${focus.partPaths.join(', ')}`);
  lines.push(`${r.nodes.length} nodes · ${r.beams.length} beams · ${r.triangles.length} triangles · ${r.flexbodies.length} flexbodies · ${r.props.length} props`);
  const c = focus.cursor;
  const cur: string[] = [];
  if (c.nodes.length) cur.push(`node ${c.nodes.map((i) => wf.nodeIds[i]).join(', ')}`);
  if (c.beams.length) cur.push(`beam ${c.beams.map((b) => `${wf.nodeIds[wf.beamA[b]!]}–${wf.nodeIds[wf.beamB[b]!]}`).join(', ')}`);
  if (c.triangles.length) cur.push(`triangle ${c.triangles.map(triName).join(', ')}`);
  if (c.flexbodies.length) cur.push(`flexbody ${c.flexbodies.map((i) => data!.flexbodies[i]!.mesh).join(', ')}`);
  if (c.props.length) cur.push(`prop ${c.props.map((i) => data!.props[i]!.mesh).join(', ')}`);
  lines.push(`Cursor: ${cur.join(' · ') || '(no row on this line)'}`);
  if (liveNote) lines.push(liveNote);
  const selNodes = sel.nodes ?? [];
  if (selNodes.length === 1) {
    const i = selNodes[0]!;
    const p = wf.nodePos.slice(3 * i, 3 * i + 3).map((v) => v.toFixed(3));
    lines.push(`Selected: node ${wf.nodeIds[i]}  (${p.join(', ')})`);
  } else if (selNodes.length > 1) {
    const ids = selNodes.map((i) => wf.nodeIds[i]);
    lines.push(`Selected: ${ids.length} nodes (${ids.slice(0, 8).join(' ')}${ids.length > 8 ? ' …' : ''})`);
  }
  if (selNodes.length) {
    const locked = selNodes.filter(isLocked);
    if (locked.length === selNodes.length) lines.push(`🔒 can't move: ${focus.locked.find((l) => l.node === locked[0])!.reason}`);
    else {
      if (locked.length) lines.push(`🔒 ${locked.length} locked node(s) stay put (${focus.locked.find((l) => l.node === locked[0])!.reason})`);
      const mode = gizmo.getMode() === 'rotate' ? 'rotate (E)' : gizmo.getMode() === 'scale' ? 'scale (R)' : 'move (W)';
      const pivotName =
        pivotSelect.value === 'active' ? 'last clicked node' : pivotSelect.value === 'cursor' ? (cursor3d ? '3D cursor' : 'selection centre (Ctrl+click to place the 3D cursor)') : 'selection centre';
      lines.push(`Gizmo: ${mode} around the ${pivotName}, ${axesSelect.value === 'selection' ? "selection's own axes" : 'vehicle axes'}. Written unsaved; Ctrl+Z in the editor undoes.`);
      if (gizmoPartners.length) {
        const ownNodes = focus.rows.nodes;
        const other = gizmoPartners.filter((i) => !ownNodes.includes(i));
        const where = other.length ? ` (${other.length} in ${partName(wf.partPaths[wf.nodePart[other[0]!]!]!)})` : '';
        lines.push(`Mirror X: ${gizmoPartners.map((i) => wf.nodeIds[i]).join(' ')} follow mirrored${where}`);
      }
    }
  }
  const structural = focus.attachments.filter((a) => a.via.some((v) => v !== 'flexbody'));
  const bound = focus.attachments.length - structural.length;
  if (structural.length) {
    const byPart = new Map<string, string[]>();
    for (const a of structural) {
      const name = a.partPath.slice(a.partPath.lastIndexOf('/') + 1);
      const l = byPart.get(name);
      if (l) l.push(wf.nodeIds[a.node]!);
      else byPart.set(name, [wf.nodeIds[a.node]!]);
    }
    lines.push(`Attached to (${structural.length} nodes, by beams/props):`);
    for (const [name, ids] of byPart) lines.push(`  ${name}: ${ids.slice(0, 10).join(' ')}${ids.length > 10 ? ` … +${ids.length - 10}` : ''}`);
  } else lines.push('Attached to: nothing (no beams or props reach other parts)');
  if (bound) lines.push(`Meshes also bound to ${bound} nodes of other parts (groups: ${focus.meshGroups.join(', ')})`);
  return lines;
}

// ---------------------------------------------------------------- side panel
for (const b of document.querySelectorAll<HTMLButtonElement>('#tabs button')) {
  b.addEventListener('click', () => {
    activeTab = b.dataset.tab as 'parts' | 'problems';
    for (const o of document.querySelectorAll('#tabs button')) o.classList.toggle('active', o === b);
    renderSide();
  });
}

const collapsed = new Set<string>();

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderTree(node: TreeNode, depth: number, counts: Map<string, number>, partIndex: Map<string, number>, out: HTMLElement): void {
  const row = el('div', 'row');
  row.style.paddingLeft = `${6 + depth * 12}px`;
  if (node.partPath && node.partPath === selectedPart) row.classList.add('sel');

  const twisty = el('span', 'twisty', node.children.length ? (collapsed.has(node.path) ? '▸' : '▾') : '');
  twisty.addEventListener('click', () => {
    if (collapsed.has(node.path)) collapsed.delete(node.path);
    else collapsed.add(node.path);
    renderSide();
  });
  row.append(twisty);

  const vis = document.createElement('input');
  vis.type = 'checkbox';
  vis.checked = !hidden.has(node.path);
  vis.title = 'Show/hide this slot and everything under it';
  vis.addEventListener('change', () => {
    if (vis.checked) hidden.delete(node.path);
    else hidden.add(node.path);
    rebuildGeometry();
  });
  row.append(vis);

  const pi = partIndex.get(node.partPath);
  const sw = el('span', 'swatch');
  sw.style.background = pi !== undefined ? `#${partColors[pi]!.getHexString()}` : 'transparent';
  row.append(sw);

  if (depth > 0) {
    const slot = el('span', 'slot', `${node.id}:`);
    slot.title = node.description ? `${node.description} (click: slot definition)` : 'click: slot definition';
    if (node.slotSrc) slot.addEventListener('click', () => send({ type: 'reveal', src: node.slotSrc! }));
    row.append(slot);
  }
  if (node.chosenPartName) {
    const part = el('span', 'part', node.chosenPartName);
    part.title = 'Click: select + open part definition';
    part.addEventListener('click', () => {
      select(node.partPath);
      if (node.partSrc) send({ type: 'reveal', src: node.partSrc });
    });
    row.append(part);
    const n = counts.get(node.partPath);
    const tag = node.decisionMethod === 'default' ? 'default' : node.decisionMethod === 'user' ? '' : node.decisionMethod;
    row.append(el('span', 'tag', [n ? `${n} nodes` : '', tag].filter(Boolean).join(' · ')));
  } else {
    row.append(el('span', 'empty', node.decisionMethod === 'missing' ? 'missing part' : 'empty'));
  }
  out.append(row);

  if (!collapsed.has(node.path)) {
    for (const c of node.children) renderTree(c, depth + 1, counts, partIndex, out);
  }
}

const problemFilter = { errors: true, warnings: true, onlyMod: false };

function renderProblems(diags: DiagnosticMsg[], out: HTMLElement): void {
  const all = diags.filter((d) => d.severity !== 'info');
  const bar = el('div', 'problem-filters');
  const toggle = (key: keyof typeof problemFilter, label: string, count: number) => {
    const lab = el('label', '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = problemFilter[key];
    cb.dataset.filter = key;
    cb.addEventListener('change', () => {
      problemFilter[key] = cb.checked;
      renderSide();
    });
    lab.append(cb, document.createTextNode(` ${label} (${count})`));
    bar.append(lab);
  };
  toggle('errors', 'Errors', all.filter((d) => d.severity === 'error').length);
  toggle('warnings', 'Warnings', all.filter((d) => d.severity === 'warning').length);
  toggle('onlyMod', 'Only my mod', all.filter((d) => d.origin === 'mod').length);
  out.append(bar);
  const list = all.filter(
    (d) =>
      (d.severity === 'error' ? problemFilter.errors : problemFilter.warnings) &&
      (!problemFilter.onlyMod || d.origin === 'mod'),
  );
  if (!list.length) {
    out.append(el('div', 'muted', all.length ? 'No problems match the filters.' : 'No problems found.'));
    return;
  }
  // group by file; problems without a file go last
  const groups = new Map<string, DiagnosticMsg[]>();
  for (const d of list) {
    const k = d.src?.vpath ?? '';
    const g = groups.get(k);
    if (g) g.push(d);
    else groups.set(k, [d]);
  }
  for (const k of [...groups.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))) {
    const g = groups.get(k)!;
    out.append(el('div', 'diag-file', `${k || '(no file)'} — ${g.length}`));
    for (const d of g) {
      const row = el('div', 'diag');
      row.append(el('span', `sev-${d.severity}`, d.severity === 'error' ? '✖ ' : '⚠ '));
      row.append(document.createTextNode(d.message));
      if (d.src) {
        row.append(el('div', 'tag', `line ${d.src.line + 1}`));
        row.addEventListener('click', () => send({ type: 'reveal', src: d.src! }));
      }
      out.append(row);
    }
  }
}

function renderSide(): void {
  tabbody.replaceChildren();
  if (!data) {
    tabbody.append(el('div', 'muted', 'Loading…'));
    return;
  }
  const problems = data.diagnostics.filter((d) => d.severity !== 'info').length;
  document.querySelector('#tabs button[data-tab="problems"]')!.textContent = problems ? `Problems (${problems})` : 'Problems';
  if (activeTab === 'problems') {
    renderProblems(data.diagnostics, tabbody);
    return;
  }
  if (!data.tree) {
    tabbody.append(el('div', 'muted', 'No slot tree (see Problems).'));
    return;
  }
  const wf = data.wireframe;
  const counts = new Map<string, number>();
  const partIndex = new Map<string, number>();
  if (wf) {
    wf.partPaths.forEach((p, i) => partIndex.set(p, i));
    for (const p of wf.nodePart) counts.set(wf.partPaths[p]!, (counts.get(wf.partPaths[p]!) ?? 0) + 1);
  }
  renderTree(data.tree, 0, counts, partIndex, tabbody);
}

function renderHud(): void {
  renderHudLines();
  // the orbit centre's note shows for a moment in every mode
  if (orbitNote) hud.textContent = `${hud.textContent}
${orbitNote}`;
}
function renderHudLines(): void {
  if (skinMode) {
    updatePartFocus();
    hud.textContent = skinHud().join('\n');
    return;
  }
  if (editMode) {
    const lines = focusHud();
    if (errors.length) lines.unshift(`⚠ ${errors.length} viewer error(s), see Output → BeamNG Viewer`);
    hud.textContent = lines.join('\n');
    return;
  }
  const lines: string[] = [];
  if (summary) {
    lines.push(`${summary.model}  ·  ${summary.config ?? '(slot defaults)'}`);
    lines.push(`sources: ${summary.sources.join(', ')}`);
  }
  if (data?.wireframe) {
    lines.push(
      `${data.wireframe.nodeIds.length} nodes · ${data.wireframe.beamA.length} beams · ${data.wireframe.triA.length} triangles · ${data.wireframe.partPaths.length} parts with nodes`,
    );
  }
  if (data) {
    const c = meshes.counts();
    lines.push(
      `flexbodies ${c.flexbodies}/${data.flexbodies.length} · props ${c.props}/${data.props.filter((p) => !p.light).length} · lights ${c.lights} · ${meshStatus || 'loading meshes…'}`,
    );
  }
  if (data) {
    const t = data.timings;
    lines.push(`load: ${Object.entries(t).map(([k, v]) => `${k} ${v}ms`).join(', ')}`);
  } else lines.push('resolving…');
  if (reloadNote) lines.push(reloadNote);
  if (liveNote) lines.push(liveNote);
  const legend = LAYER_LEGEND[meshes.getLayer()];
  if (legend) lines.push(legend);
  if (errors.length) lines.unshift(`⚠ ${errors.length} viewer error(s), see Output → BeamNG Viewer: ${errors[errors.length - 1]!.split('\n')[0]}`);
  hud.textContent = lines.join('\n');
}

for (const cb of [showNodes, showBeams, colorByPart, showMeshes, showHidden, showProps, showLights, showCones]) cb.addEventListener('change', rebuildGeometry);

// ---------------------------------------------------------------- messages
window.addEventListener('message', (ev: MessageEvent<HostToWebview>) => {
  invalidate();
  try {
    handleMessage(ev.data);
  } catch (e) {
    reportError(`While handling "${ev.data?.type}": ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
});

/** Read-only state for automated tests (test/e2e). */
(window as unknown as { __beamngViewer: unknown }).__beamngViewer = {
  state: () => ({
    errors: [...errors],
    loaded: !!data,
    visibleNodes: visibleNodes.length,
    visibleBeams: visibleBeams.length,
    counts: meshes.counts(),
    lightsShown: meshes.lightsShown(),
    meshStatus,
    diagnostics: data?.diagnostics.length ?? 0,
    treeRows: document.querySelectorAll('#tabbody .row').length,
    materials: meshes.materialFlags(),
    layer: meshes.getLayer(),
    camera: camera.position.toArray(),
    /** the orbit centre and the car's centre, in BeamNG coordinates; whether the glide is still going */
    orbit: {
      target: vehicleRoot.worldToLocal(controls.target.clone()).toArray(),
      centre: vehicleRoot.worldToLocal(carCentre.clone()).toArray(),
      gliding: !!orbitTween,
      note: orbitNote,
      distance: camera.position.distanceTo(controls.target),
    },
    materialColors: meshes.materialColors(),
    hidden: [...hidden],
    selectedPart,
    reloadNote,
    skin: {
      mode: skinMode,
      layout: skinLayout.get(),
      materials: skinInfo?.materials ?? [],
      view: skinView?.state(),
      clip: { focus: skinView?.focusPart(), drawGroup: skinDoc && skinTools?.drawGroup(skinDoc)?.id, picking: pickMode },
      subpart: subpart && { group: subpart.group, part: subpart.part, mode: subpart.mode, chosen: subpart.sel.size, steps: subpart.steps.length, of: subpart.pt.count, brushPx: skinView?.brushPx, pending: subpart.commitTimer !== undefined, lasso: skinView?.lassoDraft()?.pts.length ?? 0 },
      pairs: { open: pairsBox.classList.contains('on'), vehicle: vehiclePairs(), ms: pairsMs },
      hiddenUv: { hidden: [...hiddenUvMeshes].sort(), found: skinInfo?.hiddenFound ?? [], picking: skinView?.pickMesh ?? false, hovered: skinView?.hovered(), meshes: skinInfo ? [...skinInfo.tris.keys()].sort() : [] },
      lines: skinView?.linesStyle(),
      overridden: meshes.skinOverridden(),
      templates: meshes.skinTemplateNames(),
      tool: skinTools?.tool,
      text: { typing: skinTools?.typingText, faces: skinFonts.listed ? skinFonts.faces.length : -1, problems: skinDoc ? fontProblems(skinDoc, skinFonts) : [] },
      perf: { ...perf },
      upload: skinRaster.lastUpload,
      masksMade: skinRaster.masksMade,
      relief: { on: skinRaster.textures.hasRelief.value, made: skinRaster.reliefMade, size: [skinRaster.heights.width, skinRaster.heights.height], last: skinRaster.lastRelief },
      live: { quality: skinRaster.quality, size: [skinRaster.color.width, skinRaster.color.height] },
      uploads: { ...skinRaster.uploads },
      selection: skinTools?.selection ?? [],
      points: skinTools?.points ?? [],
      pointBox: skinTools?.pointBox ?? false,
      transform: skinTools?.transformText,
      guides: { list: skinDoc?.guides ?? [], selected: skinTools?.guideSel, shown: skinTools?.guidesShown ?? false, snap: skinTools?.snapOn ?? false, hit: skinTools?.snapHit ?? [] },
      undo: skinUndo.length,
      redo: skinRedo.length,
      centre: skinMode ? (flushSkinRender(), skinRaster.sample(0.5, 0.5)) : undefined,
      doc: skinDoc,
      path: skinPath,
      dirty: skinDirty,
      note: skinNote,
      locate: { uv: locateUv, note: locateNote, ms: locateMs, car: carLocate.group.children.map((c) => vehicleRoot.worldToLocal(c.position.clone()).toArray()), flat: skinView?.locate.count ?? 0 },
    },
    liveNote,
    triangles: tris.count(),
    edit: {
      mode: editMode,
      pinned,
      part: focus?.partName,
      note: focusNote,
      wire: editWire.counts(),
      meshTiers: meshes.tierCounts(),
      hud: editMode ? hud.textContent : '',
      sel: { ...sel },
      gizmo: gizmo.object
        ? { movers: [...gizmoMovers], partners: [...gizmoPartners], mode: gizmo.getMode(), pivot: gizmoTarget.position.toArray(), quat: gizmoTarget.quaternion.toArray() }
        : undefined,
      cursor3d,
      card: card.style.display === 'block' ? card.textContent : '',
      overviewRows: document.body.classList.contains('overview') ? partList.children.length : 0,
    },
  }),
  /** Toggle edit mode like the Render | JBeam switch. */
  setEditMode: (on: boolean): void => modeSwitch.querySelector<HTMLElement>(`[data-mode="${on ? 'jbeam' : 'render'}"]`)!.click(),
  /** Render | JBeam | Skin, like the switch. */
  setMode: (mode: 'render' | 'jbeam' | 'skin'): void => modeSwitch.querySelector<HTMLElement>(`[data-mode="${mode}"]`)!.click(),
  /** Client (page) coordinates of a node, for clicking it in tests. */
  nodeScreen,
  /** Page coordinates of a skin UV in the flat view (Skin mode). */
  skinUvScreen: (u: number, v: number): [number, number] => {
    const m = skinView!.screenMap();
    const r = flatCanvas.getBoundingClientRect();
    return [r.left + m.ox + u * m.aspect * m.k, r.top + m.oy + v * m.k];
  },
  /** The handles drawn on the car (Edit on car), in page coordinates. */
  skinCarHandles: () => {
    const r = canvas.getBoundingClientRect();
    return carHandleDrawn.map((d) => ({ ...d.spot.handle, at: [r.left + d.x, r.top + d.y] as [number, number] }));
  },
  /** The selection's handles in page coordinates (skin editor, select tool). */
  skinHandles: () => {
    const r = flatCanvas.getBoundingClientRect();
    return (skinTools?.handles() ?? []).map((h) => ({ ...h, at: [r.left + h.at[0], r.top + h.at[1]] }));
  },
  /** A part picked in the pick mode as a click would (`add`: Shift held), for parts the fixture can't click apart. */
  skinPick: (mesh: string, add: boolean): void => {
    if (skinView?.pickMesh) pickedMesh(mesh, add);
  },
  /** Screen point (client px) on the flat view inside a mesh's skin UV (the hide-mesh pick). */
  skinMeshClient: (mesh: string): number[] | undefined => {
    const p = skinView?.meshPoint(mesh);
    return p && skinView!.toClient(p[0], p[1]);
  },
  /** RGBA the flat view shows at a UV (what reached the GPU). */
  skinFlatPixel: (u: number, v: number): number[] => {
    flushSkinRender();
    return skinView!.pixelAt(u, v);
  },
  /** RGBA of the live relief normal map at a UV (flat: 128, 128, 255). */
  skinNormalAt: (u: number, v: number): number[] => {
    flushSkinRender();
    if (!skinRaster.textures.hasRelief.value) return [0, 0, 0, 0];
    // the views make the normal from the heights in their shaders; here the same rule (normalBytes) on the
    // pixel and its four neighbours
    const c = skinRaster.heights;
    const x = Math.floor(u * (c.width - 1));
    const y = Math.floor(v * (c.height - 1));
    const x0 = Math.max(0, x - 1);
    const y0 = Math.max(0, y - 1);
    const w = Math.min(c.width, x + 2) - x0;
    const h = Math.min(c.height, y + 2) - y0;
    const d = c.getContext('2d')!.getImageData(x0, y0, w, h).data;
    const up = Uint8Array.from({ length: w * h }, (_, i) => d[i * 4]!);
    const down = Uint8Array.from({ length: w * h }, (_, i) => d[i * 4 + 1]!);
    const out = new Uint8ClampedArray(w * h * 4);
    normalBytes(up, down, w, h, skinRaster.textures.reliefK.value, out);
    const o = ((y - y0) * w + (x - x0)) * 4;
    return [...out.subarray(o, o + 4)];
  },
  /** RGBA of the rendered skin (colour, metallic, roughness) at a UV. */
  skinSample: (u: number, v: number) => {
    flushSkinRender();
    return skinRaster.sample(u, v);
  },
  /** A node's position as the viewer has it (BeamNG space). */
  nodePos: (i: number): number[] => posOf(i),
  /** Page coordinates of a BeamNG-space point. */
  worldScreen: (p: [number, number, number]): [number, number] => {
    vehicleRoot.updateMatrixWorld(true);
    const v = vehicleRoot.localToWorld(new THREE.Vector3(...p)).project(camera);
    const r = canvas.getBoundingClientRect();
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
  },
  /** Mouse back (-1) / forward (1). */
  navigate,
  /** What a gizmo drag does, without the mouse: move the gizmo by `d` (BeamNG space) and release. */
  gizmoDrag: (d: [number, number, number], rotZDeg = 0, scale = 1): void => {
    gizmo.dragging = true; // like a real drag (fires dragging-changed)
    gizmo.dispatchEvent({ type: 'mouseDown', mode: 'translate' } as never);
    gizmoTarget.position.add(new THREE.Vector3(...d));
    gizmoTarget.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(rotZDeg));
    gizmoTarget.scale.setScalar(scale);
    gizmo.dispatchEvent({ type: 'objectChange' } as never);
    gizmo.dispatchEvent({ type: 'mouseUp', mode: 'translate' } as never);
    gizmo.dragging = false;
    gizmoTouched = false;
  },
  frameFocus,
  /** Switch the PBR layer view like the dropdown does. */
  setLayer: (l: ViewLayer): void => {
    layerSelect.value = l;
    layerSelect.dispatchEvent(new Event('change'));
  },
  /** Point the camera at a BeamNG-space position from a direction (BeamNG space), at a distance. */
  focus: (p: [number, number, number], from: [number, number, number], dist: number): void => {
    vehicleRoot.updateMatrixWorld(true);
    const target = vehicleRoot.localToWorld(new THREE.Vector3(...p));
    const dir = vehicleRoot.localToWorld(new THREE.Vector3(...from)).sub(vehicleRoot.localToWorld(new THREE.Vector3())).normalize();
    // flush orbit momentum left by an earlier drag, or the camera keeps drifting after this (flaky clicks)
    controls.enableDamping = false;
    controls.update();
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(dir, dist);
    controls.update();
    controls.enableDamping = true;
    updateClipPlanes();
  },
  /** Render once, read the whole framebuffer once, return alpha (0-255) on an n×n grid. */
  alphaGrid: (n: number): number[] => {
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const out: number[] = [];
    for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) out.push(px[(Math.floor((h * j) / n) * w + Math.floor((w * i) / n)) * 4 + 3]!);
    return out;
  },
  /** Render now and read back the framebuffer alpha (0-255) at a point of the canvas. */
  alphaAt: (fx: number, fy: number): number => {
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    gl.readPixels(Math.floor(gl.drawingBufferWidth * fx), Math.floor(gl.drawingBufferHeight * (1 - fy)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[3]!;
  },
};

function handleMessage(m: HostToWebview): void {
  // the car's meshes change: the skin mirror collects them again on its next use
  if (m.type.startsWith('vehicle/') || m.type.startsWith('mesh')) mirrorLook = undefined;
  switch (m.type) {
    case 'vehicle/show':
      summary = m.vehicle;
      renderHud();
      break;
    case 'vehicle/loaded': {
      const keepView = !!m.reload && !!data;
      data = m.data;
      meshStatus = '';
      liveNote = '';
      reloadNote = m.reload ? `reloaded after changes to ${m.reload.changed.slice(0, 3).join(', ')}${m.reload.changed.length > 3 ? ' …' : ''}` : '';
      if (!keepView) {
        hidden.clear();
        selectedPart = undefined;
      }
      // focus indices refer to the old arrays; the host sends a new focus after the load
      focus = null;
      sel = {};
      hideCard();
      // history entries hold indices into the old arrays
      navBack.length = navFwd.length = 0;
      pendingNav = undefined;
      if (editMode) focusNote = 'Reloading…';
      if (!keepView) meshes.setPaint(undefined); // a new vehicle starts with its .pc paint; reloads keep an override
      meshes.setVehicle(data);
      if (!keepView) syncPaintPicker();
      partColors.length = 0;
      for (let i = 0; i < (data.wireframe?.partPaths.length ?? 0); i++) partColors.push(partColor(i));
      vehicleRoot.updateMatrixWorld(true);
      rebuildGeometry();
      if (keepView) {
        // drop selections/hidden slots that no longer exist
        if (selectedPart && !data.wireframe?.partPaths.includes(selectedPart) && !data.flexbodies.some((f) => f.partPath === selectedPart)) selectedPart = undefined;
        if (!editMode) meshes.setSelected(selectedPart);
      } else fitCamera();
      renderSide();
      renderHud();
      break;
    }
    case 'vehicle/update': {
      // jbeam text changed (typed or saved): new nodes/beams/placements, same meshes and textures
      if (!data) break;
      const old = data.wireframe;
      const idOf = (i: number | undefined) => (old && i !== undefined ? old.nodeIds[i] : undefined);
      const keep = {
        nodes: (sel.nodes ?? []).map(idOf),
        hot: idOf(sel.hotNode),
        beam: sel.beam !== undefined && old ? [idOf(old.beamA[sel.beam]), idOf(old.beamB[sel.beam])] : undefined,
        tri: sel.tri !== undefined && old ? [idOf(old.triA[sel.tri]), idOf(old.triB[sel.tri]), idOf(old.triC[sel.tri])] : undefined,
      };
      data = m.data;
      const wf = data.wireframe;
      // indices may shift when rows are added or removed: carry the selection over by node id
      const ix = (id: string | undefined) => (id !== undefined && wf ? wf.nodeIds.indexOf(id) : -1);
      const next: EditSelection = {};
      const nodes = keep.nodes.map(ix).filter((i) => i >= 0);
      if (nodes.length) next.nodes = nodes;
      if (ix(keep.hot) >= 0) next.hotNode = ix(keep.hot);
      if (keep.beam && wf) {
        const [a, b] = [ix(keep.beam[0]), ix(keep.beam[1])];
        const bi = wf.beamA.findIndex((x, k) => x === a && wf.beamB[k] === b);
        if (bi >= 0) next.beam = bi;
      }
      if (keep.tri && wf) {
        const [a, b, c] = keep.tri.map(ix);
        const ti = wf.triA.findIndex((x, k) => x === a && wf.triB[k] === b && wf.triC[k] === c);
        if (ti >= 0) next.tri = ti;
      }
      if (JSON.stringify(next) !== JSON.stringify(sel)) hideCard();
      sel = next;
      if (old?.nodeIds.join() !== wf?.nodeIds.join() || old?.beamA.length !== wf?.beamA.length) {
        navBack.length = navFwd.length = 0; // history holds indices
        pendingNav = undefined;
      }
      // the host sends the new focus right after; until then nothing is focused
      focus = null;
      if (editMode) focusNote = 'Reloading…';
      meshes.relayout(data);
      if (!editMode) meshes.setSelected(selectedPart);
      partColors.length = 0;
      for (let i = 0; i < (wf?.partPaths.length ?? 0); i++) partColors.push(partColor(i));
      reloadNote = `updated from ${m.changed.join(', ')} in ${m.millis} ms`;
      rebuildGeometry();
      renderSide();
      renderHud();
      break;
    }
    case 'vehicle/note':
      liveNote = m.text;
      renderHud();
      break;
    case 'vehicle/error':
      hud.textContent = `Error: ${m.message}`;
      tabbody.replaceChildren(el('div', 'muted', m.message));
      break;
    case 'mesh/data':
      meshes.addMesh(m.mesh);
      rebuildGeometry();
      break;
    case 'materials':
      meshes.setMaterials(m.materials, m.skinTemplates);
      break;
    case 'meshes/done':
      if (data) data.diagnostics.push(...m.diagnostics);
      meshStatus = `meshes loaded in ${m.millis} ms`;
      rebuildGeometry();
      renderSide();
      renderHud();
      refreshSkin();
      break;
    case 'edit/focus':
      if (m.focus?.partName !== focusPartName) {
        remember(); // the part we are leaving is a step back
        sel = {};
        hideCard();
      }
      focus = m.focus;
      focusPartName = m.focus?.partName;
      focusNote = m.note ?? '';
      pinned = m.pinned;
      pinBtn.classList.toggle('on', pinned);
      if (editMode) {
        rebuildGeometry();
        renderOverview();
        renderHud();
      }
      // arrived at a part we navigated back/forward to: restore what was selected there
      if (pendingNav) {
        const step = pendingNav;
        pendingNav = undefined;
        if (focus && focus.partPaths[0] === step.partPath) applySel(step.sel);
      }
      break;
    case 'edit/result':
      if (!m.ok && pendingMove) {
        // refused: put the node back where the jbeam has it
        const wf = data?.wireframe;
        if (wf) for (const [i, p] of pendingMove.from) wf.nodePos.splice(3 * i, 3, ...p);
        liveNote = `⚠ not moved: ${m.message ?? 'refused'}`;
      } else if (m.ok) liveNote = '';
      pendingMove = undefined;
      rebuildGeometry();
      renderHud();
      break;
    case 'inspect/triangle':
      fillTriCard(m.index, m.details);
      break;
    case 'skin/result':
      onSkinResult(m);
      break;
    case 'skin/command':
      onSkinCommand(m);
      break;
    case 'debug/skinProbe':
      void skinProbe(m.ms);
      break;
    case 'skin/presets':
      savedPresets = m.presets;
      skinPanel?.setPresets(m.presets);
      break;
    case 'skin/fonts':
      skinFonts.setList(m.faces);
      break;
    case 'skin/fontData':
      void skinFonts.onData(m.id, m.bytes, m.error);
      break;
    case 'agent/request':
      // an agent's tool call (MCP, docs/agent-mcp.md), answered with the same id
      skinAgent
        .handle(m.req)
        .then((result) => send({ type: 'agent/reply', id: m.id, ok: true, result }))
        .catch((e: unknown) => send({ type: 'agent/reply', id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) }));
      break;
    case 'skin/pairs':
      if (JSON.stringify(m.pairs) !== JSON.stringify(allPairs)) {
        allPairs = m.pairs;
        pairsChanged();
      }
      break;
    case 'debug/skinSelectAll':
      if (skinMode) skinTools?.selectAll();
      break;
    case 'inspect/beam':
      fillBeamCard(m.index, m.details);
      break;
    case 'texture/data':
      skinView?.onTexture(m.texture).catch((e: unknown) => reportError(`Skin texture ${m.texture.vpath}: ${String(e)}`));
      meshes.onTexture(m.texture).catch((e: unknown) => reportError(`Texture ${m.texture.vpath}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
      break;
  }
}

send({ type: 'ready', version: PROTOCOL_VERSION });
