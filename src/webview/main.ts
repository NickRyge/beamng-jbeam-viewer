// Webview entry: rendering + UI only. No BeamNG logic here (see docs/DESIGN.md §3).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  PROTOCOL_VERSION,
  type DiagnosticMsg,
  type HostToWebview,
  type SrcRef,
  type TreeNode,
  type VehicleLoadedMsg,
  type VehicleSummary,
  type WebviewToHost,
} from '../protocol/messages';
import { MeshLayer, type Instance, type MaterialInfo, type ViewLayer } from './meshes';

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
let meshStatus = '';
/** HUD note after a live reload */
let reloadNote = '';

function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();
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

renderer.setAnimationLoop(() => {
  controls.update();
  updateClipPlanes();
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------- state
let summary: VehicleSummary | undefined;
let data: VehicleLoadedMsg | undefined;
/** Hidden slot paths ("/" hides everything). An item is hidden if its partPath starts with one. */
const hidden = new Set<string>();
let selectedPart: string | undefined;
let activeTab: 'parts' | 'problems' = 'parts';

let points: THREE.Points | undefined;
let lines: THREE.LineSegments | undefined;
/** Visible item -> index into wireframe arrays (for picking). */
let visibleNodes: number[] = [];
let visibleBeams: number[] = [];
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

function rebuildGeometry(): void {
  meshes.updateVisibility(isHidden, {
    flexbodies: showMeshes.checked,
    props: showProps.checked,
    lights: showLights.checked,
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
  if (!wf) return;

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
  controls.target.copy(center);
  // front-three-quarter view (BeamNG front is -Y, which maps to +Z here)
  camera.position.copy(center).add(new THREE.Vector3(1, 0.6, 1.2).normalize().multiplyScalar(modelSize * 1.4));
  camera.near = modelSize / 1000;
  camera.far = modelSize * 100;
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------- picking
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

type Hit = { kind: 'node'; i: number } | { kind: 'beam'; i: number } | { kind: 'mesh'; inst: Instance; mat?: MaterialInfo };

function pick(ev: MouseEvent): Hit | undefined {
  const rect = canvas.getBoundingClientRect();
  mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouse, camera);
  // thresholds in world units, scaled with distance to the target so picking feels constant on screen
  const dist = camera.position.distanceTo(controls.target);
  raycaster.params.Points = { threshold: dist * 0.008 };
  raycaster.params.Line = { threshold: dist * 0.004 };
  // nodes win (they are small targets); otherwise the nearer of mesh and beam
  if (points) {
    const h = raycaster.intersectObject(points)[0];
    if (h?.index !== undefined) return { kind: 'node', i: visibleNodes[h.index]! };
  }
  const meshHit = raycaster.intersectObjects(meshes.pickables(), false).find((h) => h.object.userData.inst);
  const beamHit = lines ? raycaster.intersectObject(lines)[0] : undefined;
  if (beamHit?.index !== undefined && (!meshHit || beamHit.distance <= meshHit.distance)) {
    return { kind: 'beam', i: visibleBeams[Math.floor(beamHit.index / 2)]! };
  }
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
  const part = wf.partPaths[wf.beamPart[hit.i]!]!;
  return {
    text: `beam ${wf.nodeIds[wf.beamA[hit.i]!]} – ${wf.nodeIds[wf.beamB[hit.i]!]}\n${part}`,
    src: wf.srcs[wf.beamSrc[hit.i]!],
    part,
  };
}

let downAt: { x: number; y: number } | undefined;
canvas.addEventListener('pointerdown', (ev) => (downAt = { x: ev.clientX, y: ev.clientY }));
canvas.addEventListener('pointerup', (ev) => {
  if (!downAt || Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) > 4) return; // it was a drag
  const hit = data?.wireframe ? pick(ev) : undefined;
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
};

/** Hover lines for a mesh's material in the current layer. */
function materialLines(mat: MaterialInfo | undefined): string[] {
  if (!mat) return [];
  const lines = [`material ${mat.name}${mat.name !== mat.slot ? ` (slot ${mat.slot})` : ''}${mat.def ? '' : '  — not defined in any materials.json'}`];
  const layer = meshes.getLayer();
  if (mat.def && layer !== 'full' && layer !== 'uv') {
    const map = mat.def.maps[layer];
    lines.push(map ? `${layer}: ${map}` : `${layer}: no map (factor only, hatched)`);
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
  const lines: string[] = [];
  if (summary) {
    lines.push(`${summary.model}  ·  ${summary.config ?? '(slot defaults)'}`);
    lines.push(`sources: ${summary.sources.join(', ')}`);
  }
  if (data?.wireframe) {
    lines.push(`${data.wireframe.nodeIds.length} nodes · ${data.wireframe.beamA.length} beams · ${data.wireframe.partPaths.length} parts with nodes`);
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
  const legend = LAYER_LEGEND[meshes.getLayer()];
  if (legend) lines.push(legend);
  if (errors.length) lines.unshift(`⚠ ${errors.length} viewer error(s), see Output → BeamNG Viewer: ${errors[errors.length - 1]!.split('\n')[0]}`);
  hud.textContent = lines.join('\n');
}

for (const cb of [showNodes, showBeams, colorByPart, showMeshes, showHidden, showProps, showLights, showCones]) cb.addEventListener('change', rebuildGeometry);

// ---------------------------------------------------------------- messages
window.addEventListener('message', (ev: MessageEvent<HostToWebview>) => {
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
    meshStatus,
    diagnostics: data?.diagnostics.length ?? 0,
    treeRows: document.querySelectorAll('#tabbody .row').length,
    materials: meshes.materialFlags(),
    layer: meshes.getLayer(),
    camera: camera.position.toArray(),
    materialColors: meshes.materialColors(),
    hidden: [...hidden],
    selectedPart,
    reloadNote,
  }),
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
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(dir, dist);
    controls.update();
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
  switch (m.type) {
    case 'vehicle/show':
      summary = m.vehicle;
      renderHud();
      break;
    case 'vehicle/loaded': {
      const keepView = !!m.reload && !!data;
      data = m.data;
      meshStatus = '';
      reloadNote = m.reload ? `reloaded after changes to ${m.reload.changed.slice(0, 3).join(', ')}${m.reload.changed.length > 3 ? ' …' : ''}` : '';
      if (!keepView) {
        hidden.clear();
        selectedPart = undefined;
      }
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
        meshes.setSelected(selectedPart);
      } else fitCamera();
      renderSide();
      renderHud();
      break;
    }
    case 'vehicle/error':
      hud.textContent = `Error: ${m.message}`;
      tabbody.replaceChildren(el('div', 'muted', m.message));
      break;
    case 'mesh/data':
      meshes.addMesh(m.mesh);
      rebuildGeometry();
      break;
    case 'materials':
      meshes.setMaterials(m.materials);
      break;
    case 'meshes/done':
      if (data) data.diagnostics.push(...m.diagnostics);
      meshStatus = `meshes loaded in ${m.millis} ms`;
      rebuildGeometry();
      renderSide();
      renderHud();
      break;
    case 'texture/data':
      meshes.onTexture(m.texture).catch((e: unknown) => reportError(`Texture ${m.texture.vpath}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
      break;
  }
}

send({ type: 'ready', version: PROTOCOL_VERSION });
