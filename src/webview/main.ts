// Webview entry: rendering only. No BeamNG logic here (see docs/DESIGN.md §3).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PROTOCOL_VERSION, type HostToWebview, type WebviewToHost } from '../protocol/messages';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();
const send = (m: WebviewToHost) => vscode.postMessage(m);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);

const scene = new THREE.Scene();
scene.background = new THREE.Color(getComputedStyle(document.body).backgroundColor || '#1e1e1e');

// BeamNG is Z-up; everything vehicle-related goes under this root (DESIGN.md §4).
const vehicleRoot = new THREE.Group();
vehicleRoot.rotation.x = -Math.PI / 2;
scene.add(vehicleRoot);

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
camera.position.set(4, 2.5, 4);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;

scene.add(new THREE.GridHelper(10, 20, 0x555555, 0x333333));

// M0 placeholder: an unlit cube with vertex-ish face colours (no lights in this renderer, ever).
const cube = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1),
  [0xd04040, 0x40d040, 0x4040d0, 0xd0d040, 0x40d0d0, 0xd040d0].map(
    (c) => new THREE.MeshBasicMaterial({ color: c }),
  ),
);
cube.position.y = 0.5;
scene.add(cube);

function resize(): void {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

renderer.setAnimationLoop(() => {
  cube.rotation.y += 0.01;
  controls.update();
  renderer.render(scene, camera);
});

window.addEventListener('message', (ev: MessageEvent<HostToWebview>) => {
  const m = ev.data;
  switch (m.type) {
    case 'vehicle/show': {
      const v = m.vehicle;
      hud.textContent = [
        `model:   ${v.model}`,
        `config:  ${v.config ?? '(defaults)'}`,
        `jbeam:   ${v.jbeamCount} files, ${v.configCount} configs`,
        `sources: ${v.sources.join(', ')}`,
        ...(v.index ?? []).map(
          (n) =>
            `index:   ${n.namespace}  ${n.parts} parts / ${n.files} files` +
            `${n.rejected ? `, ${n.rejected} rejected` : ''}, ${n.errors} errors, ${n.warnings} warnings` +
            `  (${n.millis} ms${n.cacheHits ? `, ${n.cacheHits} cached` : ''})`,
        ),
      ].join('\n');
      break;
    }
  }
});

send({ type: 'ready', version: PROTOCOL_VERSION });
